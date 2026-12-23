// When a costly repaint that follows the project may run. During a gesture
// the project changes every frame; the overview strip's panorama (every layer
// of every slide) need not keep up with that, so it is redrawn at most every
// `intervalMs` while a gesture is live, and at once otherwise (an undo, an
// added layer, the gesture's end).

/** Overview strip: least time between panorama repaints during a gesture. */
export const PANORAMA_GESTURE_MS = 200;

/**
 * Milliseconds to wait before the next repaint; 0 means now. `lastAt` is when
 * the previous one ran (-Infinity: never).
 */
export function repaintDelay(now: number, lastAt: number, gestureActive: boolean, intervalMs: number): number {
  if (!gestureActive) return 0;
  return Math.max(0, lastAt + intervalMs - now);
}
