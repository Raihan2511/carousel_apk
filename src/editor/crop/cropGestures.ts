// Crop-in-frame gestures (lane D2): screen deltas to the crop of the photo
// being cropped. Pure. The maths is the core's (`panCrop`, `zoomCrop`, P8);
// these only turn screen px into the layer's local box px (`screenToWorld`,
// then `worldToLocal`, which undoes the layer's rotation and flips). Canvas
// calls them each frame with the draft at the start of the gesture and puts
// the result in the store (`setCropDraft`).

import { panCrop, worldToLocal, zoomCrop } from "../../core/geometry";
import type { CropRect, Layer } from "../../core/types";
import type { Point } from "../gestures";
import { screenToWorld, type View } from "../view";

/** Screen point `p` in `layer`'s local box, or null if its transform is degenerate. */
function localAt(layer: Layer, view: View, p: Point): Point | null {
  return worldToLocal(layer.transform, ...screenToWorld(view, ...p));
}

/**
 * One-finger drag in crop mode: the crop of image layer `layer` once the
 * finger has moved from `start` to `now` (screen px, view `view`), starting
 * from `crop0`. The photo follows the finger (`panCrop`: +dx moves it right
 * in the local box; a rotated or flipped box turns the finger's delta with
 * it). Not an image, or a degenerate box: `crop0`.
 */
export function cropDrag(layer: Layer, crop0: CropRect, view: View, start: Point, now: Point): CropRect {
  const k = layer.kind;
  if (k.type !== "image") return crop0;
  const a = localAt(layer, view, start);
  const b = localAt(layer, view, now);
  if (!a || !b) return crop0;
  const t = layer.transform;
  return panCrop(crop0, t.width, t.height, k.srcWidth, k.srcHeight, b[0] - a[0], b[1] - a[1]);
}

/**
 * Pinch in crop mode: the crop of image layer `layer` after scaling by `k`
 * (> 1 zooms in) about screen point `centre` (view `view`), starting from
 * `crop0` (`zoomCrop` about the local point under `centre`, which stays over
 * the same photo pixel where the clamp allows). Not an image, or a
 * degenerate box: `crop0`.
 */
export function cropPinch(layer: Layer, crop0: CropRect, view: View, centre: Point, k: number): CropRect {
  const kind = layer.kind;
  if (kind.type !== "image") return crop0;
  const f = localAt(layer, view, centre);
  if (!f) return crop0;
  const t = layer.transform;
  return zoomCrop(crop0, t.width, t.height, kind.srcWidth, kind.srcHeight, k, f[0], f[1]);
}
