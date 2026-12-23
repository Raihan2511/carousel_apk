// The Background sheet's choices and the pure maths behind them: the colour,
// gradient and texture presets, the CSS that previews them on a swatch, the
// blurred-photo kind and its blur levels, and which choice the project shows
// now. The sheet applies a choice with `setSolidBackground` or
// `setBackground` (actions.ts), one "Set background" step each.

import {
  CROP_FULL,
  type Fill,
  type FillKind,
  type ImageKind,
  type Layer,
  type Project,
  type Rgba8,
} from "../../core/types";
import { backgroundLayer, type ImageSource } from "../layerOps";
import { jsonEqual } from "../store";

/** The sheet's tabs, in order. */
export type BackgroundTab = "color" | "gradient" | "photo" | "texture";

export interface ColorPreset {
  label: string;
  color: Rgba8;
}

export interface FillPreset {
  /** Stable: a texture thumbnail is cached under it. */
  id: string;
  label: string;
  /** Under the swatch, where `label` would not fit (a texture's group shows the rest). */
  short?: string;
  fill: Fill;
}

export type BlurLevel = "soft" | "medium" | "strong";

export interface BlurPreset {
  level: BlurLevel;
  label: string;
  /** `ImageAdjust.blur`: σ as a fraction of the photo's long edge. */
  blur: number;
}

const rgb = (r: number, g: number, b: number): Rgba8 => ({ r, g, b, a: 255 });

/** Solid colours (`project.background`): neutrals, pastels, a few bold ones. */
export const COLOR_PRESETS: readonly ColorPreset[] = [
  { label: "White", color: rgb(255, 255, 255) },
  { label: "Off-white", color: rgb(245, 241, 234) },
  { label: "Black", color: rgb(0, 0, 0) },
  { label: "Charcoal", color: rgb(43, 43, 46) },
  { label: "Blush", color: rgb(248, 215, 218) },
  { label: "Peach", color: rgb(255, 229, 204) },
  { label: "Butter", color: rgb(255, 243, 176) },
  { label: "Mint", color: rgb(212, 241, 228) },
  { label: "Sky", color: rgb(214, 233, 255) },
  { label: "Lavender", color: rgb(230, 221, 248) },
  { label: "Tomato", color: rgb(230, 57, 70) },
  { label: "Cobalt", color: rgb(29, 78, 216) },
];

/** Gradients. A linear `angleDeg` is clockwise, 0 = left to right (across the slides). */
export const GRADIENT_PRESETS: readonly FillPreset[] = [
  { id: "sunset", label: "Sunset", fill: { type: "linear", from: rgb(255, 126, 95), to: rgb(254, 180, 123), angleDeg: 0 } },
  { id: "ocean", label: "Ocean", fill: { type: "linear", from: rgb(33, 147, 176), to: rgb(109, 213, 237), angleDeg: 0 } },
  { id: "mint", label: "Mint", fill: { type: "linear", from: rgb(168, 230, 207), to: rgb(220, 237, 193), angleDeg: 90 } },
  { id: "peach", label: "Peach", fill: { type: "linear", from: rgb(255, 218, 185), to: rgb(252, 182, 159), angleDeg: 45 } },
  { id: "dusk", label: "Dusk", fill: { type: "linear", from: rgb(44, 62, 80), to: rgb(253, 116, 108), angleDeg: 90 } },
  { id: "lilac", label: "Lilac", fill: { type: "linear", from: rgb(224, 195, 252), to: rgb(142, 197, 252), angleDeg: 0 } },
  { id: "mono", label: "Mono", fill: { type: "linear", from: rgb(245, 245, 245), to: rgb(189, 189, 189), angleDeg: 90 } },
  { id: "glow", label: "Glow", fill: { type: "radial", inner: rgb(255, 244, 214), outer: rgb(240, 152, 120) } },
];

/** The one seed every texture uses, so a texture looks the same each time it is chosen. */
export const TEXTURE_SEED = 7;

/** Grain strength of the grain presets. */
export const GRAIN_AMOUNT = 0.5;

const paper = (id: string, short: string, base: Rgba8): FillPreset => ({
  id: `paper-${id}`,
  label: `${short} paper`,
  short,
  fill: { type: "paper", base, seed: TEXTURE_SEED },
});
const grain = (id: string, short: string, base: Rgba8): FillPreset => ({
  id: `grain-${id}`,
  label: `${short} grain`,
  short,
  fill: { type: "grain", base, amount: GRAIN_AMOUNT, seed: TEXTURE_SEED },
});

/** Paper, then grain, three base colours each. */
export const TEXTURE_PRESETS: readonly FillPreset[] = [
  paper("cream", "Cream", rgb(245, 238, 220)),
  paper("white", "White", rgb(250, 250, 247)),
  paper("kraft", "Kraft", rgb(201, 168, 124)),
  grain("light", "Light", rgb(240, 240, 236)),
  grain("sand", "Sand", rgb(226, 208, 180)),
  grain("charcoal", "Charcoal", rgb(38, 38, 40)),
];

/** How blurred a photo background is. */
export const BLUR_PRESETS: readonly BlurPreset[] = [
  { level: "soft", label: "Soft", blur: 0.01 },
  { level: "medium", label: "Medium", blur: 0.025 },
  { level: "strong", label: "Strong", blur: 0.05 },
];

/** The level a new photo background gets. */
export const DEFAULT_BLUR_LEVEL: BlurLevel = "medium";

