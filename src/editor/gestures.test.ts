// Touch routing and handle maths (plan D4): tap selects the topmost layer or
// clears, a drag moves only the selected layer (else it pans), a pinch on a
// layer transforms it (else it zooms the view), the corner handle scales
// about the centre, the knob rotates, and moves snap through the core (D5).
// Slice B: hidden and locked layers are never hit (B2), a double tap edits
// text, Seam Safe badges win taps (B6), and a text resize bakes into its
// font size (B4). Slice D: a double tap in the selected photo crops it, and
// crop mode takes every touch. Needs `pnpm wasm` first.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { initGeometrySync, layerLocalToWorld } from "../core/geometry";
import type { Layer, LayerCuts, Project, Transform } from "../core/types";
import {
  applyMatrix,
  BADGE_OFFSET_PX,
  BADGE_R_PX,
  bakeTextScale,
  containsPoint,
  DOUBLE_TAP_MS,
  gestureLabel,
  hitBadge,
  hitHandle,
  hitLayer,
  isDoubleTap,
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
  seamBadges,
  selectionHandles,
  withTextScaleBaked,
} from "./gestures";
import { defaultTextLayer } from "./textOps";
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
  locked: false,
  hidden: false,
  frame: null,
});

const text = (id: string, transform: Transform): Layer => ({ ...defaultTextLayer(0, 0, 1080), id, transform });

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url));
  initGeometrySync(readFileSync(wasmPath));
});

