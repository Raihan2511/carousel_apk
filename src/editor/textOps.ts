// Text layers as pure data (plan B4): the defaults of a new text, baking a
// scale gesture into the text's own sizes, and the text sheet's style edits
// (font and weight, size, colour, effects). No measuring here: the box size
// comes from the core (`fitTextBox`).

import type { FontFamily, Layer, Rgba8, TextAlign, TextKind, Transform } from "../core/types";
import { newLayerId } from "./store";

export const DEFAULT_FONT = "Inter";
/** World px. */
export const DEFAULT_FONT_SIZE = 96;
/** Multiple of the font size. */
export const DEFAULT_LINE_HEIGHT = 1.2;
export const DEFAULT_WEIGHT = 400;
/** New text wraps at this fraction of the slide width (`fitTextBox`'s `minWrapWidth`). */
export const TEXT_WRAP_FRACTION = 0.9;
/** A new outline's width, as a fraction of the font size (the core caps it at 0.15). */
export const OUTLINE_FRACTION = 0.06;
/** A new shadow's offset right and down, as a fraction of the font size. */
export const SHADOW_FRACTION = 0.05;
/** A new shadow's colour: black at 50 %. */
export const SHADOW_COLOR: Rgba8 = { r: 0, g: 0, b: 0, a: 128 };

/**
 * A new, empty text layer centred on `cx, cy`: one line high and
 * `TEXT_WRAP_FRACTION` of the slide wide, until `fitTextBox` sizes it.
 */
export function defaultTextLayer(cx: number, cy: number, slideW: number): Layer {
  return {
    id: newLayerId(),
    kind: {
      type: "text",
      text: "",
      font: DEFAULT_FONT,
      fontSize: DEFAULT_FONT_SIZE,
      lineHeight: DEFAULT_LINE_HEIGHT,
      color: { r: 20, g: 20, b: 20, a: 255 },
      align: "center",
      weight: DEFAULT_WEIGHT,
      outline: null,
      shadow: null,
    },
    transform: {
      cx,
      cy,
      width: slideW * TEXT_WRAP_FRACTION,
      height: Math.ceil(DEFAULT_FONT_SIZE * DEFAULT_LINE_HEIGHT),
      rotationDeg: 0,
      flipX: false,
      flipY: false,
    },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
  };
}

/**
 * Bake a scale gesture into a text layer: font size, outline width and
 * shadow offset × `k`, so the text grows with its box instead of re-wrapping.
 * The box (transform) is left alone: the gesture has already scaled it.
 * Not a text layer, or `k` not a positive number other than 1: `l` itself.
 */
export function scaleTextLayer(l: Layer, k: number): Layer {
  const t = l.kind;
  if (t.type !== "text") return l;
  const kind = scaleTextKind(t, k);
  return kind === t ? l : { ...l, kind };
}

/**
 * Font size, outline width and shadow offset × `k`. `k` not a positive
 * number other than 1: `t` itself.
 */
export function scaleTextKind(t: TextKind, k: number): TextKind {
  if (!Number.isFinite(k) || k <= 0 || k === 1) return t;
  return {
    ...t,
    fontSize: t.fontSize * k,
    outline: t.outline && { ...t.outline, width: t.outline.width * k },
    shadow: t.shadow && { ...t.shadow, dx: t.shadow.dx * k, dy: t.shadow.dy * k },
  };
}

// ---- the text sheet's edits ----------------------------------------------------

/** The weight in `weights` nearest `w` (the lighter one on a tie); `w` if there are none. */
export function nearestWeight(weights: readonly number[], w: number): number {
  let best = w;
  let bestDist = Infinity;
  for (const x of weights) {
    const d = Math.abs(x - w);
    if (d < bestDist || (d === bestDist && x < best)) {
      best = x;
      bestDist = d;
    }
  }
  return best;
}

/** Switch to `family`, snapping the weight to the nearest one it ships. */
export function withFont(t: TextKind, family: FontFamily): TextKind {
  return { ...t, font: family.family, weight: nearestWeight(family.weights, t.weight) };
}

/** A new font size; the outline and shadow keep their size relative to it. */
export function withFontSize(t: TextKind, fontSize: number): TextKind {
  return t.fontSize > 0 ? scaleTextKind(t, fontSize / t.fontSize) : { ...t, fontSize };
}

/** Black on light colours, white on dark ones. */
export function contrastColor(c: Rgba8): Rgba8 {
  const luma = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  return luma > 140 ? { r: 0, g: 0, b: 0, a: 255 } : { r: 255, g: 255, b: 255, a: 255 };
}

/** A new text colour; an outline follows it so it stays visible. */
export function withColor(t: TextKind, color: Rgba8): TextKind {
  return { ...t, color, outline: t.outline && { ...t.outline, color: contrastColor(color) } };
}

export type TextEffect = "none" | "outline" | "shadow" | "both";

export function textEffect(t: TextKind): TextEffect {
  if (t.outline && t.shadow) return "both";
  return t.outline ? "outline" : t.shadow ? "shadow" : "none";
}

/**
 * Turn the outline and shadow on or off. An effect that is already on keeps
 * its values; a new one gets the defaults for the font size: an outline
 * `OUTLINE_FRACTION` wide in the contrasting colour, a `SHADOW_COLOR` shadow
 * `SHADOW_FRACTION` right and down.
 */
export function withEffect(t: TextKind, effect: TextEffect): TextKind {
  const wantOutline = effect === "outline" || effect === "both";
  const wantShadow = effect === "shadow" || effect === "both";
  const d = SHADOW_FRACTION * t.fontSize;
  return {
    ...t,
    outline: wantOutline ? (t.outline ?? { width: OUTLINE_FRACTION * t.fontSize, color: contrastColor(t.color) }) : null,
    shadow: wantShadow ? (t.shadow ?? { dx: d, dy: d, color: SHADOW_COLOR }) : null,
  };
}

/**
 * `t` resized to `fit`, keeping the edge the text is aligned to where it is
 * (left-aligned: the left edge, however the box is turned or mirrored;
 * centred: the middle). The vertical centre stays.
 */
export function fittedTransform(t: Transform, fit: { width: number; height: number }, align: TextAlign): Transform {
  const grown = (fit.width - t.width) / 2;
  const along = (align === "left" ? grown : align === "right" ? -grown : 0) * (t.flipX ? -1 : 1);
  const a = (t.rotationDeg * Math.PI) / 180;
  return {
    ...t,
    cx: t.cx + along * Math.cos(a),
    cy: t.cy + along * Math.sin(a),
    width: fit.width,
    height: fit.height,
  };
}
