// The photo Style sheet's edits as pure functions `(layer, …) => layer`, built
// on the layerOps setters, so a choice that changes nothing returns the layer
// itself and `editLayer` records no step. Also the filter thumbnails' queue:
// one `render_image_preview` at a time, cached for the session per photo and
// filter (plan risk 4: one render per filter per photo).

import type { FilterId, Frame, FrameStyle, ImageAdjust, Layer, Mask, PathCmd, Rgba8 } from "../../core/types";
import { BLOB_VARIANTS, MAX_FRAME_SIZE } from "../../core/types";
import { setAdjust, setFrame, setMask } from "../layerOps";

// ---- shape (mask) -----------------------------------------------------------

export type ShapeId = "none" | "rounded" | "oval" | "arch" | "blob0" | "blob1" | "blob2";

export const SHAPES: readonly { shape: ShapeId; label: string }[] = [
  { shape: "none", label: "None" },
  { shape: "rounded", label: "Rounded" },
  { shape: "oval", label: "Oval" },
  { shape: "arch", label: "Arch" },
  { shape: "blob0", label: "Blob 1" },
  { shape: "blob1", label: "Blob 2" },
  { shape: "blob2", label: "Blob 3" },
];

/** Rounded corners: the radius as a fraction of the box's shorter side. */
export const ROUNDED_FRACTION = 0.08;

/** The mask shape `shape` on a `w × h` box (null: none). A rounded radius is local px, so it needs the box. */
export function shapeMask(shape: ShapeId, w: number, h: number): Mask | null {
  switch (shape) {
    case "none":
      return null;
    case "rounded":
      return { type: "roundedRect", radius: ROUNDED_FRACTION * Math.min(Math.abs(w), Math.abs(h)) };
    case "oval":
      return { type: "ellipse" };
    case "arch":
      return { type: "arch" };
    case "blob0":
      return { type: "blob", variant: 0 };
    case "blob1":
      return { type: "blob", variant: 1 };
    case "blob2":
      return { type: "blob", variant: 2 };
  }
}

/** Which shape `mask` shows as; null for a mask the sheet does not offer (a custom path). */
export function shapeOf(mask: Mask | null): ShapeId | null {
  if (!mask) return "none";
  switch (mask.type) {
    case "rect":
      return "none";
    case "roundedRect":
      return mask.radius > 0 ? "rounded" : "none";
    case "ellipse":
      return "oval";
    case "arch":
      return "arch";
    case "blob": {
      const v = ((Math.trunc(mask.variant) % BLOB_VARIANTS) + BLOB_VARIANTS) % BLOB_VARIANTS;
      return v === 0 ? "blob0" : v === 1 ? "blob1" : "blob2";
    }
    case "path":
      return null;
  }
}

/** Film, polaroid and torn frames ignore the mask (Slice C, P2): they and a mask exclude each other. */
export const ignoresMask = (style: FrameStyle) => style !== "thin";

/**
 * `l` with shape `shape`. Tapping the shape it already shows changes nothing.
 * A shape (not None) takes off a film, polaroid or torn frame, which would
 * not follow it.
 */
export function withShape(l: Layer, shape: ShapeId): Layer {
  if (shapeOf(l.mask) === shape) return l;
  const mask = shapeMask(shape, l.transform.width, l.transform.height);
  const masked = setMask(l, mask);
  return mask && masked.frame && ignoresMask(masked.frame.style) ? setFrame(masked, null) : masked;
}

/** `mask` on a box scaled by `k` (a radius and a path are local px; the other shapes fit the box). */
export function scaleMask(mask: Mask, k: number): Mask {
  switch (mask.type) {
    case "roundedRect":
      return { type: "roundedRect", radius: mask.radius * k };
    case "path":
      return {
        type: "path",
        commands: mask.commands.map((c) => {
          switch (c.op) {
            case "moveTo":
            case "lineTo":
              return { ...c, x: c.x * k, y: c.y * k };
            case "cubicTo":
              return { ...c, x1: c.x1 * k, y1: c.y1 * k, x2: c.x2 * k, y2: c.y2 * k, x: c.x * k, y: c.y * k };
            case "close":
              return c;
          }
        }),
      };
    default:
      return mask;
  }
}

