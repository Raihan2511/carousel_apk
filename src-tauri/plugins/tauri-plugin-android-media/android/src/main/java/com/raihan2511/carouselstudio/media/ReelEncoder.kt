package com.raihan2511.carouselstudio.media

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Canvas
import android.graphics.Rect
import android.graphics.RectF
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES20
import android.opengl.GLUtils
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.ceil
import kotlin.math.roundToInt

/** Thrown when the user stops a reel. The app shows nothing for "cancelled". */
class ReelCancelled : IOException("reel cancelled")

/**
 * How far along the pan is (0..1) at [t] (0..1 of the moving part): even speed
 * with a soft start and stop, each [ramp] long. `src/reel/pan.ts` is the same
 * curve for the on-screen preview; both are tested against the same numbers.
 */
fun panProgress(t: Double, ramp: Double): Double {
  val x = t.coerceIn(0.0, 1.0); val r = ramp.coerceIn(0.0, 0.5)
  if (r == 0.0) return x
  val v = 1.0 / (1.0 - r)
  return when {
    x < r -> v * x * x / (2 * r)
    x > 1 - r -> 1 - v * (1 - x) * (1 - x) / (2 * r)
    else -> v * (x - r / 2)
  }
}

/** Left edge of the window at [time] seconds, in slide pixels, for a pan of [travel] over [seconds]. */
fun panOffset(time: Double, seconds: Double, travel: Double): Double {
  val moving = seconds - 2 * REEL_HOLD_SECONDS
  return maxOf(0.0, travel) * panProgress((time - REEL_HOLD_SECONDS) / moving, minOf(0.5, REEL_RAMP_SECONDS / moving))
}

/** Asks EGL for a surface a video encoder can read. */
private const val EGL_RECORDABLE_ANDROID = 0x3142

/** The pan rests this long on the first and the last picture. */
const val REEL_HOLD_SECONDS = 0.6
/** Time taken to reach full speed, and to stop. */
const val REEL_RAMP_SECONDS = 1.0
const val REEL_FPS = 30
const val REEL_BIT_RATE = 12_000_000

/**
 * Pans a 9:16 window over the exported slides and writes a silent H.264 MP4.
 * The slides are the export's own files, so the video shows the same picture
 * as the carousel. Frames go from OpenGL straight into the phone's encoder;
 * only the slides in view are in memory. Runs on the calling thread.
 *
 * [onProgress] gets 0..1. When [isCancelled] turns true, [run] throws
 * [ReelCancelled]. A run that fails or is cancelled leaves no file.
 */
