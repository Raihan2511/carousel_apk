// Crop-mode gestures (lane D2): a drag pans the photo with the finger and a
// pinch zooms it about the pinch centre, whatever the box's rotation and
// flips, clamped by the core (`panCrop`, `zoomCrop`). Needs `pnpm wasm` first.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { coverCrop, imageToWorld, initGeometrySync } from "../../core/geometry";
import type { CropRect, Layer, Transform } from "../../core/types";
import { applyMatrix, type Point } from "../gestures";
import { type View, worldToScreen } from "../view";
import { cropDrag, cropPinch } from "./cropGestures";

const SRC_W = 2000;
const SRC_H = 1000;
const BLACK = { r: 0, g: 0, b: 0, a: 255 };

const tr = (rotationDeg = 0, flipX = false, flipY = false): Transform => ({
  cx: 1000,
  cy: 500,
  width: 500,
  height: 500,
  rotationDeg,
  flipX,
  flipY,
});

const photo = (transform: Transform, crop: CropRect): Layer => ({
  id: "p",
  kind: { type: "image", asset: "a", srcWidth: SRC_W, srcHeight: SRC_H, crop, adjust: null },
  transform,
  opacity: 1,
  blend: "normal",
  mask: null,
  locked: false,
  hidden: false,
  frame: null,
});

/** Half size, so one screen px is two world px. */
const view: View = { scale: 0.5, tx: 0, ty: 0 };

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL("../../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url));
  initGeometrySync(readFileSync(wasmPath));
});

/** Where photo pixel `q` (of the original) is on screen under crop `c`. */
const onScreen = (t: Transform, c: CropRect, q: Point): Point =>
  worldToScreen(view, ...applyMatrix(imageToWorld(t, c, SRC_W, SRC_H), ...q));

const near = (a: Point, b: Point) => {
  expect(a[0]).toBeCloseTo(b[0], 6);
  expect(a[1]).toBeCloseTo(b[1], 6);
};

describe("cropDrag", () => {
  // The 2:1 photo in a square box: cropped to its middle half across, full height.
  const cover = () => coverCrop(SRC_W, SRC_H, 500, 500);

  it("moves the photo right with the finger: the crop moves left by the local distance", () => {
    expect(cover()).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 });
    // 20 screen px = 40 world = 40 local px; one local px is 0.5 / 500 of the photo.
    const c = cropDrag(photo(tr(), cover()), cover(), view, [100, 100], [120, 100]);
    expect(c.x).toBeCloseTo(0.21, 12);
    expect([c.y, c.w, c.h]).toEqual([0, 0.5, 1]);
  });

  it("turns the finger's move with a box rotated 90°: down the screen is along the photo", () => {
    const l = photo(tr(90), cover());
    const down = cropDrag(l, cover(), view, [100, 100], [100, 120]);
    expect(down.x).toBeCloseTo(0.21, 12);
    // Across the screen is up and down the photo, which has no room to move.
    const across = cropDrag(l, cover(), view, [100, 100], [130, 100]);
    expect(across.x).toBeCloseTo(0.25, 12);
    expect(across.y).toBe(0);
  });

  it("mirrors with a flipped box, so the photo still follows the finger", () => {
    const c = cropDrag(photo(tr(0, true), cover()), cover(), view, [100, 100], [120, 100]);
    expect(c.x).toBeCloseTo(0.29, 12);
  });

  it("keeps the photo pixel under the finger, rotated and flipped", () => {
    // Zoomed in, near the middle: room to move every way.
    const c0: CropRect = { x: 0.4, y: 0.3, w: 0.125, h: 0.25 };
    for (const t of [tr(37), tr(-120, true), tr(200, false, true), tr(90, true, true)]) {
      const q: Point = [0.46 * SRC_W, 0.42 * SRC_H];
      const start = onScreen(t, c0, q);
      const now: Point = [start[0] + 7, start[1] - 5];
      near(onScreen(t, cropDrag(photo(t, c0), c0, view, start, now), q), now);
    }
  });

  it("stops at the photo's edge", () => {
    const far = cropDrag(photo(tr(), cover()), cover(), view, [100, 100], [2100, -900]);
    expect(far).toEqual({ x: 0, y: 0, w: 0.5, h: 1 });
    const back = cropDrag(photo(tr(), cover()), cover(), view, [100, 100], [-1900, 100]);
    expect(back.x).toBeCloseTo(0.5, 12);
  });

  it("leaves the crop alone for a degenerate box or a layer that is not a photo", () => {
    const flat = { ...tr(), width: 0 };
    expect(cropDrag(photo(flat, cover()), cover(), view, [0, 0], [50, 0])).toEqual(cover());
    const c0 = cover();
    const shape: Layer = { ...photo(tr(), c0), kind: { type: "shape", shape: "rect", fill: BLACK } };
    expect(cropDrag(shape, c0, view, [0, 0], [50, 0])).toBe(c0);
  });
});

