// Stand-in photos for the template gallery, before the user has picked any:
// quiet, made-up landscapes drawn here. They have asset ids the core does not
// know, so `withPlaceholders` answers for them and never asks it: neither for
// the photo nor for a filtered or blurred one (a blurred-photo background is
// an image layer with an `adjust`). Text, stickers and fills hold no photo and
// come from the real sources.

import type { Aspect, FilterId, ImageAdjust, Layer } from "../core/types";
import { type Bitmap, type DrawSources, isAdjusted } from "../editor/draw";
import { ASPECT_RATIO } from "../projects/aspects";
import { photoSlots } from "../templates/build";
import type { ImageSource, TemplateSpec } from "../templates/types";

const PREFIX = "placeholder-";

/** Sizes to choose from, so a wide panorama is not a sliver of a tall photo. */
const SHAPES = {
  tall: [480, 640],
  square: [560, 560],
  wide: [800, 500],
  pano: [1200, 400],
} as const;
export type PlaceholderShape = keyof typeof SHAPES;

/** Sky (top, bottom), sun, and hills from far to near. Muted on purpose: the layout is what is on show. */
const SCENES = [
  { sky: ["#c9d3d8", "#eadfd3"], sun: "#f7efe2", hills: ["#a9b5b6", "#87979a", "#66777b"] },
  { sky: ["#d9c7b8", "#f0e4d4"], sun: "#fbf4e6", hills: ["#c0a693", "#a08573", "#7d6759"] },
  { sky: ["#b9c4cf", "#dde2e4"], sun: "#f3f1ea", hills: ["#94a3b1", "#73849a", "#56657a"] },
  { sky: ["#cfd2c0", "#ebe7d6"], sun: "#f8f4e4", hills: ["#aab09a", "#89917a", "#68715d"] },
  { sky: ["#d5c5c9", "#efe2dd"], sun: "#faf1e9", hills: ["#b7a0a7", "#96808a", "#74626d"] },
] as const;

export const isPlaceholder = (asset: string): boolean => asset.startsWith(PREFIX);

/** The shape for a slot of `ratio` (width : height). */
export function shapeFor(ratio: number): PlaceholderShape {
  if (ratio >= 2.2) return "pano";
  if (ratio >= 1.25) return "wide";
  return ratio >= 0.85 ? "square" : "tall";
}

/** One stand-in per photo slot of `spec`, shaped like the largest place the slot fills. */
export function placeholderPhotos(spec: TemplateSpec, aspect: Aspect): ImageSource[] {
  const [aw, ah] = ASPECT_RATIO[aspect];
  return Array.from({ length: photoSlots(spec) }, (_, slot) => {
    let area = 0;
    // Only the background uses this slot: it covers every slide.
    let ratio = (spec.slides * aw) / ah;
    for (const i of spec.items) {
      if (i.type !== "photo" || i.slot !== slot || i.w * i.h <= area) continue;
      area = i.w * i.h;
      ratio = (i.w * aw) / (i.h * ah);
    }
    const shape = shapeFor(ratio);
    const [width, height] = SHAPES[shape];
    return { asset: `${PREFIX}${shape}-${slot % SCENES.length}`, width, height };
  });
}

/** `base`, with stand-in photos drawn by `make` instead of loaded. */
export function withPlaceholders(
  base: DrawSources,
  make: (asset: string, adjust: ImageAdjust | null) => Bitmap | null = placeholderBitmap,
): DrawSources {
  return {
    image: (layer: Layer) => {
      const k = layer.kind;
      return k.type === "image" && isPlaceholder(k.asset) ? make(k.asset, null) : base.image(layer);
    },
    adjusted: (layer: Layer) => {
      const k = layer.kind;
      if (k.type !== "image" || !isPlaceholder(k.asset)) return base.adjusted(layer);
      return isAdjusted(k) ? make(k.asset, k.adjust) : null;
    },
    raster: (layer: Layer) => base.raster(layer),
  };
}

// ---- the pictures (DOM) ---------------------------------------------------------

