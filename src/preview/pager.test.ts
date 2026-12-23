// The preview pager's bookkeeping (plan B7): at most three live canvases, and
// the page a scroll position shows.

import { describe, expect, it } from "vitest";

import { pageFromScroll, paintWindow, startPage } from "./pager";

describe("paintWindow", () => {
  it("is the current slide and one either side", () => {
    expect(paintWindow(4, 10)).toEqual([3, 4, 5]);
  });

  it("drops the missing neighbour at the first and last slide", () => {
    expect(paintWindow(0, 10)).toEqual([0, 1]);
    expect(paintWindow(9, 10)).toEqual([8, 9]);
  });

  it("is the only slide when there is one", () => {
    expect(paintWindow(0, 1)).toEqual([0]);
  });

  it("covers both slides of two", () => {
    expect(paintWindow(0, 2)).toEqual([0, 1]);
    expect(paintWindow(1, 2)).toEqual([0, 1]);
  });

  it("is empty with no slides", () => {
    expect(paintWindow(0, 0)).toEqual([]);
  });

  it("clamps a current index outside the slides", () => {
    expect(paintWindow(-3, 5)).toEqual([0, 1]);
    expect(paintWindow(12, 5)).toEqual([3, 4]);
  });

  it("never holds more than three canvases", () => {
    for (let n = 1; n <= 20; n++) {
      for (let i = 0; i < n; i++) {
        const w = paintWindow(i, n);
        expect(w.length).toBeLessThanOrEqual(3);
        expect(w).toContain(i);
      }
    }
  });
});

describe("pageFromScroll", () => {
  const W = 390;

  it("is the page scrolled to", () => {
    expect(pageFromScroll(0, W, 5)).toBe(0);
    expect(pageFromScroll(2 * W, W, 5)).toBe(2);
  });

  it("flips at half way", () => {
    expect(pageFromScroll(W * 1.49, W, 5)).toBe(1);
    expect(pageFromScroll(W * 1.5, W, 5)).toBe(2);
  });

  it("clamps overscroll at both ends", () => {
    expect(pageFromScroll(-40, W, 5)).toBe(0);
    expect(pageFromScroll(W * 7, W, 5)).toBe(4);
  });

  it("is always 0 with a single page", () => {
    expect(pageFromScroll(0, W, 1)).toBe(0);
    expect(pageFromScroll(W, W, 1)).toBe(0);
  });

  it("is 0 before the pager has a width or slides", () => {
    expect(pageFromScroll(100, 0, 5)).toBe(0);
    expect(pageFromScroll(100, Number.NaN, 5)).toBe(0);
    expect(pageFromScroll(100, W, 0)).toBe(0);
  });
});

describe("startPage", () => {
  it("opens on the editor's slide", () => {
    expect(startPage(3, "p1", "p1", 10)).toBe(3);
    expect(startPage(0, "p1", "p1", 10)).toBe(0);
  });

  it("clamps to the slides that exist", () => {
    expect(startPage(7, "p1", "p1", 3)).toBe(2);
    expect(startPage(-1, "p1", "p1", 3)).toBe(0);
    expect(startPage(Number.NaN, "p1", "p1", 3)).toBe(0);
    expect(startPage(2, "p1", "p1", 0)).toBe(0);
  });

  it("starts at the first slide when the editor's view is of another project", () => {
    expect(startPage(4, "p0", "p1", 10)).toBe(0);
    expect(startPage(4, null, "p1", 10)).toBe(0);
  });
});