export function blurOf(level: BlurLevel): number {
  return (BLUR_PRESETS.find((b) => b.level === level) ?? BLUR_PRESETS[1]).blur;
}

/** The preset level of `blur`, or null if it is none of them (a hand-made file). */
export function blurLevelOf(blur: number): BlurLevel | null {
  return BLUR_PRESETS.find((b) => b.blur === blur)?.level ?? null;
}

export const fillKind = (fill: Fill): FillKind => ({ type: "fill", fill });

/**
 * Photo `src` as a background, blurred by `blur`, no filter. The crop is the
 * whole photo here; `upsertBackgroundLayer` sets the cover crop of the canvas.
 */
export function photoBackground(src: ImageSource, blur: number): ImageKind {
  return {
    type: "image",
    asset: src.asset,
    srcWidth: src.width,
    srcHeight: src.height,
    crop: { ...CROP_FULL },
    adjust: { filter: null, amount: 1, blur },
  };
}

/** The same photo background at blur `blur`: the photo and any filter are kept. */
export function withBlur(kind: ImageKind, blur: number): ImageKind {
  return { ...kind, adjust: { filter: kind.adjust?.filter ?? null, amount: kind.adjust?.amount ?? 1, blur } };
}

/** What the project shows behind everything now. */
export type CurrentBackground =
  | { type: "solid"; color: Rgba8 }
  | { type: "fill"; fill: Fill }
  | { type: "photo"; kind: ImageKind };

export function currentBackground(p: Project): CurrentBackground {
  const bg = backgroundLayer(p);
  if (bg?.kind.type === "fill") return { type: "fill", fill: bg.kind.fill };
  if (bg?.kind.type === "image") return { type: "photo", kind: bg.kind };
  // No background layer (or a `bg-` layer of another kind, which only a
  // hand-made file has): the solid colour is the choice to show.
  return { type: "solid", color: p.background };
}

/** The tab that shows `bg`: where the sheet opens. */
export function tabOf(bg: CurrentBackground): BackgroundTab {
  if (bg.type === "solid") return "color";
  if (bg.type === "photo") return "photo";
  return bg.fill.type === "linear" || bg.fill.type === "radial" ? "gradient" : "texture";
}

export function isCurrentColor(bg: CurrentBackground, color: Rgba8): boolean {
  return bg.type === "solid" && jsonEqual(bg.color, color);
}

export function isCurrentFill(bg: CurrentBackground, fill: Fill): boolean {
  return bg.type === "fill" && jsonEqual(bg.fill, fill);
}

export function isCurrentPhoto(bg: CurrentBackground, src: ImageSource): boolean {
  return bg.type === "photo" && bg.kind.asset === src.asset;
}

/**
 * The photos the sheet offers from the canvas: one per asset over every image
 * layer, the background's own first, then the stack top first.
 */
export function canvasPhotos(p: Project): ImageSource[] {
  const bg = backgroundLayer(p);
  const order: Layer[] = bg ? [bg, ...[...p.layers].reverse().filter((l) => l !== bg)] : [...p.layers].reverse();
  const seen = new Set<string>();
  const out: ImageSource[] = [];
  for (const l of order) {
    if (l.kind.type !== "image" || seen.has(l.kind.asset)) continue;
    seen.add(l.kind.asset);
    out.push({ asset: l.kind.asset, width: l.kind.srcWidth, height: l.kind.srcHeight });
  }
  return out;
}

// ---- swatch CSS --------------------------------------------------------------

export function rgbaCss(c: Rgba8): string {
  return c.a === 255 ? `rgb(${c.r}, ${c.g}, ${c.b})` : `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a / 255})`;
}

/**
 * The CSS `linear-gradient` angle for a core `angleDeg`. Both turn clockwise,
 * but the core's 0 runs left to right and CSS's 0deg bottom to top, so CSS =
 * 90 + core, in 0..360.
 */
export function cssGradientAngle(angleDeg: number): number {
  return (((90 + angleDeg) % 360) + 360) % 360;
}

/**
 * A CSS background that looks like `fill` on a swatch. Gradients are close
 * (the canvas shows the core's own render); paper and grain show their base
 * colour, under the core-rendered thumbnail once it loads.
 */
export function fillCss(fill: Fill): string {
  switch (fill.type) {
    case "linear":
      return `linear-gradient(${cssGradientAngle(fill.angleDeg)}deg, ${rgbaCss(fill.from)}, ${rgbaCss(fill.to)})`;
    case "radial":
      // `inner` at the centre, `outer` at the corners: CSS's default ellipse reaches them.
      return `radial-gradient(ellipse farthest-corner, ${rgbaCss(fill.inner)}, ${rgbaCss(fill.outer)})`;
    case "paper":
    case "grain":
      return rgbaCss(fill.base);
  }
}

// ---- texture thumbnails --------------------------------------------------------

/** Side of a texture thumbnail's box, world px, rendered at scale 1: about what the canvas shows in a swatch. */
export const TEXTURE_THUMB_WORLD = 128;

/** A fill layer for `renderLayerPreview`: `preset` on a `TEXTURE_THUMB_WORLD` square. */
export function textureThumbLayer(preset: FillPreset): Layer {
  const s = TEXTURE_THUMB_WORLD;
  return {
    id: `bg-thumb-${preset.id}`,
    kind: fillKind(preset.fill),
    transform: { cx: s / 2, cy: s / 2, width: s, height: s, rotationDeg: 0, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
  };
}
