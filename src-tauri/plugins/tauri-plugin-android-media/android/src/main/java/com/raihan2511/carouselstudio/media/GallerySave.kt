package com.raihan2511.carouselstudio.media

/** The four gallery operations [saveAllOrNothing] needs; MediaStore in the app, a fake in tests. */
internal interface GalleryRows<R> {
  /** A new row the gallery does not show yet (IS_PENDING = 1). */
  fun insertPending(source: String): R
  /** Copy the file at `source` into `row`. */
  fun write(row: R, source: String)
  /** Make `row` visible (IS_PENDING = 0). Returns false if nothing was updated. */
  fun publish(row: R): Boolean
  fun delete(row: R)
}

/**
 * All or nothing (review finding #4): every file is first written to a hidden
 * row, then all rows are published. If any step fails, every row of this
 * attempt is deleted and the error is rethrown, so the gallery never shows
 * part of a carousel and a retry cannot duplicate slides.
 */
internal fun <R> saveAllOrNothing(
  files: List<String>,
  gallery: GalleryRows<R>,
  onCleanupError: (R, Exception) -> Unit = { _, _ -> },
): List<R> {
  val rows = ArrayList<R>(files.size)
  try {
    for (source in files) {
      val row = gallery.insertPending(source)
      rows.add(row)
      gallery.write(row, source)
    }
    for (row in rows) {
      if (!gallery.publish(row)) throw java.io.IOException("could not publish $row")
    }
  } catch (e: Exception) {
    for (row in rows) {
      try {
        gallery.delete(row)
      } catch (cleanup: Exception) {
        onCleanupError(row, cleanup)
      }
    }
    throw e
  }
  return rows
}
