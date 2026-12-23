// What a touch on the canvas means (plan D4), as pure functions the canvas
// calls and the tests pin down:
//
// - tap: on a Seam Safe badge selects its layer and applies the fix (B6);
//   else selects the topmost layer under the finger, or clears the selection
//   (a tap on a selection handle keeps it); a double tap on a text edits it,
//   and inside the selected text it does so before any handle is hit; a
//   double tap inside the selected photo crops it (Slice D), the same way;
// - one-finger drag: on a handle of the selected layer resizes / rotates it,
//   inside the selected layer moves it, anywhere else pans the view (owner
//   decision "tap to select, then drag": a drag never grabs an unselected photo);
// - pinch: starting on a layer (the selected one first, else the topmost)
//   scales and twists it about the pinch centre; on empty canvas zooms the view.
//
// Crop mode (Slice D, lane D2) takes every touch for the photo being cropped:
// a drag anywhere pans the photo in its frame, a pinch anywhere zooms it (and
// follows the fingers), taps do nothing, and the view stays where it is.
//
// Hidden and locked layers are never hit (B2): taps and pinches pass through
// them to what is below, and a locked layer selected from the Layers sheet
// gets no handles, so a drag on it pans.
//
// Plus the maths each gesture writes to the layer, with move snapping (D5) and
// rotation snapping from the core via wasm. Points named "screen" are CSS px
// relative to the canvas box; "world" points are project pixels.

import { layerLocalToWorld, layerWorldBounds, snapMove, snapRotation, worldToLocal } from "../core/geometry";
import type { Aspect, Layer, LayerCuts, LayerKind, Matrix, Project, Rect, SnapGuide, Transform } from "../core/types";
import { scaleTextLayer } from "./textOps";
import { type Box, rectsOverlap, type View, visibleWorld, worldToScreen } from "./view";

export type Point = [number, number];
export type Handle = "scale" | "rotate";

/** Touch radius of a handle (half of the 44 px touch target). */
export const HANDLE_HIT_PX = 22;
/** Distance of the rotate knob above the layer's top edge. */
export const KNOB_OFFSET_PX = 32;
/** Move snapping reaches this many screen px (D5). */
export const SNAP_PX = 8;
/** Rotation snaps to quarter turns within this many degrees (D5). */
export const ROTATION_SNAP_DEG = 4;
/** A resize or pinch does not shrink a layer's short side below this on screen. */
export const MIN_LAYER_PX = 16;
/** A second tap this soon (ms) and this close (screen px) to the first is a double tap. */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 24;
/** Radius of a Seam Safe badge on screen, and its centre's offset up and right of the box corner. */
export const BADGE_R_PX = 11;
export const BADGE_OFFSET_PX = 14;

export type LayerGesture = "moveLayer" | "scaleLayer" | "rotateLayer" | "transformLayer";

const VERB: Record<LayerGesture, string> = {
  moveLayer: "Move",
  scaleLayer: "Resize",
  rotateLayer: "Rotate",
  transformLayer: "Transform",
};
const NOUN: Record<LayerKind["type"], string> = {
  image: "photo",
  text: "text",
  shape: "shape",
  sticker: "sticker",
  fill: "background",
};

/** History step name of a layer gesture (store `endGesture`), e.g. "Move text". */
export function gestureLabel(g: LayerGesture, kind: LayerKind["type"]): string {
  return `${VERB[g]} ${NOUN[kind]}`;
}

// ---- routing --------------------------------------------------------------------

export type DragRoute = "moveLayer" | "scaleLayer" | "rotateLayer" | "panView" | "panCrop";

/**
 * One-finger drag. `cropping`: in crop mode, where any drag pans the photo
 * in its frame; `handle`: a handle of the selected layer under the finger;
 * `onSelected`: inside it.
 */
export function routeDrag(s: { cropping: boolean; handle: Handle | null; onSelected: boolean }): DragRoute {
  if (s.cropping) return "panCrop";
  if (s.handle === "scale") return "scaleLayer";
  if (s.handle === "rotate") return "rotateLayer";
  return s.onSelected ? "moveLayer" : "panView";
}

