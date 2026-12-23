// Layer operations as pure functions `(project, …) => project`, applied
// through `applyEdit` so each is one named undo step. An op that changes
// nothing returns the same object, which `applyEdit` records as no step.
// Layers are replaced, never mutated (history keeps snapshots, plan D2).

import { coverCrop, layerWorldBounds, worldSize } from "../core/geometry";
import {
  type AssetId,
  CROP_FULL,
  type CropRect,
  type FillKind,
  type Frame,
  type ImageAdjust,
  type ImageKind,
  type ImportedAsset,
  type Layer,
  type Mask,
  MAX_SLIDES,
  MIN_SLIDES,
  type Project,
  type Rect,
  type Rgba8,
  type StickerInfo,
} from "../core/types";
import { jsonEqual, newLayerId } from "./store";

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
    kind: { type: "image", asset, srcWidth: srcW, srcHeight: srcH, crop: { ...CROP_FULL }, adjust: null },
    transform: { cx, cy, width: srcW * fit, height: srcH * fit, rotationDeg: rot, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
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

/**
 * `p` with `n` slides, clamped to MIN_SLIDES..MAX_SLIDES (a fraction rounds):
 * slides are added or removed at the end, so every layer keeps its place on
 * the slides that stay. Layers left past the end stay in the project (they
 * come back with the slide; see `layersLeftOff`). Same count, or NaN: `p` itself.
 */
export function setSlideCount(p: Project, n: number): Project {
  if (Number.isNaN(n)) return p;
  const slideCount = Math.max(MIN_SLIDES, Math.min(MAX_SLIDES, Math.round(n)));
  return slideCount === p.slideCount ? p : { ...p, slideCount };
}

/** Does the layer's box overlap the canvas of `p` (all its slides)? */
function onCanvas(p: Project, l: Layer): boolean {
  const [w, h] = worldSize({ ...p, layers: [] });
  const b = layerWorldBounds(l.transform);
  return b.x < w && b.x + b.w > 0 && b.y < h && b.y + b.h > 0;
}

/**
 * Visible layers that `after` (fewer slides) leaves wholly off the canvas
 * although `before` showed some of them, bottom first. They are still in the
 * project; only the canvas no longer reaches them.
 */
export function layersLeftOff(before: Project, after: Project): Layer[] {
  return after.layers.filter((l) => {
    if (l.hidden || onCanvas(after, l)) return false;
    const was = before.layers.find((x) => x.id === l.id);
    return !!was && onCanvas(before, was);
  });
}

/** What the snackbar says when removing a slide left `count` layers off the canvas; null for none. */
export function leftOffMessage(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 layer is past the last slide now. It's kept: add a slide to bring it back."
    : `${count} layers are past the last slide now. They're kept: add a slide to bring them back.`;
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
    case "sticker":
      return "Sticker";
    case "fill": {
      if (l.id.startsWith("bg-")) return "Background";
      const fill = l.kind.fill.type;
      return fill === "paper" ? "Paper" : fill === "grain" ? "Grain" : "Gradient";
    }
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

/**
 * "photo", "text", "shape", "sticker" or "background": the noun in a step's
 * name, e.g. "Delete background". A `bg-` layer is the background whatever
 * its kind (a blurred photo too); any other fill is one as well, as in
 * `gestureLabel`.
 */
export function layerNoun(l: Layer): string {
  if (isBackgroundLayer(l)) return "background";
  switch (l.kind.type) {
    case "image":
      return "photo";
    case "fill":
      return "background";
    default:
      return l.kind.type;
  }
}

/**
 * Layer `id` of `p` replaced by `fn(layer)`. Unknown id, or `fn` returned the
 * layer itself: `p` itself (so `applyEdit` records no step).
 */
export function updateLayer(p: Project, id: string, fn: (l: Layer) => Layer): Project {
  const i = p.layers.findIndex((l) => l.id === id);
  if (i < 0) return p;
  const next = fn(p.layers[i]);
  if (next === p.layers[i]) return p;
  const layers = [...p.layers];
  layers[i] = next;
  return { ...p, layers };
}

// ---- photo style, crop, stickers (Slice D) --------------------------------------

/** Equal as JSON (key order aside): a project read from disk has the same values in another key order. */
const same = jsonEqual;

/** `l` with `mask` (null: none). The same mask already: `l` itself. */
export function setMask(l: Layer, mask: Mask | null): Layer {
  return same(l.mask, mask) ? l : { ...l, mask };
}

/** `l` with `frame` (null: none). The same frame already: `l` itself. */
export function setFrame(l: Layer, frame: Frame | null): Layer {
  return same(l.frame, frame) ? l : { ...l, frame };
}

/** An image layer with `adjust` (null: no filter, no blur). Not an image, or the same already: `l` itself. */
export function setAdjust(l: Layer, adjust: ImageAdjust | null): Layer {
  if (l.kind.type !== "image" || same(l.kind.adjust, adjust)) return l;
  return { ...l, kind: { ...l.kind, adjust } };
}

/** An image layer with `crop`. Not an image, or the same crop already: `l` itself. */
export function setCrop(l: Layer, crop: CropRect): Layer {
  if (l.kind.type !== "image" || same(l.kind.crop, crop)) return l;
  return { ...l, kind: { ...l.kind, crop: { ...crop } } };
}

/** A sticker layer with `tint` (null: its own colours). Not a sticker, or the same already: `l` itself. */
export function setTint(l: Layer, tint: Rgba8 | null): Layer {
  if (l.kind.type !== "sticker" || same(l.kind.tint, tint)) return l;
  return { ...l, kind: { ...l.kind, tint } };
}

/**
 * The crop that fills an image layer's box from the middle of the photo
 * (`coverCrop`, at the box's aspect): crop mode's Reset. Not an image: null.
 */
export function coverCropOf(l: Layer): CropRect | null {
  if (l.kind.type !== "image") return null;
  return coverCrop(l.kind.srcWidth, l.kind.srcHeight, Math.abs(l.transform.width), Math.abs(l.transform.height));
}

/** What `newImageLayer` needs of a photo: an `ImportedAsset` will do, or an image layer's own. */
export interface ImageSource {
  asset: AssetId;
  /** Oriented size of the original. */
  width: number;
  height: number;
}

export interface NewImageOptions {
  mask?: Mask | null;
  frame?: Frame | null;
  adjust?: ImageAdjust | null;
}

/**
 * A new image layer filling world rect `rect` (top-left, unrotated) with the
 * part `crop` of the photo. For an undistorted photo `crop` must have the
 * rect's aspect: `coverCrop(src.width, src.height, rect.w, rect.h)`.
 */
export function newImageLayer(src: ImageSource, rect: Rect, crop: CropRect, opts: NewImageOptions = {}): Layer {
  return {
    id: newLayerId(),
    kind: {
      type: "image",
      asset: src.asset,
      srcWidth: src.width,
      srcHeight: src.height,
      crop: { ...crop },
      adjust: opts.adjust ?? null,
    },
    transform: {
      cx: rect.x + rect.w / 2,
      cy: rect.y + rect.h / 2,
      width: rect.w,
      height: rect.h,
      rotationDeg: 0,
      flipX: false,
      flipY: false,
    },
    opacity: 1,
    blend: "normal",
    mask: opts.mask ?? null,
    locked: false,
    hidden: false,
    frame: opts.frame ?? null,
  };
}

/** A new sticker's longer side, as a fraction of the slide width. */
export const STICKER_SIZE_FRACTION = 0.3;

/**
 * A new sticker layer centred on `center` (world px), at the catalogue
 * aspect, its longer side `STICKER_SIZE_FRACTION` of `slideWidth`.
 */
export function newStickerLayer(
  info: StickerInfo,
  center: readonly [number, number],
  slideWidth: number,
  tint: Rgba8 | null = null,
): Layer {
  const side = STICKER_SIZE_FRACTION * slideWidth;
  const aspect = info.aspect > 0 && Number.isFinite(info.aspect) ? info.aspect : 1;
  const [width, height] = aspect >= 1 ? [side, side / aspect] : [side * aspect, side];
  return {
    id: newLayerId(),
    kind: { type: "sticker", sticker: info.id, tint },
    transform: { cx: center[0], cy: center[1], width, height, rotationDeg: 0, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
  };
}

// ---- the background (P5) -------------------------------------------------------

/** Id prefix of the background layer. The core ignores it; the editor keeps that layer at the bottom, locked. */
export const BACKGROUND_ID_PREFIX = "bg-";

/** What a background layer can be: a fill (gradient, paper, grain) or a (blurred) photo. */
export type BackgroundKind = FillKind | ImageKind;

export function isBackgroundLayer(l: Layer): boolean {
  return l.id.startsWith(BACKGROUND_ID_PREFIX);
}

/** The background layer of `p` (the lowest `bg-` layer), or null: the solid `p.background` shows. */
export function backgroundLayer(p: Project): Layer | null {
  return p.layers.find(isBackgroundLayer) ?? null;
}

/**
 * `p` with `kind` as its background: one `bg-` layer at the bottom of the
 * stack, locked, visible, covering the whole canvas. It replaces any `bg-`
 * layer (keeping the first one's id, so a selection of it stays). A photo's
 * crop is set to `coverCrop` of the canvas, so it is never stretched. Already
 * exactly that: `p` itself.
 */
export function upsertBackgroundLayer(p: Project, kind: BackgroundKind): Project {
  const [w, h] = worldSize({ ...p, layers: [] });
  const old = backgroundLayer(p);
  const k: BackgroundKind =
    kind.type === "image" ? { ...kind, crop: coverCrop(kind.srcWidth, kind.srcHeight, w, h) } : kind;
  const layer: Layer = {
    id: old?.id ?? `${BACKGROUND_ID_PREFIX}${newLayerId()}`,
    kind: k,
    transform: { cx: w / 2, cy: h / 2, width: w, height: h, rotationDeg: 0, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: true,
    hidden: false,
    frame: null,
  };
  const rest = p.layers.filter((l) => !isBackgroundLayer(l));
  if (old && p.layers[0] === old && rest.length === p.layers.length - 1 && same(old, layer)) return p;
  return { ...p, layers: [layer, ...rest] };
}

/** `p` without its background layer(s). None: `p` itself. */
export function removeBackgroundLayer(p: Project): Project {
  const layers = p.layers.filter((l) => !isBackgroundLayer(l));
  return layers.length === p.layers.length ? p : { ...p, layers };
}

/** `p` with the solid background `color` and no background layer. Nothing to change: `p` itself. */
export function solidBackground(p: Project, color: Rgba8): Project {
  const q = removeBackgroundLayer(p);
  return same(q.background, color) ? q : { ...q, background: { ...color } };
}

/**
 * `setSlideCount`, with the background layer (if any) refitted to the new canvas, so a new slide is not
 * left without it. The background keeps its id, visibility, lock and opacity.
 */
export function resizeSlides(p: Project, n: number): Project {
  const resized = setSlideCount(p, n);
  const bg = backgroundLayer(resized);
  if (resized === p || !bg || (bg.kind.type !== "fill" && bg.kind.type !== "image")) return resized;
  const refit = upsertBackgroundLayer(resized, bg.kind);
  return {
    ...refit,
    layers: refit.layers.map((l) =>
      l.id === bg.id ? { ...l, hidden: bg.hidden, locked: bg.locked, opacity: bg.opacity } : l,
    ),
  };
}