describe("routing", () => {
  it("a drag moves only the selected layer; anything else pans", () => {
    const drag = { cropping: false, handle: null, onSelected: false };
    expect(routeDrag({ ...drag, onSelected: true })).toBe("moveLayer");
    // On an unselected photo, or on empty canvas: the view pans (tap first, then drag).
    expect(routeDrag(drag)).toBe("panView");
    expect(routeDrag({ ...drag, handle: "scale" })).toBe("scaleLayer");
    expect(routeDrag({ ...drag, handle: "rotate", onSelected: true })).toBe("rotateLayer");
  });

  it("in crop mode any drag pans the photo in its frame, handles and empty canvas included", () => {
    expect(routeDrag({ cropping: true, handle: null, onSelected: false })).toBe("panCrop");
    expect(routeDrag({ cropping: true, handle: "scale", onSelected: true })).toBe("panCrop");
    expect(routeDrag({ cropping: true, handle: "rotate", onSelected: false })).toBe("panCrop");
  });

  const tapOn = {
    cropping: false,
    badge: null,
    handle: null,
    selectedTextHit: false,
    selectedImageHit: false,
    topHit: null,
    topHitIsText: false,
    selectedId: "a",
    doubleTap: false,
  };

  it("a tap selects the topmost layer, clears on empty canvas, keeps it on a handle", () => {
    expect(routeTap({ ...tapOn, topHit: "b" })).toEqual({ kind: "select", id: "b" });
    expect(routeTap(tapOn)).toEqual({ kind: "select", id: null });
    expect(routeTap({ ...tapOn, handle: "rotate" })).toEqual({ kind: "select", id: "a" });
  });

  it("a tap on a Seam Safe badge fixes that layer, over handles and layers", () => {
    expect(routeTap({ ...tapOn, badge: "t", handle: "scale", topHit: "b" })).toEqual({ kind: "fixSeam", id: "t" });
    expect(routeTap({ ...tapOn, badge: "t", doubleTap: true, topHit: "t", topHitIsText: true })).toEqual({
      kind: "fixSeam",
      id: "t",
    });
  });

  it("a double tap on a text edits it; on anything else it is a tap", () => {
    expect(routeTap({ ...tapOn, doubleTap: true, topHit: "t", topHitIsText: true })).toEqual({
      kind: "editText",
      id: "t",
    });
    expect(routeTap({ ...tapOn, doubleTap: false, topHit: "t", topHitIsText: true })).toEqual({
      kind: "select",
      id: "t",
    });
    expect(routeTap({ ...tapOn, doubleTap: true, topHit: "p", topHitIsText: false })).toEqual({
      kind: "select",
      id: "p",
    });
    // On a handle outside the selected text's box (the rotate knob): the selection stays.
    expect(routeTap({ ...tapOn, doubleTap: true, handle: "rotate", topHit: "a", topHitIsText: true })).toEqual({
      kind: "select",
      id: "a",
    });
  });

  it("a double tap inside the selected text edits it, even where a handle reaches", () => {
    expect(routeTap({ ...tapOn, doubleTap: true, handle: "scale", selectedTextHit: true, topHit: "a" })).toEqual({
      kind: "editText",
      id: "a",
    });
    // Over another layer stacked above it, too; a single tap there keeps the selection.
    expect(routeTap({ ...tapOn, doubleTap: true, selectedTextHit: true, topHit: "b" })).toEqual({
      kind: "editText",
      id: "a",
    });
    expect(routeTap({ ...tapOn, handle: "scale", selectedTextHit: true, topHit: "a" })).toEqual({
      kind: "select",
      id: "a",
    });
    // A badge still wins.
    expect(routeTap({ ...tapOn, badge: "t", doubleTap: true, selectedTextHit: true })).toEqual({
      kind: "fixSeam",
      id: "t",
    });
  });

  it("a tiny selected text, double tapped at its centre, edits (Slice B known issue 7)", () => {
    // 60 × 30 world px at view scale 0.3: an 18 × 9 px box, its centre 10 px from every corner.
    const view = { scale: 0.3, tx: 0, ty: 0 };
    const tiny = text("tiny", t(500, 400, 60, 30));
    const centre = worldToScreen(view, 500, 400);
    const handle = hitHandle(selectionHandles(tiny.transform, view), ...centre);
    expect(handle).toBe("scale");
    const route = (doubleTap: boolean) =>
      routeTap({
        cropping: false,
        badge: null,
        handle,
        selectedTextHit: containsPoint(tiny.transform, 500, 400),
        selectedImageHit: false,
        topHit: hitLayer([tiny], 500, 400)?.id ?? null,
        topHitIsText: true,
        selectedId: "tiny",
        doubleTap,
      });
    expect(route(true)).toEqual({ kind: "editText", id: "tiny" });
    expect(route(false)).toEqual({ kind: "select", id: "tiny" });
  });

  it("a double tap inside the selected photo crops it, even where a handle reaches; one tap keeps it", () => {
    expect(routeTap({ ...tapOn, doubleTap: true, selectedImageHit: true, topHit: "a" })).toEqual({
      kind: "crop",
      id: "a",
    });
    expect(routeTap({ ...tapOn, doubleTap: true, handle: "scale", selectedImageHit: true, topHit: "a" })).toEqual({
      kind: "crop",
      id: "a",
    });
    // Over a layer stacked above it, too.
    expect(routeTap({ ...tapOn, doubleTap: true, selectedImageHit: true, topHit: "b" })).toEqual({
      kind: "crop",
      id: "a",
    });
    expect(routeTap({ ...tapOn, selectedImageHit: true, topHit: "a" })).toEqual({ kind: "select", id: "a" });
    // Outside the selected photo (or a locked one, a background: not hit) it is a tap.
    expect(routeTap({ ...tapOn, doubleTap: true, topHit: "b" })).toEqual({ kind: "select", id: "b" });
    // A double tap on a text still edits it, and a badge still wins.
    expect(routeTap({ ...tapOn, doubleTap: true, topHit: "t", topHitIsText: true })).toEqual({
      kind: "editText",
      id: "t",
    });
    expect(routeTap({ ...tapOn, badge: "t", doubleTap: true, selectedImageHit: true })).toEqual({
      kind: "fixSeam",
      id: "t",
    });
  });

  it("in crop mode a tap changes nothing: no selection change, no badge, no text edit, no crop", () => {
    const crop = { ...tapOn, cropping: true };
    expect(routeTap({ ...crop, topHit: "b" })).toEqual({ kind: "select", id: "a" });
    expect(routeTap(crop)).toEqual({ kind: "select", id: "a" });
    expect(routeTap({ ...crop, badge: "t" })).toEqual({ kind: "select", id: "a" });
    expect(routeTap({ ...crop, doubleTap: true, selectedImageHit: true })).toEqual({ kind: "select", id: "a" });
    expect(routeTap({ ...crop, doubleTap: true, topHit: "t", topHitIsText: true })).toEqual({
      kind: "select",
      id: "a",
    });
  });

  it("a double tap is a second tap soon after and close to the first", () => {
    const first = { time: 1000, at: [100, 100] as [number, number] };
    expect(isDoubleTap(null, first)).toBe(false);
    expect(isDoubleTap(first, { time: 1000 + DOUBLE_TAP_MS, at: [110, 95] })).toBe(true);
    expect(isDoubleTap(first, { time: 1001 + DOUBLE_TAP_MS, at: [100, 100] })).toBe(false);
    expect(isDoubleTap(first, { time: 1100, at: [140, 100] })).toBe(false);
  });

  it("a pinch transforms the layer under it (the selected one first), else zooms the view", () => {
    const pinch = { cropping: false, selectedId: "a", selectedHit: false, topHit: null };
    expect(routePinch({ ...pinch, selectedHit: true, topHit: "b" })).toEqual({ kind: "transformLayer", id: "a" });
    expect(routePinch({ ...pinch, topHit: "b" })).toEqual({ kind: "transformLayer", id: "b" });
    expect(routePinch({ ...pinch, selectedId: null, topHit: "b" })).toEqual({ kind: "transformLayer", id: "b" });
    expect(routePinch(pinch)).toEqual({ kind: "zoomView" });
  });

  it("in crop mode any pinch zooms the photo", () => {
    const pinch = { cropping: true, selectedId: "a", selectedHit: false, topHit: null };
    expect(routePinch(pinch)).toEqual({ kind: "zoomCrop" });
    expect(routePinch({ ...pinch, selectedHit: true, topHit: "b" })).toEqual({ kind: "zoomCrop" });
  });

  it("hit testing finds the topmost layer, rotated boxes included", () => {
    const layers = [layer("bottom", t(500, 500, 400, 400)), layer("top", t(500, 500, 100, 300, 90))];
    expect(hitLayer(layers, 500, 500)?.id).toBe("top");
    // Rotated 90°: the 100×300 box is 300 wide, 100 tall.
    expect(hitLayer(layers, 640, 500)?.id).toBe("top");
    expect(hitLayer(layers, 500, 640)?.id).toBe("bottom");
    expect(hitLayer(layers, 900, 900)).toBeNull();
  });

  it("hidden and locked layers are never hit: taps and pinches pass through", () => {
    const bottom = layer("bottom", t(500, 500, 400, 400));
    const locked = { ...layer("locked", t(500, 500, 200, 200)), locked: true };
    const hidden = { ...layer("hidden", t(500, 500, 100, 100)), hidden: true };
    expect(hitLayer([bottom, locked, hidden], 500, 500)?.id).toBe("bottom");
    // A locked background with nothing above it: a pinch zooms the view.
    const bg = { ...layer("bg", t(500, 500, 2000, 2000)), locked: true };
    const topHit = hitLayer([bg], 500, 500)?.id ?? null;
    expect(topHit).toBeNull();
    expect(routePinch({ cropping: false, selectedId: null, selectedHit: false, topHit })).toEqual({ kind: "zoomView" });
    expect(hitLayer([{ ...bg, locked: false, hidden: true }], 500, 500)).toBeNull();
  });

  it("a text hit says it is text", () => {
    expect(hitLayer([text("t", t(500, 500, 400, 120))], 500, 500)?.kind.type).toBe("text");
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

describe("Seam Safe badges", () => {
  // 4:5 × 3 at view scale 0.25, canvas origin at (20, 30) on a 900×400 box.
  const view = { scale: 0.25, tx: 20, ty: 30 };
  const box = { width: 900, height: 400 };
  const issue = (layerId: string, fixable = true): LayerCuts => ({
    layerId,
    cuts: [{ kind: "seam", axis: "x", pos: 1080 }],
    fix: fixable ? { dx: 104, dy: 0 } : null,
  });

  it("sit just up and right of the box's top-right corner, on screen", () => {
    const layers = [text("t", t(1100, 400, 200, 100))];
    const [b] = seamBadges([issue("t")], layers, view, box);
    // Top-right of 1000..1200 × 350..450 is (1200, 350) → screen (320, 117.5).
    expect(b).toEqual({ layerId: "t", at: [320 + BADGE_OFFSET_PX, 117.5 - BADGE_OFFSET_PX], fixable: true });
    expect(seamBadges([issue("t", false)], layers, view, box)[0].fixable).toBe(false);
  });

  it("stay inside the canvas box, and are left out when the text is off screen or hidden", () => {
    // Poking past the top of the canvas: pulled down into the box.
    const [b] = seamBadges([issue("t")], [text("t", t(1100, -40, 200, 100))], view, box);
    expect(b.at[1]).toBe(BADGE_R_PX);
    // Slide 2 at x = 2700 is off this box (visible world x ≤ 3520), so is 4000.
    expect(seamBadges([issue("far")], [text("far", t(4000, 400, 200, 100))], view, box)).toEqual([]);
    const hidden = { ...text("h", t(1100, 400, 200, 100)), hidden: true };
    expect(seamBadges([issue("h")], [hidden], view, box)).toEqual([]);
    expect(seamBadges([issue("gone")], [], view, box)).toEqual([]);
  });

  it("a tap near a badge hits it, the nearest one first", () => {
    const badges = [
      { layerId: "a", at: [100, 100] as [number, number], fixable: true },
      { layerId: "b", at: [130, 100] as [number, number], fixable: false },
    ];
    expect(hitBadge(badges, 105, 100)).toBe("a");
    expect(hitBadge(badges, 120, 100)).toBe("b");
    expect(hitBadge(badges, 100, 140)).toBeNull();
  });
});

describe("gesture labels", () => {
  it("name the layer kind", () => {
    expect(gestureLabel("moveLayer", "text")).toBe("Move text");
    expect(gestureLabel("scaleLayer", "text")).toBe("Resize text");
    expect(gestureLabel("rotateLayer", "text")).toBe("Rotate text");
    expect(gestureLabel("transformLayer", "image")).toBe("Transform photo");
    expect(gestureLabel("moveLayer", "shape")).toBe("Move shape");
    expect(gestureLabel("scaleLayer", "sticker")).toBe("Resize sticker");
    expect(gestureLabel("moveLayer", "fill")).toBe("Move background");
  });
});

describe("text scale bake", () => {
  const styled = (): Layer => {
    const l = text("t", t(500, 400, 300, 120, 10));
    if (l.kind.type !== "text") throw new Error("not text");
    return {
      ...l,
      kind: {
        ...l.kind,
        fontSize: 80,
        outline: { width: 4, color: { r: 0, g: 0, b: 0, a: 255 } },
        shadow: { dx: 3, dy: -6, color: { r: 0, g: 0, b: 0, a: 255 } },
      },
    };
  };

  it("scales font size and effects with the box; the box stays as the gesture left it", () => {
    const l0 = styled();
    // Corner handle to 1.5×: the gesture scaled only the box.
    const t1 = scaleLayer(l0.transform, [0, 0], [100, 0], [150, 0], 1);
    const baked = bakeTextScale({ ...l0, transform: t1 }, l0.transform);
    expect(baked.transform).toEqual(t1);
    expect(baked.transform.width).toBeCloseTo(450, 9);
    expect(baked.kind).toMatchObject({
      type: "text",
      fontSize: 120,
      outline: { width: 6 },
      shadow: { dx: 4.5, dy: -9 },
    });
    // Box ÷ font size is what the core wraps by: unchanged, so no re-wrap.
    if (baked.kind.type !== "text" || l0.kind.type !== "text") throw new Error("not text");
    expect(baked.transform.width / baked.kind.fontSize).toBeCloseTo(l0.transform.width / l0.kind.fontSize, 12);
    // A pinch: same bake, by the box's final scale.
    const t2 = pinchLayer(l0.transform, [500, 400], [520, 400], 0.5, 30, 1);
    const pinched = bakeTextScale({ ...l0, transform: t2 }, l0.transform);
    expect(pinched.kind).toMatchObject({ fontSize: 40 });
  });

  it("leaves non-text and unscaled layers alone", () => {
    const l0 = styled();
    const turned = { ...l0, transform: rotateLayer(l0.transform, [0, 0], [0, -1], [1, 0]) };
    expect(bakeTextScale(turned, l0.transform)).toBe(turned);
    const shape = layer("s", t(0, 0, 100, 100));
    const grown = { ...shape, transform: t(0, 0, 200, 200) };
    expect(bakeTextScale(grown, shape.transform)).toBe(grown);
    const moved = { ...l0, transform: { ...l0.transform, cx: 900 } };
    expect(bakeTextScale(moved, l0.transform)).toBe(moved);
  });

  it("applies to one layer of the project and keeps the project when nothing changes", () => {
    const l0 = styled();
    const p: Project = {
      schemaVersion: 2,
      id: "p",
      name: "p",
      aspect: "portrait4x5",
      slideCount: 3,
      background: { r: 255, g: 255, b: 255, a: 255 },
      layers: [layer("s", t(0, 0, 100, 100)), { ...l0, transform: { ...l0.transform, width: 600, height: 240 } }],
    };
    const q = withTextScaleBaked(p, "t", l0.transform);
    expect(q.layers[0]).toBe(p.layers[0]);
    expect(q.layers[1].kind).toMatchObject({ fontSize: 160 });
    expect(withTextScaleBaked(p, "s", t(0, 0, 50, 50))).toBe(p);
    expect(withTextScaleBaked(p, "missing", l0.transform)).toBe(p);
    expect(withTextScaleBaked(q, "t", q.layers[1].transform)).toBe(q);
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
