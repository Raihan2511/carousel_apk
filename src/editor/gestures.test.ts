// Touch routing and handle maths (plan D4): tap selects the topmost layer or
// clears, a drag moves only the selected layer (else it pans), a pinch on a
// layer transforms it (else it zooms the view), the corner handle scales
// about the centre, the knob rotates, and moves snap through the core (D5).
// Needs `pnpm wasm` first.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { initGeometrySync, layerLocalToWorld } from "../core/geometry";
import type { Layer, Transform } from "../core/types";
import {
  applyMatrix,
  hitHandle,
  hitLayer,
  KNOB_OFFSET_PX,
  MIN_LAYER_PX,
  moveLayer,
  normaliseDeg,
  pinchLayer,
  rotateLayer,
  routeDrag,
  routePinch,
  routeTap,
  scaleLayer,
  selectionHandles,
} from "./gestures";
import { worldToScreen } from "./view";

const t = (cx: number, cy: number, width: number, height: number, rotationDeg = 0): Transform => ({
  cx,
  cy,
  width,
  height,
  rotationDeg,
  flipX: false,
  flipY: false,
});

const layer = (id: string, transform: Transform): Layer => ({
  id,
  kind: { type: "shape", shape: "rect", fill: { r: 0, g: 0, b: 0, a: 255 } },
  transform,
  opacity: 1,
  blend: "normal",
  mask: null,
});

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url));
  initGeometrySync(readFileSync(wasmPath));
});

describe("routing", () => {
  it("a drag moves only the selected layer; anything else pans", () => {
    expect(routeDrag({ handle: null, onSelected: true })).toBe("moveLayer");
    // On an unselected photo, or on empty canvas: the view pans (tap first, then drag).
    expect(routeDrag({ handle: null, onSelected: false })).toBe("panView");
    expect(routeDrag({ handle: "scale", onSelected: false })).toBe("scaleLayer");
    expect(routeDrag({ handle: "rotate", onSelected: true })).toBe("rotateLayer");
  });

  it("a tap selects the topmost layer, clears on empty canvas, keeps it on a handle", () => {
    expect(routeTap({ handle: null, topHit: "b", selectedId: "a" })).toBe("b");
    expect(routeTap({ handle: null, topHit: null, selectedId: "a" })).toBeNull();
    expect(routeTap({ handle: "rotate", topHit: null, selectedId: "a" })).toBe("a");
  });

  it("a pinch transforms the layer under it (the selected one first), else zooms the view", () => {
    expect(routePinch({ selectedId: "a", selectedHit: true, topHit: "b" })).toEqual({ kind: "transformLayer", id: "a" });
    expect(routePinch({ selectedId: "a", selectedHit: false, topHit: "b" })).toEqual({ kind: "transformLayer", id: "b" });
    expect(routePinch({ selectedId: null, selectedHit: false, topHit: "b" })).toEqual({ kind: "transformLayer", id: "b" });
    expect(routePinch({ selectedId: "a", selectedHit: false, topHit: null })).toEqual({ kind: "zoomView" });
  });

  it("hit testing finds the topmost layer, rotated boxes included", () => {
    const layers = [layer("bottom", t(500, 500, 400, 400)), layer("top", t(500, 500, 100, 300, 90))];
    expect(hitLayer(layers, 500, 500)).toBe("top");
    // Rotated 90°: the 100×300 box is 300 wide, 100 tall.
    expect(hitLayer(layers, 640, 500)).toBe("top");
    expect(hitLayer(layers, 500, 640)).toBe("bottom");
    expect(hitLayer(layers, 900, 900)).toBeNull();
  });
});

