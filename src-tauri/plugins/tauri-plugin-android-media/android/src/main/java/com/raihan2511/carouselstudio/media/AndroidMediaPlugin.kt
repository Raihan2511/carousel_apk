package com.raihan2511.carouselstudio.media

import android.app.Activity
import android.app.ActivityManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Log
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

// Same tag as the Rust side, so `adb logcat -s CarouselStudio` shows both.
private const val TAG = "CarouselStudio"
private const val INSTAGRAM = "com.instagram.android"
private const val GALLERY_DIR = "Pictures/Carousel Studio"
private const val COPY_BUFFER = 64 * 1024

@InvokeArg
class PickImagesArgs {
  var max: Int = 20
}

@InvokeArg
class DecodeHeifArgs {
  lateinit var path: String
  var maxLongEdge: Int? = null
}

@InvokeArg
class FilesArgs {
  var files: List<String> = emptyList()
}

/**
 * Photo Picker, HEIC decoding, MediaStore saves and the share intent (plan §6).
 * Called only from the app's Rust commands, never directly by the webview.
 * Requests no storage permissions.
 */
@TauriPlugin
class AndroidMediaPlugin(private val activity: Activity) : Plugin(activity) {
  // Copies, decodes and MediaStore writes run here, never on the UI thread.
  // One thread keeps memory bounded: one photo in flight at a time.
  private val worker: ExecutorService = Executors.newSingleThreadExecutor()
  private val tempCounter = AtomicLong()

  // Only one activity result can be pending at a time, so one field is enough.
  private var pickMax = 0