/** SVG path data for core path commands (the icons draw `maskPath` and `frameGeometry` as they are). */
export function svgPath(cmds: readonly PathCmd[]): string {
  const r = (n: number) => Math.round(n * 100) / 100;
  return cmds
    .map((c) => {
      switch (c.op) {
        case "moveTo":
          return `M${r(c.x)} ${r(c.y)}`;
        case "lineTo":
          return `L${r(c.x)} ${r(c.y)}`;
        case "cubicTo":
          return `C${r(c.x1)} ${r(c.y1)} ${r(c.x2)} ${r(c.y2)} ${r(c.x)} ${r(c.y)}`;
        case "close":
          return "Z";
      }
    })
    .join("");
}

// ---- frame ------------------------------------------------------------------

export const FRAME_STYLES: readonly { style: FrameStyle | null; label: string }[] = [
  { style: null, label: "None" },
  { style: "thin", label: "Thin" },
  { style: "film", label: "Film" },
  { style: "polaroid", label: "Polaroid" },
  { style: "torn", label: "Torn" },
];

/** A new frame's thickness per style, as a fraction of the box's shorter side. */
export const FRAME_DEFAULT_SIZE: Readonly<Record<FrameStyle, number>> = {
  thin: 0.04,
  film: 0.08,
  polaroid: 0.06,
  torn: 0.05,
};

/** The size slider's range (the core allows up to `MAX_FRAME_SIZE`). */
export const FRAME_SIZE_MIN = 0.02;
export const FRAME_SIZE_MAX = 0.15;

/** Cream: a new frame's colour. */
export const FRAME_CREAM: Rgba8 = { r: 0xf7, g: 0xf3, b: 0xea, a: 255 };

export const FRAME_COLORS: readonly { color: Rgba8; label: string }[] = [
  { color: FRAME_CREAM, label: "Cream" },
  { color: { r: 255, g: 255, b: 255, a: 255 }, label: "White" },
  { color: { r: 0, g: 0, b: 0, a: 255 }, label: "Black" },
  { color: { r: 0xc9, g: 0xa2, b: 0x7e, a: 255 }, label: "Kraft" },
  { color: { r: 0xe9, g: 0xc6, b: 0xc1, a: 255 }, label: "Blush" },
  { color: { r: 0xa9, g: 0xb8, b: 0xa2, a: 255 }, label: "Sage" },
  { color: { r: 0x3c, g: 0x46, b: 0x54, a: 255 }, label: "Slate" },
];

export const sameColor = (a: Rgba8, b: Rgba8) => a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;

const clampSize = (size: number) =>
  Math.min(MAX_FRAME_SIZE, Math.max(0, Number.isFinite(size) ? size : FRAME_SIZE_MIN));

/**
 * `l` with frame style `style` (null: no frame), at that style's default
 * size, keeping the colour (cream for a first frame). The style it already
 * has changes nothing. Film, polaroid and torn take the mask off (P2).
 */
export function withFrameStyle(l: Layer, style: FrameStyle | null): Layer {
  if (style === null) return setFrame(l, null);
  if (l.frame?.style === style) return l;
  const frame: Frame = { style, color: { ...(l.frame?.color ?? FRAME_CREAM) }, size: FRAME_DEFAULT_SIZE[style] };
  const framed = setFrame(l, frame);
  return ignoresMask(style) ? setMask(framed, null) : framed;
}

/** `l`'s frame in colour `color`. No frame: `l` itself. */
export function withFrameColor(l: Layer, color: Rgba8): Layer {
  return l.frame ? setFrame(l, { ...l.frame, color: { ...color } }) : l;
}

/** `l`'s frame at thickness `size` (clamped to `0..=MAX_FRAME_SIZE`). No frame: `l` itself. */
export function withFrameSize(l: Layer, size: number): Layer {
  return l.frame ? setFrame(l, { ...l.frame, size: clampSize(size) }) : l;
}

