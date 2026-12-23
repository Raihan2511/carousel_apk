// Layer operations as pure functions `(project, …) => project`, applied
// through `applyEdit` so each is one named undo step. An op that changes
// nothing returns the same object, which `applyEdit` records as no step.
// Layers are replaced, never mutated (history keeps snapshots, plan D2).

import { worldSize } from "../core/geometry";
import { CROP_FULL, type ImportedAsset, type Layer, type Project } from "../core/types";
import { newLayerId } from "./store";

/** How far a copy sits from its original, right and down (world px). */
export const DUPLICATE_OFFSET = 40;

/** Width and height of one slide (world px). */
export function slideSize(project: Project): [number, number] {
  const [w, h] = worldSize({ ...project, layers: [] });
  return [w / project.slideCount, h];
}

/** A new image layer centred on `cx, cy`, as large as fits in `maxW × maxH`. */
export function imageLayer(
  asset: string,
  srcW: number,
  srcH: number,
  cx: number,
  cy: number,
  maxW: number,
  maxH: number,
  rot = 0,
): Layer {
  const fit = Math.min(maxW / srcW, maxH / srcH);
  return {
    id: newLayerId(),
    kind: { type: "image", asset, srcWidth: srcW, srcHeight: srcH, crop: { ...CROP_FULL } },
    transform: { cx, cy, width: srcW * fit, height: srcH * fit, rotationDeg: rot, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
  };
}

export function removeLayer(p: Project, id: string): Project {
  const layers = p.layers.filter((l) => l.id !== id);
  return layers.length === p.layers.length ? p : { ...p, layers };
}

/**
 * A copy of layer `id` named `newId`, offset by `DUPLICATE_OFFSET` and placed
 * just above the original. The caller picks `newId` so it can select the copy.
 * The copy is never locked or hidden, so it can be seen and moved at once.
 */
export function duplicateLayer(p: Project, id: string, newId: string = newLayerId()): Project {
  const i = p.layers.findIndex((l) => l.id === id);
  if (i < 0) return p;
  const src = p.layers[i];
  const copy: Layer = {
    ...src,
    id: newId,
    transform: { ...src.transform, cx: src.transform.cx + DUPLICATE_OFFSET, cy: src.transform.cy + DUPLICATE_OFFSET },
    locked: false,
    hidden: false,
  };
  return { ...p, layers: [...p.layers.slice(0, i + 1), copy, ...p.layers.slice(i + 1)] };
}

/**
 * Layer `id` moved to stack position `toIndex` (0 = bottom; clamped to the
 * stack), the others keeping their order. Unknown id, NaN or no move: `p` itself.
 */
export function moveLayerTo(p: Project, id: string, toIndex: number): Project {
  const from = p.layers.findIndex((l) => l.id === id);
  if (from < 0 || Number.isNaN(toIndex)) return p;
  const to = Math.max(0, Math.min(p.layers.length - 1, Math.round(toIndex)));
  if (to === from) return p;
  const layers = p.layers.filter((l) => l.id !== id);
  layers.splice(to, 0, p.layers[from]);
  return { ...p, layers };
}

export interface LayerFlags {
  locked: boolean;
  hidden: boolean;
}

/** Set `locked` and/or `hidden` on layer `id`. Unknown id or nothing changed: `p` itself. */
export function setLayerFlags(p: Project, id: string, flags: Partial<LayerFlags>): Project {
  const i = p.layers.findIndex((l) => l.id === id);
  if (i < 0) return p;
  const l = p.layers[i];
  const locked = flags.locked ?? l.locked;
  const hidden = flags.hidden ?? l.hidden;
  if (locked === l.locked && hidden === l.hidden) return p;
  const layers = [...p.layers];
  layers[i] = { ...l, locked, hidden };
  return { ...p, layers };
}

/** The slide layer `l`'s centre is on (clamped to the project's slides). */
export function layerSlide(p: Project, l: Layer): number {
  const [sw] = slideSize(p);
  return Math.max(0, Math.min(p.slideCount - 1, Math.floor(l.transform.cx / sw)));
}

/** Longest title `layerTitle` makes from a text layer's words, in characters. */
export const LAYER_TITLE_MAX = 32;

/** What the Layers sheet calls a layer: a text's first line, else its kind. */
export function layerTitle(l: Layer): string {
  switch (l.kind.type) {
    case "image":
      return "Photo";
    case "shape":
      return l.kind.shape === "ellipse" ? "Ellipse" : "Rectangle";
    case "text": {
      const line = l.kind.text.split("\n").find((s) => s.trim() !== "")?.trim() ?? "";
      if (line === "") return "Text";
      const chars = Array.from(line);
      return chars.length > LAYER_TITLE_MAX ? `${chars.slice(0, LAYER_TITLE_MAX - 1).join("").trimEnd()}…` : line;
    }
  }
}

/**
 * One new layer per photo, on top of the stack: photo k goes on slide
 * `startSlide + k` (wrapping round to slide 0), as large as fits inside the
 * slide and centred on it.
 */
export function placePhotos(p: Project, assets: readonly ImportedAsset[], startSlide: number): Project {
  if (assets.length === 0) return p;
  const [sw, sh] = slideSize(p);
  const n = p.slideCount;
  const added = assets.map((a, k) => {
    const slide = (((startSlide + k) % n) + n) % n;
    return imageLayer(a.asset, a.width, a.height, (slide + 0.5) * sw, sh / 2, sw, sh);
  });
  return { ...p, layers: [...p.layers, ...added] };
}
