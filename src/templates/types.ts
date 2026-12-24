// Templates (Phase 3, Slice E): plain data that `build.ts` turns into an
// ordinary project. Nothing about a template is saved: once built, its layers
// are like any others, so there is no schema change and every tool works.
//
// Units: `x`, `w`, `cx` are in slides (0 = left edge of slide 1, 1.5 = middle
// of slide 2); `y`, `h`, `cy` are fractions of the slide height; anything
// called a size is a fraction of the slide width. A template must work at
// every aspect (3:4, 4:5, 1:1).

import type { Fill, FilterId, FrameStyle, Mask, Project, Rgba8 } from "../core/types";
import type { ImageSource } from "../editor/layerOps";

export type TemplateFamily = "dump" | "travel" | "panorama" | "beforeAfter" | "steps" | "minimal";

export interface PhotoItem {
  type: "photo";
  /** Which photo (0-based). With fewer photos than slots they repeat in order. */
  slot: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Clockwise, degrees. */
  rot?: number;
  /** "rounded": radius 4 % of the shorter side. */
  mask?: "rounded" | "ellipse" | "arch" | Extract<Mask, { type: "blob" }>;
  frame?: { style: FrameStyle; color: Rgba8; size: number };
  filter?: FilterId;
  /** Filter strength, 0..1 (default 1). */
  amount?: number;
}

export interface TextItem {
  type: "text";
  /** Break lines with \n: every line must fit the box, so the core never wraps. */
  text: string;
  x: number;
  /** Top of the box; its height follows from the lines. */
  y: number;
  /** At most 1, and inside one slide: Seam Safe must find nothing. */
  w: number;
  /** Font size, fraction of the slide width. */
  size: number;
  font: string;
  weight?: number;
  color: Rgba8;
  align?: "left" | "center" | "right";
  /** Default 1.2. */
  lineHeight?: number;
  rot?: number;
}

export interface StickerItem {
  type: "sticker";
  sticker: string;
  cx: number;
  cy: number;
  /** Longer side, fraction of the slide width. */
  size: number;
  tint?: Rgba8;
  rot?: number;
}

export interface ShapeItem {
  type: "shape";
  shape: "rect" | "ellipse";
  x: number;
  y: number;
  w: number;
  h: number;
  fill: Rgba8;
  opacity?: number;
  rot?: number;
}

export type TemplateItem = PhotoItem | TextItem | StickerItem | ShapeItem;

export type TemplateBackground =
  | { type: "solid"; color: Rgba8 }
  | { type: "fill"; fill: Fill }
  /** Photo `slot`, blurred across the whole canvas. */
  | { type: "photo"; slot: number; blur: number };

export interface TemplateSpec {
  /** Stable, `[a-z0-9-]`. */
  id: string;
  family: TemplateFamily;
  label: string;
  slides: number;
  background: TemplateBackground;
  /** Bottom first. */
  items: readonly TemplateItem[];
}

/** One arrangement offered by Photo dump, ready to show or to create. */
export interface DumpVariant {
  /** Stable for the same photos, aspect and seed; layer ids start with it. */
  id: string;
  label: string;
  project: Project;
}

export type { ImageSource };