/** Roughly what the core's filters do; the real ones are used once there are photos. */
const FILTER_CSS: Record<FilterId, string> = {
  warm: "sepia(0.25) saturate(1.15)",
  cool: "hue-rotate(12deg) saturate(0.9)",
  film: "sepia(0.2) contrast(0.92)",
  faded: "contrast(0.8) brightness(1.08)",
  mono: "grayscale(1)",
  noir: "grayscale(1) contrast(1.5) brightness(0.85)",
  vivid: "saturate(1.5) contrast(1.08)",
  matte: "contrast(0.85) saturate(0.85)",
  vintage: "sepia(0.45) contrast(0.95)",
  golden: "sepia(0.4) saturate(1.3)",
};

/** Blurred stand-ins are made this small (long edge, px): there is no detail to keep. */
const BLURRED_EDGE = 200;

/** Few and small (shapes × scenes × the adjusts templates use), so they stay for good. */
const bitmaps = new Map<string, Bitmap>();

function canvas2d(width: number, height: number): CanvasRenderingContext2D | null {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  // CPU-drawn like the previews it is drawn into, so nothing is read back from the GPU.
  return c.getContext("2d", { willReadFrequently: true });
}

const bitmapOf = (ctx: CanvasRenderingContext2D): Bitmap => ({
  source: ctx.canvas,
  width: ctx.canvas.width,
  height: ctx.canvas.height,
});

function drawScene(ctx: CanvasRenderingContext2D, index: number) {
  const { width: w, height: h } = ctx.canvas;
  const scene = SCENES[index];
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, scene.sky[0]);
  sky.addColorStop(0.75, scene.sky[1]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = scene.sun;
  ctx.beginPath();
  ctx.arc(w * (0.28 + 0.11 * index), h * 0.32, Math.min(w, h) * 0.09, 0, 2 * Math.PI);
  ctx.fill();
  scene.hills.forEach((color, i) => {
    const base = h * (0.56 + 0.15 * i);
    const wave = h * (0.09 - 0.015 * i);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 4) {
      const a = (x / h) * (2.6 + i) + index * 1.7 + i * 2.1;
      ctx.lineTo(x, base - wave * (Math.sin(a) + 0.4 * Math.sin(2.3 * a)));
    }
    ctx.lineTo(w, h);
    ctx.fill();
  });
}

/** The stand-in `asset`, with `adjust` applied roughly; made once. */
export function placeholderBitmap(asset: string, adjust: ImageAdjust | null): Bitmap | null {
  const key = `${asset}:${JSON.stringify(adjust)}`;
  const hit = bitmaps.get(key);
  if (hit) return hit;
  let ctx: CanvasRenderingContext2D | null;
  if (!adjust) {
    const [shape, index] = asset.slice(PREFIX.length).split("-");
    const [w, h] = SHAPES[shape as PlaceholderShape];
    ctx = canvas2d(w, h);
    if (ctx) drawScene(ctx, Number(index));
  } else {
    const plain = placeholderBitmap(asset, null);
    if (!plain) return null;
    const long = Math.max(plain.width, plain.height);
    const s = adjust.blur > 0 ? BLURRED_EDGE / long : 1;
    ctx = canvas2d(Math.round(plain.width * s), Math.round(plain.height * s));
    if (ctx) {
      const { width, height } = ctx.canvas;
      const blur = adjust.blur > 0 ? `blur(${adjust.blur * long * s}px)` : "";
      // A sharp copy first: a blur fades out towards the edges, and this shows there.
      ctx.drawImage(plain.source, 0, 0, width, height);
      ctx.filter = blur || "none";
      ctx.drawImage(plain.source, 0, 0, width, height);
      if (adjust.filter) {
        ctx.filter = `${blur} ${FILTER_CSS[adjust.filter]}`.trim();
        ctx.globalAlpha = adjust.amount;
        ctx.drawImage(plain.source, 0, 0, width, height);
      }
    }
  }
  if (!ctx) return null;
  const made = bitmapOf(ctx);
  bitmaps.set(key, made);
  return made;
}