  @Command
  fun pickImages(invoke: Invoke) {
    val args = invoke.parseArgs(PickImagesArgs::class.java)
    val max = pickerLimit(args.max)
    pickMax = max
    val intent = if (PickVisualMedia.isPhotoPickerAvailable(activity)) {
      val request = PickVisualMediaRequest.Builder()
        .setMediaType(PickVisualMedia.ImageOnly)
        .build()
      // PickMultipleVisualMedia rejects a limit of 1.
      if (max > 1) {
        PickMultipleVisualMedia(max).createIntent(activity, request)
      } else {
        PickVisualMedia().createIntent(activity, request)
      }
    } else {
      Log.i(TAG, "pickImages: no Photo Picker on this device, using ACTION_OPEN_DOCUMENT")
      Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "image/*"
        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, max > 1)
      }
    }
    startActivityForResult(invoke, intent, "onImagesPicked")
  }

  @ActivityCallback
  fun onImagesPicked(invoke: Invoke, result: ActivityResult) {
    val data = result.data
    if (result.resultCode != Activity.RESULT_OK || data == null) {
      invoke.resolve(JSObject().put("files", JSArray()))
      return
    }
    // The document fallback does not enforce the limit, so cap it here.
    val uris = urisOf(data).take(pickMax)
    worker.execute {
      try {
        val started = SystemClock.elapsedRealtime()
        val stamp = System.currentTimeMillis()
        val dir = File(activity.cacheDir, "picked").apply { mkdirs() }
        val files = JSArray()
        uris.forEachIndexed { i, uri ->
          val mime = activity.contentResolver.getType(uri) ?: "application/octet-stream"
          val out = File(dir, String.format(Locale.US, "%02d_%d.%s", i, stamp, extensionFor(mime)))
          val input = activity.contentResolver.openInputStream(uri)
            ?: throw IOException("cannot open $uri")
          input.use { src -> FileOutputStream(out).use { dst -> src.copyTo(dst, COPY_BUFFER) } }
          files.put(JSObject().put("path", out.absolutePath).put("mime", mime))
        }
        Log.i(TAG, "pick n=${uris.size} copy=${SystemClock.elapsedRealtime() - started}ms")
        invoke.resolve(JSObject().put("files", files))
      } catch (e: Exception) {
        invoke.reject("pickImages: ${e.message}", e)
      }
    }
  }

  @Command
  fun decodeHeif(invoke: Invoke) {
    val args = invoke.parseArgs(DecodeHeifArgs::class.java)
    worker.execute {
      try {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
          throw UnsupportedOperationException("HEIC decoding needs Android 9 (API 28)")
        }
        invoke.resolve(decodeToRgbaFile(File(args.path), args.maxLongEdge))
      } catch (e: Exception) {
        invoke.reject("decodeHeif: ${e.message}", e)
      }
    }
  }

  @Command
  fun saveToGallery(invoke: Invoke) {
    val args = invoke.parseArgs(FilesArgs::class.java)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      // Below API 29 MediaStore writes need WRITE_EXTERNAL_STORAGE, which we never request.
      Log.w(TAG, "saveToGallery: skipped, API ${Build.VERSION.SDK_INT} < 29")
      invoke.reject("Saving to the gallery needs Android 10 or newer")
      return
    }
    worker.execute {
      try {
        val started = SystemClock.elapsedRealtime()
        val uris = insertAll(args.files)
        Log.i(TAG, "saveToGallery n=${uris.size} ms=${SystemClock.elapsedRealtime() - started}")
        invoke.resolve(JSObject().put("uris", JSArray(uris)))
      } catch (e: Exception) {
        invoke.reject("saveToGallery: ${e.message}", e)
      }
    }
  }

  @Command
  fun shareSlides(invoke: Invoke) {
    val args = invoke.parseArgs(FilesArgs::class.java)
    try {
      if (args.files.isEmpty()) {
        throw IllegalArgumentException("no files to share")
      }
      // Must match the provider authority in the app manifest. Only
      // <cache>/exports/ is exposed (res/xml/file_paths.xml).
      val authority = "${activity.packageName}.fileprovider"
      val uris = ArrayList(args.files.map { FileProvider.getUriForFile(activity, authority, File(it)) })
      val clip = ClipData.newUri(activity.contentResolver, "Carousel slides", uris[0])
      for (uri in uris.drop(1)) {
        clip.addItem(ClipData.Item(uri))
      }
      val send = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
        type = "image/jpeg"
        putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
        clipData = clip
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      if (isInstalled(INSTAGRAM)) {
        try {
          activity.startActivity(Intent(send).setPackage(INSTAGRAM))
          Log.i(TAG, "shareSlides n=${uris.size} target=instagram")
          invoke.resolve()
          return
        } catch (e: ActivityNotFoundException) {
          Log.w(TAG, "shareSlides: Instagram refused ACTION_SEND_MULTIPLE, using the share sheet")
        }
      }
      activity.startActivity(Intent.createChooser(send, null))
      Log.i(TAG, "shareSlides n=${uris.size} target=chooser")
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject("shareSlides: ${e.message}", e)
    }
  }

  @Command
  fun deviceInfo(invoke: Invoke) {
    val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    val mem = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
    invoke.resolve(
      JSObject()
        .put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
        .put("osVersion", "${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
        .put("totalRamMb", mem.totalMem / (1024 * 1024))
    )
  }

  private fun pickerLimit(requested: Int): Int {
    val max = requested.coerceAtLeast(1)
    // The system picker throws if asked for more than its own limit.
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      minOf(max, MediaStore.getPickImagesMaxLimit())
    } else {
      max
    }
  }

  private fun urisOf(data: Intent): List<Uri> {
    val clip = data.clipData
    if (clip != null) {
      return (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    }
    return listOfNotNull(data.data)
  }

  private fun extensionFor(mime: String): String = when (mime) {
    "image/jpeg" -> "jpg"
    "image/png" -> "png"
    "image/heic" -> "heic"
    "image/heif" -> "heif"
    "image/webp" -> "webp"
    else -> MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "bin"
  }

  /**
   * Decodes with ImageDecoder (applies EXIF / HEIF rotation), downscaled so the
   * long edge is at most [maxLongEdge] (never upscaled), converted to sRGB, and
   * writes straight-alpha RGBA8 rows to a temp file the Rust side deletes.
   */
  @RequiresApi(Build.VERSION_CODES.P)
  private fun decodeToRgbaFile(src: File, maxLongEdge: Int?): JSObject {
    val started = SystemClock.elapsedRealtime()
    val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(src)) { decoder, info, _ ->
      val w = info.size.width
      val h = info.size.height
      val longEdge = maxOf(w, h)
      if (maxLongEdge != null && maxLongEdge > 0 && longEdge > maxLongEdge) {
        val s = maxLongEdge.toDouble() / longEdge
        decoder.setTargetSize(
          maxOf(1, Math.round(w * s).toInt()),
          maxOf(1, Math.round(h * s).toInt())
        )
      }
      decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
    try {
      val w = bitmap.width
      val h = bitmap.height
      val dir = File(activity.cacheDir, "heif").apply { mkdirs() }
      val out = File(dir, "${System.nanoTime()}_${tempCounter.incrementAndGet()}.rgba")
      val row = IntArray(w)
      val bytes = ByteArray(w * 4)
      // Row by row keeps the extra memory to one row, whatever the bitmap
      // config. getPixels returns unpremultiplied ARGB in sRGB.
      BufferedOutputStream(FileOutputStream(out), COPY_BUFFER).use { dst ->
        for (y in 0 until h) {
          bitmap.getPixels(row, 0, w, 0, y, w, 1)
          for (x in 0 until w) {
            val c = row[x]
            val o = x * 4
            bytes[o] = (c shr 16).toByte()
            bytes[o + 1] = (c shr 8).toByte()
            bytes[o + 2] = c.toByte()
            bytes[o + 3] = (c ushr 24).toByte()
          }
          dst.write(bytes)
        }
      }
      Log.i(TAG, "decodeHeif ${w}x${h} ms=${SystemClock.elapsedRealtime() - started}")
      return JSObject().put("path", out.absolutePath).put("width", w).put("height", h)
    } finally {
      bitmap.recycle()
    }
  }

  /** All or nothing, see [saveAllOrNothing]. */
  @RequiresApi(Build.VERSION_CODES.Q)
  private fun insertAll(files: List<String>): List<String> {
    val resolver = activity.contentResolver
    val collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val mediaStore = object : GalleryRows<Uri> {
      override fun insertPending(source: String): Uri {
        val name = File(source).name
        val pending = ContentValues().apply {
          put(MediaStore.Images.Media.DISPLAY_NAME, name)
          put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
          put(MediaStore.Images.Media.RELATIVE_PATH, GALLERY_DIR)
          put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        return resolver.insert(collection, pending) ?: throw IOException("MediaStore insert failed for $name")
      }

      override fun write(row: Uri, source: String) {
        val out = resolver.openOutputStream(row) ?: throw IOException("cannot write $row")
        out.use { dst -> FileInputStream(File(source)).use { it.copyTo(dst, COPY_BUFFER) } }
      }

      // DATE_TAKEN comes from the export's own EXIF (export.rs ordering_exif):
      // MediaProvider ignores an app-set DATE_TAKEN once it scans the file.
      override fun publish(row: Uri): Boolean {
        val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
        return resolver.update(row, done, null, null) == 1
      }

      override fun delete(row: Uri) {
        resolver.delete(row, null, null)
      }
    }
    return saveAllOrNothing(files, mediaStore) { row, e ->
      Log.w(TAG, "saveToGallery: could not remove $row after a failed save", e)
    }.map { it.toString() }
  }

  @Suppress("DEPRECATION")
  private fun isInstalled(pkg: String): Boolean = try {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      activity.packageManager.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
    } else {
      activity.packageManager.getPackageInfo(pkg, 0)
    }
    true
  } catch (e: PackageManager.NameNotFoundException) {
    false
  }
}