describe("cropPinch", () => {
  const cover = () => coverCrop(SRC_W, SRC_H, 500, 500);
  /** The box's centre on screen. */
  const centre = worldToScreen(view, 1000, 500);

  it("zooms in about the pinch centre", () => {
    const c = cropPinch(photo(tr(), cover()), cover(), view, centre, 2);
    expect(c.w).toBeCloseTo(0.25, 12);
    expect(c.h).toBeCloseTo(0.5, 12);
    expect(c.x).toBeCloseTo(0.375, 12);
    expect(c.y).toBeCloseTo(0.25, 12);
  });

  it("keeps the photo pixel under the pinch centre, rotated 90° or flipped", () => {
    const c0: CropRect = { x: 0.3, y: 0.2, w: 0.25, h: 0.5 };
    for (const t of [tr(90), tr(0, true), tr(-30, false, true)]) {
      const q: Point = [0.4 * SRC_W, 0.45 * SRC_H];
      const at = onScreen(t, c0, q);
      for (const k of [1.6, 0.7]) near(onScreen(t, cropPinch(photo(t, c0), c0, view, at, k), q), at);
    }
  });

  it("zooms about the box corner under the fingers, wherever rotation and flips put it", () => {
    // Local (0, 0): world (750, 250) unrotated; (1250, 250) turned 90° clockwise or flipped across.
    for (const [t, corner] of [
      [tr(), [750, 250]],
      [tr(90), [1250, 250]],
      [tr(0, true), [1250, 250]],
    ] as [Transform, Point][]) {
      const c = cropPinch(photo(t, cover()), cover(), view, worldToScreen(view, ...corner), 2);
      expect(c.x).toBeCloseTo(0.25, 12);
      expect(c.y).toBeCloseTo(0, 12);
      expect(c.w).toBeCloseTo(0.25, 12);
    }
  });

  it("clamps: never past 16× in, never out past the cover crop, never off the photo", () => {
    const inMax = cropPinch(photo(tr(), cover()), cover(), view, centre, 1000);
    expect(inMax.w).toBeCloseTo(0.5 / 16, 12);
    expect(inMax.h).toBeCloseTo(1 / 16, 12);
    expect(cropPinch(photo(tr(), cover()), cover(), view, centre, 0.25)).toEqual(cover());
    // Zoomed in at the photo's right edge, then out about a point far off the box: still inside [0, 1].
    const edge: CropRect = { x: 0.75, y: 0.5, w: 0.25, h: 0.5 };
    const out = cropPinch(photo(tr(), edge), edge, view, [-500, -500], 0.6);
    expect(out.x).toBeGreaterThanOrEqual(0);
    expect(out.x + out.w).toBeLessThanOrEqual(1 + 1e-12);
    expect(out.y + out.h).toBeLessThanOrEqual(1 + 1e-12);
    expect(out.w).toBeCloseTo(0.25 / 0.6, 12);
  });

  it("leaves the crop alone for a degenerate box or a layer that is not a photo", () => {
    const c0 = cover();
    expect(cropPinch(photo({ ...tr(), height: 0 }, c0), c0, view, centre, 2)).toEqual(c0);
    const shape: Layer = { ...photo(tr(), c0), kind: { type: "shape", shape: "ellipse", fill: BLACK } };
    expect(cropPinch(shape, c0, view, centre, 2)).toBe(c0);
  });
});
