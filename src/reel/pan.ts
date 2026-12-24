// How a reel moves, for the on-screen preview. The video itself is made by
// ReelEncoder.kt with the same curve; pan.test.ts and ReelPanTest.kt check
// both against the same numbers.

/** The pan rests this long on the first and the last picture. */
const HOLD_SECONDS = 0.6;
/** Time taken to reach full speed, and to stop. */
const RAMP_SECONDS = 1;

/** Shape of the video: 9:16. */
export const REEL_ASPECT = 9 / 16;

export const REEL_LENGTHS = [8, 15, 30] as const;
export type ReelLength = (typeof REEL_LENGTHS)[number];

/** A length that gives each slide about a second and a half. */
export function suggestedLength(slides: number): ReelLength {
  if (slides <= 5) return 8;
  return slides <= 12 ? 15 : 30;
}

/** How far along the pan is (0..1) at `t` (0..1): even speed, soft start and stop. */
export function panProgress(t: number, ramp: number): number {
  const x = Math.min(1, Math.max(0, t));
  const r = Math.min(0.5, Math.max(0, ramp));
  if (r === 0) return x;
  const v = 1 / (1 - r);
  if (x < r) return (v * x * x) / (2 * r);
  if (x > 1 - r) return 1 - (v * (1 - x) * (1 - x)) / (2 * r);
  return v * (x - r / 2);
}

/** Left edge of the window at `time` seconds, in the units of `travel`. */
export function panOffset(time: number, seconds: number, travel: number): number {
  const moving = seconds - 2 * HOLD_SECONDS;
  return Math.max(0, travel) * panProgress((time - HOLD_SECONDS) / moving, Math.min(0.5, RAMP_SECONDS / moving));
}
