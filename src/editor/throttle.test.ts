import { describe, expect, it } from "vitest";

import { PANORAMA_GESTURE_MS, repaintDelay } from "./throttle";

describe("repaintDelay", () => {
  it("repaints at once outside a gesture, however recent the last one", () => {
    expect(repaintDelay(1000, 999, false, PANORAMA_GESTURE_MS)).toBe(0);
    expect(repaintDelay(1000, -Infinity, false, PANORAMA_GESTURE_MS)).toBe(0);
  });

  it("during a gesture, waits out the rest of the interval since the last repaint", () => {
    expect(repaintDelay(1050, 1000, true, 200)).toBe(150);
    expect(repaintDelay(1000, 1000, true, 200)).toBe(200);
    expect(repaintDelay(1200, 1000, true, 200)).toBe(0);
    expect(repaintDelay(5000, 1000, true, 200)).toBe(0);
  });

  it("the first repaint of a gesture is never held back", () => {
    expect(repaintDelay(10, -Infinity, true, 200)).toBe(0);
  });

  it("a gesture's frames repaint at most once per interval", () => {
    // 60 frames at ~16.7 ms; repaint whenever the delay says now.
    let last = -Infinity;
    const painted: number[] = [];
    for (let f = 0; f < 60; f++) {
      const now = Math.round(f * 16.7);
      if (repaintDelay(now, last, true, 200) === 0) {
        painted.push(now);
        last = now;
      }
    }
    for (let i = 1; i < painted.length; i++) expect(painted[i] - painted[i - 1]).toBeGreaterThanOrEqual(200);
    expect(painted.length).toBe(5);
  });
});