export type TapRoute =
  /** Select `id` (null clears the selection). */
  | { kind: "select"; id: string | null }
  /** A Seam Safe badge: select its layer and apply its fix, if it has one. */
  | { kind: "fixSeam"; id: string }
  /** A double tap on a text layer: select it and open the text sheet. */
  | { kind: "editText"; id: string }
  /** A double tap inside the selected photo: crop it (crop mode). */
  | { kind: "crop"; id: string };

/**
 * What a tap does. `cropping`: in crop mode, where a tap changes nothing;
 * `badge`: the layer whose badge is under the finger; `handle`: a handle of
 * the selected layer; `selectedTextHit`: the finger is inside the box of the
 * selected layer, a hittable text; `selectedImageHit`: inside the box of the
 * selected layer, a hittable photo that can be cropped (not a background);
 * `topHit`: the topmost hittable layer (see `hitLayer`), `topHitIsText`
 * whether it is a text layer. Badges sit on top, so they win. A double tap
 * inside the selected text edits it, and inside the selected photo crops it,
 * even where a handle reaches over its box: on a tiny layer the corner
 * handles' touch radius covers all of it. Otherwise a handle keeps the
 * selection.
 */
export function routeTap(s: {
  cropping: boolean;
  badge: string | null;
  handle: Handle | null;
  selectedTextHit: boolean;
  selectedImageHit: boolean;
  topHit: string | null;
  topHitIsText: boolean;
  selectedId: string | null;
  doubleTap: boolean;
}): TapRoute {
  if (s.cropping) return { kind: "select", id: s.selectedId };
  if (s.badge) return { kind: "fixSeam", id: s.badge };
  if (s.doubleTap && s.selectedTextHit && s.selectedId) return { kind: "editText", id: s.selectedId };
  if (s.doubleTap && s.selectedImageHit && s.selectedId) return { kind: "crop", id: s.selectedId };
  if (s.handle) return { kind: "select", id: s.selectedId };
  if (s.doubleTap && s.topHit && s.topHitIsText) return { kind: "editText", id: s.topHit };
  return { kind: "select", id: s.topHit };
}

/** A tap: event time (ms) and screen point. */
export interface TapStamp {
  time: number;
  at: Point;
}

/** Is `now` the second tap of a double tap after `prev`? */
export function isDoubleTap(prev: TapStamp | null, now: TapStamp): boolean {
  return !!prev && now.time - prev.time <= DOUBLE_TAP_MS && dist(prev.at, now.at) <= DOUBLE_TAP_PX;
}

export type PinchRoute = { kind: "transformLayer"; id: string } | { kind: "zoomView" } | { kind: "zoomCrop" };

/**
 * Two-finger pinch, by what is under its centre. The selected layer wins over
 * one stacked above it. In crop mode (`cropping`) any pinch zooms the photo.
 */
export function routePinch(s: {
  cropping: boolean;
  selectedId: string | null;
  selectedHit: boolean;
  topHit: string | null;
}): PinchRoute {
  if (s.cropping) return { kind: "zoomCrop" };
  if (s.selectedId && s.selectedHit) return { kind: "transformLayer", id: s.selectedId };
  if (s.topHit) return { kind: "transformLayer", id: s.topHit };
  return { kind: "zoomView" };
}

// ---- hit testing ------------------------------------------------------------------

export const applyMatrix = (m: Matrix, x: number, y: number): Point => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

/** Is the world point inside the layer's (rotated) box? */
export function containsPoint(t: Transform, wx: number, wy: number): boolean {
  const p = worldToLocal(t, wx, wy);
  return !!p && p[0] >= 0 && p[0] <= t.width && p[1] >= 0 && p[1] <= t.height;
}

/** Can a touch on the canvas grab this layer? Not when hidden or locked (B2). */
export const isHittable = (l: Layer): boolean => !l.hidden && !l.locked;

/** Topmost hittable layer containing the world point, or null. */
export function hitLayer(layers: readonly Layer[], wx: number, wy: number): Layer | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    if (isHittable(l) && containsPoint(l.transform, wx, wy)) return l;
  }
  return null;
}

export interface SelectionHandles {
  /** Screen corners of the box, in drawing order. Each is a scale handle. */
  corners: Point[];
  centre: Point;
  /** Middle of the top edge, where the knob's stem starts. */
  top: Point;
  rotate: Point;
}