// ---- filter -----------------------------------------------------------------

/** The filter `l` shows (null: none, or not a photo). */
export function filterOf(l: Layer): FilterId | null {
  return l.kind.type === "image" ? (l.kind.adjust?.filter ?? null) : null;
}

/** The blur `l` has (0: sharp, or not a photo). */
const blurOf = (l: Layer) => (l.kind.type === "image" ? (l.kind.adjust?.blur ?? 0) : 0);

/**
 * `l` with filter `filter` at full strength (null: none), keeping its blur.
 * The filter it already has changes nothing. No filter and no blur is no
 * adjust at all. Not a photo: `l` itself.
 */
export function withFilter(l: Layer, filter: FilterId | null): Layer {
  if (l.kind.type !== "image" || filterOf(l) === filter) return l;
  const blur = blurOf(l);
  const adjust: ImageAdjust | null =
    filter !== null ? { filter, amount: 1, blur } : blur > 0 ? { filter: null, amount: 1, blur } : null;
  return setAdjust(l, adjust);
}

/** `l`'s filter at strength `amount` (clamped to 0..=1), keeping its blur. No filter: `l` itself. */
export function withFilterAmount(l: Layer, amount: number): Layer {
  if (l.kind.type !== "image" || !l.kind.adjust || l.kind.adjust.filter === null) return l;
  const a = Math.min(1, Math.max(0, Number.isFinite(amount) ? amount : 1));
  return setAdjust(l, { ...l.kind.adjust, amount: a });
}

/** What a filter thumbnail is rendered from: the photo with `filter` at full strength, sharp. */
export function filterProbe(l: Layer, filter: FilterId): Layer {
  if (l.kind.type !== "image") return l;
  return { ...l, kind: { ...l.kind, adjust: { filter, amount: 1, blur: 0 } } };
}

// ---- filter thumbnails ------------------------------------------------------

/** Long edge of a filter thumbnail (px), asked of the core. */
export const THUMB_EDGE = 128;

export const thumbKey = (asset: string, filter: FilterId) => `${asset}:${filter}`;

/**
 * Filter thumbnails of a photo, made one at a time and kept for the session.
 * `want(layer, filters)` replaces what waits (a render already on its way
 * still lands); `get` answers a URL, null for a thumbnail that failed, or
 * undefined while it is not made yet. `onChange` runs after each render lands.
 */
export class FilterThumbs {
  private done = new Map<string, string | null>();
  private waiting: { key: string; layer: Layer; filter: FilterId }[] = [];
  private busy = false;

  constructor(
    /** Renders `probe` (`filterProbe`) and resolves to a URL an `<img>` can show. */
    private readonly render: (probe: Layer, longEdge: number) => Promise<string>,
    private readonly onChange: () => void = () => {},
    private readonly onError: (e: unknown) => void = () => {},
  ) {}

  get(asset: string, filter: FilterId): string | null | undefined {
    return this.done.get(thumbKey(asset, filter));
  }

  /** Make `layer`'s thumbnails for `filters`, in that order, skipping those made; null: none (the sheet closed). */
  want(layer: Layer | null, filters: readonly FilterId[]): void {
    const kind = layer?.kind;
    this.waiting =
      layer && kind?.type === "image"
        ? filters
            .map((filter) => ({ key: thumbKey(kind.asset, filter), layer, filter }))
            .filter((w) => !this.done.has(w.key))
        : [];
    this.next();
  }

  private next() {
    if (this.busy) return;
    const w = this.waiting.shift();
    if (!w) return;
    if (this.done.has(w.key)) {
      this.next();
      return;
    }
    this.busy = true;
    this.render(filterProbe(w.layer, w.filter), THUMB_EDGE)
      .then(
        (url) => {
          this.done.set(w.key, url);
        },
        (e: unknown) => {
          this.done.set(w.key, null);
          this.onError(e);
        },
      )
      .finally(() => {
        this.busy = false;
        this.onChange();
        this.next();
      });
  }
}
