package com.raihan2511.carouselstudio.media

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Review finding #4: a failure at any step leaves no slide behind, visible or hidden. */
class GallerySaveTest {
  private class FakeGallery(
    val failInsertAt: Int = -1,
    val failWriteAt: Int = -1,
    val failPublishAt: Int = -1,
  ) : GalleryRows<Int> {
    var next = 0
    val pending = LinkedHashSet<Int>()
    val visible = LinkedHashSet<Int>()
    val written = HashSet<Int>()
    private var publishes = 0

    override fun insertPending(source: String): Int {
      if (next == failInsertAt) throw IOException("insert $source")
      return next++.also { pending.add(it) }
    }

    override fun write(row: Int, source: String) {
      if (row == failWriteAt) throw IOException("disk full at $source")
      written.add(row)
    }

    override fun publish(row: Int): Boolean {
      if (publishes++ == failPublishAt) return false
      pending.remove(row)
      visible.add(row)
      return true
    }

    override fun delete(row: Int) {
      pending.remove(row)
      visible.remove(row)
    }
  }

  private val ten = (1..10).map { "carousel_%02d.jpg".format(it) }

  @Test
  fun allSlidesArePublishedInOrder() {
    val g = FakeGallery()
    assertEquals((0 until 10).toList(), saveAllOrNothing(ten, g))
    assertEquals((0 until 10).toList(), g.visible.toList())
    assertTrue(g.pending.isEmpty())
  }

  @Test
  fun aFailureAtAnyStepLeavesNothingBehind() {
    for (at in 0 until 10) {
      for (g in listOf(FakeGallery(failInsertAt = at), FakeGallery(failWriteAt = at), FakeGallery(failPublishAt = at))) {
        try {
          saveAllOrNothing(ten, g)
          fail("expected a failure at slide $at")
        } catch (e: IOException) {
          // expected
        }
        assertTrue("visible rows left after failure at $at: ${g.visible}", g.visible.isEmpty())
        assertTrue("hidden rows left after failure at $at: ${g.pending}", g.pending.isEmpty())
      }
    }
  }

  @Test
  fun aRetryAfterAFailureGivesExactlyOneSet() {
    val g = FakeGallery(failWriteAt = 5)
    try {
      saveAllOrNothing(ten, g)
    } catch (e: IOException) {
      // first attempt fails mid-batch
    }
    val retry = FakeGallery()
    retry.next = g.next // row ids keep counting, like MediaStore ids
    val rows = saveAllOrNothing(ten, retry)
    assertEquals(10, retry.visible.size)
    assertEquals(rows, retry.visible.toList())
    assertTrue(g.visible.isEmpty() && g.pending.isEmpty())
  }

  @Test
  fun cleanupErrorsAreReportedAndTheOriginalErrorWins() {
    val g = object : GalleryRows<Int> {
      var n = 0
      override fun insertPending(source: String) = n++
      override fun write(row: Int, source: String) { if (row == 2) throw IOException("original") }
      override fun publish(row: Int) = true
      override fun delete(row: Int) = throw IllegalStateException("cleanup $row")
    }
    val cleanupFailures = ArrayList<Int>()
    try {
      saveAllOrNothing(ten, g) { row, _ -> cleanupFailures.add(row) }
      fail("expected a failure")
    } catch (e: IOException) {
      assertEquals("original", e.message)
    }
    assertEquals(listOf(0, 1, 2), cleanupFailures)
  }
}
