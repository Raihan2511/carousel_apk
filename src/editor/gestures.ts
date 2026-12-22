// What a touch on the canvas means (plan D4), as pure functions the canvas
// calls and the tests pin down:
//
// - tap: selects the topmost layer under the finger, or clears the selection
//   (a tap on a selection handle keeps it);
// - one-finger drag: on a handle of the selected layer resizes / rotates it,
//   inside the selected layer moves it, anywhere else pans the view (owner
//   decision "tap to select, then drag": a drag never grabs an unselected photo);
// - pinch: starting on a layer (the selected one first, else the topmost)
//   scales and twists it about the pinch centre; on empty canvas zooms the view.
//
// Plus the maths each gesture writes to the layer, with move snapping (D5) and
// rotation snapping from the core via wasm. Points named "screen" are CSS px
// relative to the canvas box; "world" points are project pixels.

import { layerLocalToWorld, snapMove, snapRotation, worldToLocal } from "../core/geometry";
import type { Aspect, Layer, Matrix, SnapGuide, Transform } from "../core/types";
import { type View, worldToScreen } from "./view";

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

/** History step names (store `endGesture`). */
export const GESTURE_LABEL = {
  moveLayer: "Move photo",
  scaleLayer: "Resize photo",
  rotateLayer: "Rotate photo",
  transformLayer: "Transform photo",
} as const;

// ---- routing --------------------------------------------------------------------

export type DragRoute = "moveLayer" | "scaleLayer" | "rotateLayer" | "panView";

/** One-finger drag. `handle`: a handle of the selected layer under the finger; `onSelected`: inside it. */
export function routeDrag(s: { handle: Handle | null; onSelected: boolean }): DragRoute {
  if (s.handle === "scale") return "scaleLayer";
  if (s.handle === "rotate") return "rotateLayer";
  return s.onSelected ? "moveLayer" : "panView";
}

/** The selection after a tap. */
export function routeTap(s: { handle: Handle | null; topHit: string | null; selectedId: string | null }): string | null {
  return s.handle ? s.selectedId : s.topHit;
}

export type PinchRoute = { kind: "transformLayer"; id: string } | { kind: "zoomView" };

/** Two-finger pinch, by what is under its centre. The selected layer wins over one stacked above it. */
export function routePinch(s: { selectedId: string | null; selectedHit: boolean; topHit: string | null }): PinchRoute {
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

/** Id of the topmost layer containing the world point, or null. */
export function hitLayer(layers: readonly Layer[], wx: number, wy: number): string | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    if (containsPoint(layers[i].transform, wx, wy)) return layers[i].id;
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