class ReelEncoder(
  private val slides: List<File>,
  private val out: File,
  private val seconds: Double,
  private val onProgress: (Double) -> Unit = {},
  private val isCancelled: () -> Boolean = { false },
) {
  class Result(val width: Int, val height: Int, val frames: Int, val encoder: String)

  private val fps = REEL_FPS
  private var width = 1080
  private var height = 1920

  private val slideW: Int
  private val slideH: Int
  private val textures = LinkedHashMap<Int, Int>()
  private var track = -1
  private var muxing = false

  init {
    val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(slides[0].path, o); slideW = o.outWidth; slideH = o.outHeight
    if (slideW <= 0) throw IOException("unreadable slide 1")
  }

  fun run(): Result {
    val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
    var egl: Egl? = null; var muxer: MediaMuxer? = null; var done = false
    try {
      val sizes = codec.codecInfo.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC).videoCapabilities
      if (sizes != null && !sizes.isSizeSupported(width, height)) {
        width = 720
        height = 1280
      }
      codec.configure(format(), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      val surface = codec.createInputSurface()
      egl = Egl(surface); codec.start()
      muxer = MediaMuxer(out.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      val program = program()
      GLES20.glUseProgram(program); GLES20.glViewport(0, 0, width, height)
      val frames = (seconds * fps).roundToInt()
      val view = slideH.toDouble() * width / height
      val travel = slideW.toDouble() * slides.size - view
      for (f in 0 until frames) {
        if (isCancelled()) throw ReelCancelled()
        drain(codec, muxer, false)
        val x = panOffset(f / fps.toDouble(), seconds, travel)
        val first = (x / slideW).toInt().coerceIn(0, slides.size - 1)
        val last = ceil((x + view) / slideW).toInt().minus(1).coerceIn(first, slides.size - 1)
        textures.keys.filter { it < first || it > last }.forEach { GLES20.glDeleteTextures(1, intArrayOf(textures.remove(it)!!), 0) }
        GLES20.glClearColor(0f, 0f, 0f, 1f); GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
        for (i in first..last) draw(program, textures.getOrPut(i) { load(i) }, (i * slideW - x) / view, slideW / view)
        egl.present(f * 1_000_000_000L / fps)
        onProgress((f + 1.0) / frames)
      }
      codec.signalEndOfInputStream(); drain(codec, muxer, true)
      if (muxing) muxer.stop()
      done = true
      return Result(width, height, frames, codec.name)
    } finally {
      egl?.release()
      runCatching { codec.stop() }
      codec.release()
      runCatching { muxer?.release() }
      if (!done) out.delete()
    }
  }

  private fun format() = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
    setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
    setInteger(MediaFormat.KEY_BIT_RATE, REEL_BIT_RATE)
    setInteger(MediaFormat.KEY_FRAME_RATE, fps)
    setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
    setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT709)
    setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED)
    setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_SDR_VIDEO)
  }

  /** A slide with its neighbours' touching pixel columns, so smoothing never sees an edge at a cut. */
  private fun load(i: Int): Int {
    val body = BitmapFactory.decodeFile(slides[i].path) ?: throw IOException("unreadable slide $i")
    val tile = Bitmap.createBitmap(slideW + 2, slideH, Bitmap.Config.ARGB_8888); val c = Canvas(tile)
    c.drawBitmap(body, 1f, 0f, null)
    edge(i - 1, slideW - 1, c, 0f, body, 0); edge(i + 1, 0, c, slideW + 1f, body, slideW - 1)
    body.recycle()
    val id = IntArray(1); GLES20.glGenTextures(1, id, 0); GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, id[0])
    for ((k, v) in listOf(GLES20.GL_TEXTURE_MIN_FILTER to GLES20.GL_LINEAR, GLES20.GL_TEXTURE_MAG_FILTER to GLES20.GL_LINEAR,
      GLES20.GL_TEXTURE_WRAP_S to GLES20.GL_CLAMP_TO_EDGE, GLES20.GL_TEXTURE_WRAP_T to GLES20.GL_CLAMP_TO_EDGE)) GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, k, v)
    GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, tile, 0); tile.recycle()
    return id[0]
  }

  @Suppress("DEPRECATION")
  private fun edge(i: Int, column: Int, c: Canvas, at: Float, own: Bitmap, ownColumn: Int) {
    if (i !in slides.indices) { c.drawBitmap(own, Rect(ownColumn, 0, ownColumn + 1, slideH), RectF(at, 0f, at + 1, slideH.toFloat()), null); return }
    val d = BitmapRegionDecoder.newInstance(slides[i].path, false) ?: throw IOException("unreadable slide $i")
    val b = d.decodeRegion(Rect(column, 0, column + 1, slideH), null); d.recycle()
    c.drawBitmap(b, at, 0f, null); b.recycle()
  }

  private fun draw(p: Int, tex: Int, left: Double, w: Double) {
    val x0 = (left * 2 - 1).toFloat(); val x1 = ((left + w) * 2 - 1).toFloat()
    val u0 = 1f / (slideW + 2); val u1 = (slideW + 1f) / (slideW + 2)
    val v = ByteBuffer.allocateDirect(64).order(ByteOrder.nativeOrder()).asFloatBuffer()
    v.put(floatArrayOf(x0, -1f, u0, 1f, x1, -1f, u1, 1f, x0, 1f, u0, 0f, x1, 1f, u1, 0f))
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, tex)
    for ((name, at) in listOf("p" to 0, "u" to 2)) {
      val a = GLES20.glGetAttribLocation(p, name); v.position(at)
      GLES20.glEnableVertexAttribArray(a); GLES20.glVertexAttribPointer(a, 2, GLES20.GL_FLOAT, false, 16, v)
    }
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    val e = GLES20.glGetError(); if (e != 0) throw IOException("GL error $e")
  }

  private fun program(): Int {
    fun shader(type: Int, src: String) = GLES20.glCreateShader(type).also { GLES20.glShaderSource(it, src); GLES20.glCompileShader(it) }
    val p = GLES20.glCreateProgram()
    GLES20.glAttachShader(p, shader(GLES20.GL_VERTEX_SHADER, "attribute vec2 p; attribute vec2 u; varying highp vec2 q; void main(){ q=u; gl_Position=vec4(p,0.,1.); }"))
    GLES20.glAttachShader(p, shader(GLES20.GL_FRAGMENT_SHADER, "precision highp float; varying highp vec2 q; uniform sampler2D t; void main(){ gl_FragColor=texture2D(t,q); }"))
    GLES20.glLinkProgram(p)
    val ok = IntArray(1); GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, ok, 0)
    if (ok[0] == 0) throw IOException("shader: " + GLES20.glGetProgramInfoLog(p))
    return p
  }

  private fun drain(codec: MediaCodec, muxer: MediaMuxer, end: Boolean) {
    val info = MediaCodec.BufferInfo(); val deadline = System.nanoTime() + 10_000_000_000L
    while (true) {
      val i = codec.dequeueOutputBuffer(info, if (end) 10_000L else 0L)
      if (i == MediaCodec.INFO_TRY_AGAIN_LATER) { if (!end) return; if (System.nanoTime() > deadline) throw IOException("encoder did not finish") }
      else if (i == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { track = muxer.addTrack(codec.outputFormat); muxer.start(); muxing = true }
      else if (i >= 0) {
        if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0 && info.size > 0) muxer.writeSampleData(track, codec.getOutputBuffer(i)!!, info)
        codec.releaseOutputBuffer(i, false)
        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
      }
    }
  }

  private class Egl(private val window: android.view.Surface) {
    private val display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
    private val context: EGLContext
    private val surface: EGLSurface
    init {
      val v = IntArray(2); check(EGL14.eglInitialize(display, v, 0, v, 1))
      val configs = arrayOfNulls<EGLConfig>(1); val n = IntArray(1)
      EGL14.eglChooseConfig(display, intArrayOf(EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT, EGL_RECORDABLE_ANDROID, 1, EGL14.EGL_NONE), 0, configs, 0, 1, n, 0)
      check(n[0] > 0) { "no recordable EGL config" }
      context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0)
      surface = EGL14.eglCreateWindowSurface(display, configs[0], window, intArrayOf(EGL14.EGL_NONE), 0)
      check(EGL14.eglMakeCurrent(display, surface, surface, context))
    }
    fun present(ns: Long) { EGLExt.eglPresentationTimeANDROID(display, surface, ns); if (!EGL14.eglSwapBuffers(display, surface)) throw IOException("eglSwapBuffers " + EGL14.eglGetError()) }
    fun release() {
      EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
      EGL14.eglDestroySurface(display, surface); EGL14.eglDestroyContext(display, context); EGL14.eglReleaseThread(); EGL14.eglTerminate(display); window.release()
    }
  }
}
