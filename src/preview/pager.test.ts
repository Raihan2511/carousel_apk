// The preview pager's bookkeeping (plan B7): at most three live canvases, the
// page a scroll position shows, and the Grid tab's crop of the first slide
// (the crop is the real core's through wasm: needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { initGeometrySync, profileGridCrop } from "../core/geometry";
import { slideSize } from "../editor/view";
import { gridTile, pageFromScroll, paintWindow, startPage } from "./pager";

beforeAll(() => {
  initGeometrySync(readFileSync(fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))));
});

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

describe("gridTile", () => {
  /** Where slide-local world point (x, y) lands on the tile canvas. */
  const onTile = (t: ReturnType<typeof gridTile>, x: number, y: number) => [(x - t.x) * t.k, (y - t.y) * t.k];

  it.each(["portrait3x4", "portrait4x5", "square"] as const)(
    "%s: the profile grid's centred 3:4 crop fills a 3:4 tile exactly",
    (aspect) => {
      const crop = profileGridCrop(aspect);
      const [w, h] = slideSize(aspect);
      // A centred 3:4 window of the slide.
      expect(crop.w / crop.h).toBeCloseTo(3 / 4, 12);
      expect(crop.x + crop.w / 2).toBeCloseTo(w / 2, 9);
      expect(crop.y + crop.h / 2).toBeCloseTo(h / 2, 9);

      // A 120 css px tile on a 3× screen.
      const t = gridTile(crop, 360);
      expect(t.width).toBe(360);
      expect(t.height).toBe(480);
      const [x0, y0] = onTile(t, crop.x, crop.y);
      const [x1, y1] = onTile(t, crop.x + crop.w, crop.y + crop.h);
      expect([x0, y0]).toEqual([0, 0]);
      expect(x1).toBeCloseTo(t.width, 9);
      expect(y1).toBeCloseTo(t.height, 9);
    },
  );

  it("crops the sides of square and 4:5 slides; a 3:4 slide shows whole", () => {
    expect(profileGridCrop("square")).toEqual({ x: 135, y: 0, w: 810, h: 1080 });
    expect(profileGridCrop("portrait4x5")).toEqual({ x: 33.75, y: 0, w: 1012.5, h: 1350 });
    expect(profileGridCrop("portrait3x4")).toEqual({ x: 0, y: 0, w: 1080, h: 1440 });
  });

  it("never draws past 1 device px per world px, and nothing before the tile has a width", () => {
    const crop = profileGridCrop("portrait3x4");
    const big = gridTile(crop, 5000);
    expect(big.k).toBe(1);
    expect([big.width, big.height]).toEqual([1080, 1440]);
    const none = gridTile(crop, 0);
    expect(none.k).toBe(0);
    expect([none.width, none.height]).toEqual([1, 1]);
  });
});
