import { describe, expect, it } from "vitest";

import { compareRenders, findBlobs, flatMask, type RgbaImage, T3_LIMITS } from "./compare";

function image(w: number, h: number, fill: [number, number, number]): RgbaImage {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([...fill, 255], i * 4);
  return { width: w, height: h, data };
}

function rect(img: RgbaImage, x0: number, y0: number, w: number, h: number, rgb: [number, number, number]) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) img.data.set([...rgb, 255], (y * img.width + x) * 4);
}

const clone = (img: RgbaImage): RgbaImage => ({ ...img, data: img.data.slice() });

/** A grey slide with a gradient, a hard edge, and one marker of each colour. */
function scene(shift = 0): RgbaImage {
  const img = image(120, 90, [200, 200, 200]);
  for (let y = 0; y < 90; y++) for (let x = 60; x < 120; x++) img.data.set([x, 128, 255 - x, 255], (y * 120 + x) * 4);
  rect(img, 20, 20, 20, 20, [30, 30, 30]); // hard-edged dark square
  rect(img, 5 + shift, 5, 6, 6, [255, 0, 0]);
  rect(img, 100 + shift, 5, 6, 6, [0, 255, 0]);
  rect(img, 5 + shift, 75, 6, 6, [0, 0, 255]);
  rect(img, 100 + shift, 75, 6, 6, [255, 0, 255]);
  return img;
}

describe("findBlobs", () => {
  it("finds separate blobs of one colour with pixel-centre centroids", () => {
    const img = image(20, 10, [0, 0, 0]);
    rect(img, 1, 1, 2, 2, [255, 0, 0]);
    rect(img, 10, 4, 3, 3, [250, 10, 5]);
    const blobs = findBlobs(img, [255, 0, 0], 60, 1);
    expect(blobs).toEqual([
      { x: 2, y: 2, pixels: 4 },
      { x: 11.5, y: 5.5, pixels: 9 },
    ]);
  });

  it("does not confuse magenta with red or blue", () => {
    const img = image(10, 10, [0, 0, 0]);
    rect(img, 2, 2, 3, 3, [255, 0, 255]);
    expect(findBlobs(img, [255, 0, 0], 60, 1)).toHaveLength(0);
    expect(findBlobs(img, [0, 0, 255], 60, 1)).toHaveLength(0);
    expect(findBlobs(img, [255, 0, 255], 60, 1)).toHaveLength(1);
  });
});

describe("flatMask", () => {
  it("excludes edges and the 1 px border", () => {
    const img = image(10, 10, [100, 100, 100]);
    rect(img, 5, 0, 5, 10, [200, 100, 100]);
    const m = flatMask(img, 4);
    expect(m[5 * 10 + 2]).toBe(1);
    expect(m[5 * 10 + 4]).toBe(0); // next to the edge
    expect(m[5 * 10 + 5]).toBe(0);
    expect(m[0]).toBe(0);
  });
});

describe("compareRenders", () => {
  it("passes identical renders with zero error", () => {
    const r = compareRenders(scene(), scene());
    expect(r.reasons).toEqual([]);
    expect(r.pass).toBe(true);
    expect(r.markers).toHaveLength(4);
    expect(r.meanAbsError).toEqual([0, 0, 0]);
    expect(r.flatPixels).toBeGreaterThan(1000);
  });

  it("allows markers 1 px off, rejects 2 px", () => {
    expect(compareRenders(scene(), scene(1)).markers.every((m) => Math.abs(m.dx) === 1)).toBe(true);
    // The flat-area check is on the core's flat pixels; a 1 px shift moves
    // only marker edges, which are not flat.
    expect(compareRenders(scene(), scene(1)).pass).toBe(true);
    const off = compareRenders(scene(), scene(2));
    expect(off.pass).toBe(false);
    expect(off.reasons.some((s) => s.includes("off by (2.00, 0.00)"))).toBe(true);
  });

  it("fails a missing marker and reports an extra one", () => {
    const pre = scene();
    rect(pre, 5, 5, 6, 6, [200, 200, 200]); // erase red
    rect(pre, 50, 40, 5, 5, [0, 255, 0]); // stray green
    const r = compareRenders(scene(), pre);
    expect(r.pass).toBe(false);
    expect(r.reasons.join("\n")).toMatch(/red marker .* missing in preview/);
    expect(r.extraPreviewMarkers.green).toBe(1);
  });

  it("tolerates 2/255 on flat areas but not 3/255", () => {
    const shifted = (d: number) => {
      const img = clone(scene());
      for (let i = 0; i < img.data.length; i += 4) {
        img.data[i] = Math.min(255, img.data[i] + d);
        img.data[i + 1] = Math.min(255, img.data[i + 1] + d);
      }
      return img;
    };
    expect(compareRenders(scene(), shifted(2)).meanAbsError[2]).toBe(0);
    expect(compareRenders(scene(), shifted(2)).pass).toBe(true);
    const bad = compareRenders(scene(), shifted(3));
    expect(bad.pass).toBe(false);
    expect(bad.reasons.join("\n")).toMatch(/mean abs error R/);
  });

  it("ignores different anti-aliasing on edges", () => {
    const pre = scene();
    // Soften the dark square's left edge, as a different rasteriser might.
    for (let y = 20; y < 40; y++) pre.data.set([115, 115, 115, 255], (y * 120 + 19) * 4);
    expect(compareRenders(scene(), pre).pass).toBe(true);
  });

  it("fails on a local fault even when the global mean is within limits", () => {
    const big = (): RgbaImage => image(320, 320, [200, 200, 200]);
    const pre = big();
    rect(pre, 64, 64, 32, 32, [100, 200, 200]); // one tile of 100 tiles is wrong
    const r = compareRenders(big(), pre);
    expect(r.meanAbsError.every((e) => e <= T3_LIMITS.maxMeanAbsError)).toBe(true); // ≈ 1/255 globally
    expect(r.pass).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/worst tile/);
    expect(r.worstTile).toEqual({ x: 64, y: 64, meanAbsError: 100 });
  });

  it("rejects a size mismatch", () => {
    const r = compareRenders(scene(), image(10, 10, [0, 0, 0]));
    expect(r.pass).toBe(false);
    expect(r.reasons[0]).toMatch(/size differs/);
  });
});
