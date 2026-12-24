// The same numbers as ReelPanTest.kt, so the preview and the video move alike.

import { describe, expect, it } from "vitest";

import { panOffset, suggestedLength } from "./pan";

const at = (time: number) => panOffset(time, 15, 9990);

describe("reel pan", () => {
  it("matches the encoder's curve", () => {
    expect(at(0)).toBe(0);
    expect(at(0.6)).toBe(0);
    expect(at(1.6)).toBeCloseTo(390.234375, 6);
    expect(at(7.5)).toBeCloseTo(4995, 6);
    expect(at(13.4)).toBeCloseTo(9599.765625, 6);
    expect(at(14.4)).toBeCloseTo(9990, 6);
    expect(at(15)).toBe(9990);
  });

  it("never moves back", () => {
    const xs = Array.from({ length: 451 }, (_, i) => at(i / 30));
    expect(xs.every((x, i) => i === 0 || x >= xs[i - 1])).toBe(true);
  });

  it("stays put when the picture is narrower than the screen", () => {
    expect(panOffset(5, 15, -40)).toBe(0);
  });

  it("suggests a longer reel for more slides", () => {
    expect([2, 5, 6, 10, 12, 13, 20].map(suggestedLength)).toEqual([8, 8, 15, 15, 15, 30, 30]);
  });
});