/** Screen positions of the selection outline and its handles. */
export function selectionHandles(t: Transform, v: View): SelectionHandles {
  const m = layerLocalToWorld(t);
  const corners = (
    [
      [0, 0],
      [t.width, 0],
      [t.width, t.height],
      [0, t.height],
    ] as const
  ).map(([x, y]) => worldToScreen(v, ...applyMatrix(m, x, y)));
  const centre = worldToScreen(v, t.cx, t.cy);
  // "Up" in the layer's rotated frame (rotation is clockwise, y down). Flips
  // mirror the content, not the box, so the knob stays above the top edge.
  const a = (t.rotationDeg * Math.PI) / 180;
  const up: Point = [Math.sin(a), -Math.cos(a)];
  const half = (Math.abs(t.height) / 2) * v.scale;
  const top: Point = [centre[0] + up[0] * half, centre[1] + up[1] * half];
  const rotate: Point = [top[0] + up[0] * KNOB_OFFSET_PX, top[1] + up[1] * KNOB_OFFSET_PX];
  return { corners, centre, top, rotate };
}

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The handle within `radius` of the screen point (nearest wins), or null. */
export function hitHandle(h: SelectionHandles, x: number, y: number, radius = HANDLE_HIT_PX): Handle | null {
  const p: Point = [x, y];
  const dRotate = dist(h.rotate, p);
  const dScale = Math.min(...h.corners.map((c) => dist(c, p)));
  if (dRotate > radius && dScale > radius) return null;
  return dRotate <= dScale ? "rotate" : "scale";
}

// ---- Seam Safe badges (B6) --------------------------------------------------------

export interface SeamBadge {
  layerId: string;
  /** Screen centre. */
  at: Point;
  /** A tap moves the text off the cut; false: it is locked or too big for a slide. */
  fixable: boolean;
}

/**
 * One badge per issue whose layer is on screen: just up and right of the
 * top-right corner of the layer's axis-aligned box (clear of its scale
 * handle), pulled inside the canvas box so text poking past the top of the
 * canvas still shows a tappable badge.
 */
export function seamBadges(
  issues: readonly LayerCuts[],
  layers: readonly Layer[],
  v: View,
  box: Box,
  bounds: (t: Transform) => Rect = layerWorldBounds,
): SeamBadge[] {
  const seen = visibleWorld(v, box);
  const badges: SeamBadge[] = [];
  for (const issue of issues) {
    const l = layers.find((x) => x.id === issue.layerId);
    if (!l || l.hidden) continue;
    const b = bounds(l.transform);
    if (!rectsOverlap(b, seen)) continue;
    const [x, y] = worldToScreen(v, b.x + b.w, b.y);
    const at: Point = [
      clamp(x + BADGE_OFFSET_PX, BADGE_R_PX, box.width - BADGE_R_PX),
      clamp(y - BADGE_OFFSET_PX, BADGE_R_PX, box.height - BADGE_R_PX),
    ];
    badges.push({ layerId: l.id, at, fixable: issue.fix !== null });
  }
  return badges;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), Math.max(lo, hi));

/** Layer id of the badge within `radius` of the screen point (nearest; topmost on a tie), or null. */
export function hitBadge(badges: readonly SeamBadge[], x: number, y: number, radius = HANDLE_HIT_PX): string | null {
  let best: { id: string; d: number } | null = null;
  for (const b of badges) {
    const d = dist(b.at, [x, y]);
    if (d <= radius && (!best || d <= best.d)) best = { id: b.layerId, d };
  }
  return best?.id ?? null;
}

// ---- what each gesture does to the layer -------------------------------------------