describe("selection handles", () => {
  const view = { scale: 0.5, tx: 10, ty: 20 };

  it("corners are the core's layer box on screen; the knob sits above the top edge", () => {
    const tr = t(400, 300, 200, 100, 30);
    const h = selectionHandles(tr, view);
    const m = layerLocalToWorld(tr);
    const tl = worldToScreen(view, ...applyMatrix(m, 0, 0));
    const tm = worldToScreen(view, ...applyMatrix(m, 100, 0));
    expect(h.corners[0][0]).toBeCloseTo(tl[0], 9);
    expect(h.corners[0][1]).toBeCloseTo(tl[1], 9);
    expect(h.top[0]).toBeCloseTo(tm[0], 9);
    expect(h.top[1]).toBeCloseTo(tm[1], 9);
    expect(Math.hypot(h.rotate[0] - h.top[0], h.rotate[1] - h.top[1])).toBeCloseTo(KNOB_OFFSET_PX, 9);
    // Centre, top and knob are in line.
    const cross =
      (h.top[0] - h.centre[0]) * (h.rotate[1] - h.centre[1]) - (h.top[1] - h.centre[1]) * (h.rotate[0] - h.centre[0]);
    expect(cross).toBeCloseTo(0, 6);
  });

  it("hitHandle picks the nearest handle in reach", () => {
    const h = selectionHandles(t(400, 300, 200, 100), view);
    expect(hitHandle(h, h.corners[2][0] + 5, h.corners[2][1] - 5)).toBe("scale");
    expect(hitHandle(h, h.rotate[0], h.rotate[1] - 10)).toBe("rotate");
    expect(hitHandle(h, h.centre[0], h.centre[1])).toBeNull();
  });
});

describe("gesture maths", () => {
  it("corner handle scales uniformly about the centre", () => {
    const t0 = t(400, 300, 200, 100, 15);
    const centre: [number, number] = [100, 100];
    const r = scaleLayer(t0, centre, [150, 100], [100, 250], 1);
    expect(r.width).toBeCloseTo(600, 9);
    expect(r.height).toBeCloseTo(300, 9);
    expect([r.cx, r.cy, r.rotationDeg]).toEqual([400, 300, 15]);
  });

  it("a resize never shrinks the short side below MIN_LAYER_PX on screen", () => {
    const r = scaleLayer(t(0, 0, 200, 100), [0, 0], [100, 0], [1, 0], 0.5);
    expect(r.height * 0.5).toBeCloseTo(MIN_LAYER_PX, 9);
  });

  it("the knob rotates by the angle swept about the centre, snapping to quarter turns", () => {
    const t0 = t(0, 0, 100, 100, 10);
    // From straight up to straight right: +90° clockwise (y down).
    expect(rotateLayer(t0, [0, 0], [0, -50], [50, 0]).rotationDeg).toBeCloseTo(100, 9);
    // 10 + 78 = 88 → snaps to 90.
    const a = (78 * Math.PI) / 180;
    expect(rotateLayer(t0, [0, 0], [0, -50], [50 * Math.sin(a), -50 * Math.cos(a)]).rotationDeg).toBe(90);
    // Wraps into [-180, 180).
    expect(rotateLayer(t(0, 0, 10, 10, 170), [0, 0], [0, -1], [1, 0]).rotationDeg).toBeCloseTo(-100, 9);
    expect(normaliseDeg(540)).toBe(-180);
  });

  it("a pinch scales and twists about its centre and follows it", () => {
    const t0 = t(300, 200, 100, 50, 0);
    // Pinch centred on (200, 200), the layer centre 100 px to its right.
    const r = pinchLayer(t0, [200, 200], [210, 220], 2, 30, 1);
    expect(r.width).toBeCloseTo(200, 9);
    expect(r.height).toBeCloseTo(100, 9);
    expect(r.rotationDeg).toBeCloseTo(30, 9);
    // (100, 0) scaled ×2 and turned 30° clockwise, from the moved centre.
    expect(r.cx).toBeCloseTo(210 + 200 * Math.cos(Math.PI / 6), 9);
    expect(r.cy).toBeCloseTo(220 + 200 * Math.sin(Math.PI / 6), 9);
    // A twist ending near a quarter turn snaps, and the centre uses the snapped turn.
    const s = pinchLayer(t0, [200, 200], [200, 200], 1, 87, 1);
    expect(s.rotationDeg).toBe(90);
    expect(s.cx).toBeCloseTo(200, 9);
    expect(s.cy).toBeCloseTo(300, 9);
  });

  it("a move snaps through the core and reports the guides", () => {
    // 4:5 × 3, view at 0.5: 8 screen px = 16 world px. Left edge 1080 + 12 → seam.
    const t0 = t(1000, 400, 200, 100);
    const r = moveLayer(t0, 192, 0, "portrait4x5", 3, 0.5);
    expect(r.transform.cx).toBeCloseTo(1180, 9);
    expect(r.guides).toEqual([{ axis: "x", pos: 1080, kind: "seam" }]);
    // The same 12 px gap at view scale 2 (threshold 4 world px) does not snap.
    const far = moveLayer(t0, 192, 0, "portrait4x5", 3, 2);
    expect(far.transform.cx).toBe(1192);
    expect(far.guides).toEqual([]);
  });
});
