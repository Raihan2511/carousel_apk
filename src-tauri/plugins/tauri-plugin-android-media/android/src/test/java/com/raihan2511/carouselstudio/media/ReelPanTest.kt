package com.raihan2511.carouselstudio.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same numbers as src/reel/pan.test.ts, so the preview and the video move alike. */
class ReelPanTest {
  private fun at(time: Double) = panOffset(time, 15.0, 9990.0)

  @Test
  fun matchesThePreviewsCurve() {
    assertEquals(0.0, at(0.0), 1e-6)
    assertEquals(0.0, at(0.6), 1e-6)
    assertEquals(390.234375, at(1.6), 1e-6)
    assertEquals(4995.0, at(7.5), 1e-6)
    assertEquals(9599.765625, at(13.4), 1e-6)
    assertEquals(9990.0, at(14.4), 1e-6)
    assertEquals(9990.0, at(15.0), 1e-6)
  }

  @Test
  fun neverMovesBack() {
    val xs = (0..450).map { at(it / 30.0) }
    assertTrue(xs.zipWithNext().all { (a, b) -> b >= a })
  }

  @Test
  fun staysPutWhenThePictureIsNarrowerThanTheScreen() {
    assertEquals(0.0, panOffset(5.0, 15.0, -40.0), 0.0)
  }
}