/** Degrees in [-180, 180). */
export function normaliseDeg(deg: number): number {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

/** Smallest factor that keeps the layer's short side ≥ MIN_LAYER_PX on screen (never forces growth). */
function minScaleFactor(t: Transform, viewScale: number): number {
  const short = Math.min(Math.abs(t.width), Math.abs(t.height)) * viewScale;
  return short > 0 ? Math.min(1, MIN_LAYER_PX / short) : 1;
}

/** A layer moved by (dx, dy) world px, then snapped by the core; the guides to draw. */
export function moveLayer(
  t0: Transform,
  dx: number,
  dy: number,
  aspect: Aspect,
  slideCount: number,
  viewScale: number,
): { transform: Transform; guides: SnapGuide[] } {
  const moved = { ...t0, cx: t0.cx + dx, cy: t0.cy + dy };
  const snap = snapMove(aspect, slideCount, moved, SNAP_PX / viewScale);
  return { transform: { ...moved, cx: moved.cx + snap.dx, cy: moved.cy + snap.dy }, guides: snap.guides };
}

/**
 * Corner handle: uniform scale about the layer's centre by how much further
 * the finger is from the centre than where it started (screen points).
 */
export function scaleLayer(t0: Transform, centre: Point, start: Point, now: Point, viewScale: number): Transform {
  const d0 = dist(start, centre);
  const k = Math.max(minScaleFactor(t0, viewScale), d0 > 0 ? dist(now, centre) / d0 : 1);
  return { ...t0, width: t0.width * k, height: t0.height * k };
}

/**
 * End of a resize or pinch on a text layer (B4): bake the gesture's scale
 * into the text so it grows instead of re-wrapping. `t0` is the box at the
 * gesture's start; `l` the layer as the gesture left it.
 *
 * During the gesture only the box scales (width and height × k, the old
 * bitmap stretched to fit). Here font size, outline width and shadow offset
 * are scaled by the same k = width / t0.width (`scaleTextLayer`), and the box
 * is kept as it is, already × k. The core wraps text at the box width, so
 * with box and font size both × k it lays out the same lines at k times the
 * size and they fill the box as before (the box was fitted to the text; the
 * fit's terms all scale with font size, up to whole-pixel rounding). The new
 * bitmap replaces the stretched one. Rotation and centre are untouched. Not
 * text, or no scale: `l` itself.
 */
export function bakeTextScale(l: Layer, t0: Transform): Layer {
  if (l.kind.type !== "text" || t0.width === 0) return l;
  return scaleTextLayer(l, l.transform.width / t0.width);
}

/** `p` with layer `id` baked by `bakeTextScale`; `p` itself if that changes nothing (for `liveEdit`). */
export function withTextScaleBaked(p: Project, id: string, t0: Transform): Project {
  const i = p.layers.findIndex((l) => l.id === id);
  if (i < 0) return p;
  const baked = bakeTextScale(p.layers[i], t0);
  if (baked === p.layers[i]) return p;
  const layers = p.layers.slice();
  layers[i] = baked;
  return { ...p, layers };
}

/** Rotate knob: the angle the finger has swept about the centre, snapped to quarter turns. */
export function rotateLayer(t0: Transform, centre: Point, start: Point, now: Point): Transform {
  const a0 = Math.atan2(start[1] - centre[1], start[0] - centre[0]);
  const a = Math.atan2(now[1] - centre[1], now[0] - centre[0]);
  const deg = t0.rotationDeg + ((a - a0) * 180) / Math.PI;
  return { ...t0, rotationDeg: snapRotation(normaliseDeg(deg), ROTATION_SNAP_DEG) };
}

/**
 * Pinch on a layer: scale by `k` and turn by `daDeg` (clockwise) about the
 * pinch centre, which moves from `o0` to `o` (world points), so the layer
 * follows the fingers. The rotation snaps; the centre uses the snapped turn.
 */
export function pinchLayer(t0: Transform, o0: Point, o: Point, k: number, daDeg: number, viewScale: number): Transform {
  const s = Math.max(minScaleFactor(t0, viewScale), k);
  const rotationDeg = snapRotation(normaliseDeg(t0.rotationDeg + daDeg), ROTATION_SNAP_DEG);
  const r = ((rotationDeg - t0.rotationDeg) * Math.PI) / 180;
  const vx = (t0.cx - o0[0]) * s;
  const vy = (t0.cy - o0[1]) * s;
  return {
    ...t0,
    cx: o[0] + vx * Math.cos(r) - vy * Math.sin(r),
    cy: o[1] + vx * Math.sin(r) + vy * Math.cos(r),
    width: t0.width * s,
    height: t0.height * s,
    rotationDeg,
  };
}
