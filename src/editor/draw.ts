// The one drawing routine for a layer, used by the editor canvas AND the T3
// parity page, so the parity test measures the code the user actually sees.
//
// Every matrix and path comes from carousel-core via wasm (`../core/geometry`).
// The canvas composes them with `ctx.transform`; nothing here computes
// geometry, and no pixel is made here: text, stickers, fills and filtered or
// blurred photos are bitmaps the core drew.

import { frameGeometry, imageToWorld, layerLocalToWorld, maskPath } from "../core/geometry";
import type { BlendMode, Frame, FrameGeometry, ImageKind, Layer, Matrix, PathCmd, Rgba8 } from "../core/types";

/** A decoded bitmap ready to draw, plus its real pixel size. */
export interface Bitmap {
  source: CanvasImageSource;
  width: number;
  height: number;
}

/** A text, sticker or fill layer rasterised by the core (`render_layer_preview`). */
export interface LayerBitmap extends Bitmap {
  /** Scale it was rendered at (1.0 = export size). */
  scale: number;
  /** Local box it was rendered for; differs from the layer's while a re-render is pending. */
  boxWidth: number;
  boxHeight: number;
}

/** The Slice B name of `LayerBitmap`, from when the core drew only text. */
export type TextBitmap = LayerBitmap;

/** Where drawLayer gets pixels. Return null while not loaded yet. */
export interface DrawSources {
  /** The photo of an image layer, as imported (the proxy). */
  image(layer: Layer): Bitmap | null;
  /**
   * The photo with its `adjust` applied by the core (`render_image_preview`),
   * covering the whole photo like the proxy. Asked only when `isAdjusted`;
   * until it loads, the proxy is drawn.
   */
  adjusted(layer: Layer): Bitmap | null;
  /** A text, sticker or fill layer's local box, drawn by the core. */
  raster(layer: Layer): LayerBitmap | null;
}

/** Whether the core draws this photo differently from its proxy (a filter or a blur). */
export const isAdjusted = (kind: ImageKind) => kind.adjust !== null && (kind.adjust.filter !== null || kind.adjust.blur > 0);

const BLEND_OP: Record<BlendMode, GlobalCompositeOperation> = {
  normal: "source-over",
  multiply: "multiply",
  screen: "screen",
  overlay: "overlay",
};

export const cssColor = (c: Rgba8) => `rgba(${c.r},${c.g},${c.b},${c.a / 255})`;

function tracePath(ctx: CanvasRenderingContext2D, cmds: PathCmd[]) {
  ctx.beginPath();
  for (const c of cmds) {
    switch (c.op) {
      case "moveTo":
        ctx.moveTo(c.x, c.y);
        break;
      case "lineTo":
        ctx.lineTo(c.x, c.y);
        break;
      case "cubicTo":
        ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
        break;
      case "close":
        ctx.closePath();
        break;
    }
  }
}

const isFullCrop = (c: { x: number; y: number; w: number; h: number }) =>
  c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1;

/** Fill the whole world with the project background. `view` maps world → canvas. */
export function drawBackground(
  ctx: CanvasRenderingContext2D,
  background: Rgba8,
  worldW: number,
  worldH: number,
  view: Matrix,
) {
  ctx.save();
  ctx.transform(...view);
  ctx.fillStyle = cssColor(background);
  ctx.fillRect(0, 0, worldW, worldH);
  ctx.restore();
}

/** Last frame paths per frame object, for the mask and box they were made for. */
const frameCache = new WeakMap<Frame, { mask: Layer["mask"]; w: number; h: number; geometry: FrameGeometry }>();

/** `frame_geometry` for `layer`, memoised while its frame, mask and box size are unchanged. */
function frameOf(layer: Layer, frame: Frame): FrameGeometry {
  const t = layer.transform;
  const hit = frameCache.get(frame);
  if (hit && hit.mask === layer.mask && hit.w === t.width && hit.h === t.height) return hit.geometry;
  const geometry = frameGeometry(frame, layer.mask, t.width, t.height);
  frameCache.set(frame, { mask: layer.mask, w: t.width, h: t.height, geometry });
  return geometry;
}

/** Scratch canvas for a layer drawn as one group (see `drawLayer`); grows, never shrinks. */
let groupCanvas: HTMLCanvasElement | null = null;

/**
 * Draw one layer. `view` maps world → canvas (a uniform scale in the editor,
 * `world_to_slide` in the parity page). A hidden layer draws nothing: with
 * `geometry::layers_on_slide` in the core, the only place `hidden` is
 * enforced, so every view (canvas, strip, preview) agrees with the export.
 * (The Layers sheet's row thumbnails alone draw a hidden layer, as a shown
 * copy in a dimmed row: `thumbLayer`.)
 */
export function drawLayer(ctx: CanvasRenderingContext2D, layer: Layer, sources: DrawSources, view: Matrix) {
  if (layer.hidden) return;
  const frame = layer.frame ? frameOf(layer, layer.frame) : null;
  // The core composites a layer's content and frame paper as one raster, with
  // the layer's opacity and blend. Drawn straight onto the canvas, the content
  // would show through translucent paper, so such a layer goes through a
  // scratch canvas first.
  if (frame && frame.paper.length > 0 && (layer.opacity < 1 || layer.blend !== "normal")) {
    const { width, height } = ctx.canvas;
    groupCanvas ??= document.createElement("canvas");
    if (groupCanvas.width < width) groupCanvas.width = width;
    if (groupCanvas.height < height) groupCanvas.height = height;
    const g = groupCanvas.getContext("2d");
    if (!g) throw new Error("no 2D context for a framed layer");
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, width, height);
    g.setTransform(ctx.getTransform());
    paintLayer(g, layer, frame, sources, view);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha *= layer.opacity;
    ctx.globalCompositeOperation = BLEND_OP[layer.blend];
    ctx.drawImage(groupCanvas, 0, 0, width, height, 0, 0, width, height);
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.globalAlpha *= layer.opacity;
  ctx.globalCompositeOperation = BLEND_OP[layer.blend];
  paintLayer(ctx, layer, frame, sources, view);
  ctx.restore();
}

/**
 * A layer's pixels at the context's opacity and blend, in the core's raster
 * order (render.rs `rasterize_layer`):
 *  1. clip = mask, then the frame's clip (even-odd);
 *  2. content (3. a filter is already in the `adjusted` bitmap);
 *  4. the frame's paper, filled even-odd in its colour under the same clip.
 */
function paintLayer(
  ctx: CanvasRenderingContext2D,
  layer: Layer,
  frame: FrameGeometry | null,
  sources: DrawSources,
  view: Matrix,
) {
  const t = layer.transform;
  const local = layerLocalToWorld(t);

  ctx.save();
  ctx.transform(...view);
  ctx.imageSmoothingEnabled = true;
  const world = ctx.getTransform();

  // A clip survives later transform changes, so clip in local space, then
  // reset to world space before applying the content's own matrix.
  const clipLocal = (cmds: PathCmd[], rule?: CanvasFillRule) => {
    ctx.transform(...local);
    tracePath(ctx, cmds);
    if (rule) ctx.clip(rule);
    else ctx.clip();
    ctx.setTransform(world);
  };
  if (layer.mask) clipLocal(maskPath(layer.mask, t.width, t.height));
  if (frame?.clip) clipLocal(frame.clip, "evenodd");

  const kind = layer.kind;
  switch (kind.type) {
    case "image": {
      // A derived image covers the whole photo like the proxy (a blurred one
      // at a smaller size), and `image_to_world` takes any decode size.
      const img = (isAdjusted(kind) ? sources.adjusted(layer) : null) ?? sources.image(layer);
      if (!img) {
        ctx.transform(...local);
        ctx.fillStyle = "rgba(128,128,128,0.35)";
        ctx.fillRect(0, 0, t.width, t.height);
        break;
      }
      // A crop maps pixels outside the crop rect outside the local box; the
      // core only paints the box, so clip to it.
      if (!isFullCrop(kind.crop)) clipLocal(maskPath({ type: "rect" }, t.width, t.height));
      ctx.transform(...imageToWorld(t, kind.crop, img.width, img.height));
      ctx.drawImage(img.source, 0, 0);
      break;
    }
    case "text":
    case "sticker":
    case "fill": {
      const lb = sources.raster(layer);
      if (!lb) break;
      ctx.transform(...local);
      // One bitmap pixel = 1/scale local units. While a re-render for a resized
      // box is pending, stretch the old bitmap to the new box.
      ctx.drawImage(
        lb.source,
        0,
        0,
        ((lb.width / lb.scale) * t.width) / lb.boxWidth,
        ((lb.height / lb.scale) * t.height) / lb.boxHeight,
      );
      break;
    }
    case "shape": {
      ctx.transform(...local);
      tracePath(ctx, maskPath({ type: kind.shape }, t.width, t.height));
      ctx.fillStyle = cssColor(kind.fill);
      ctx.fill();
      break;
    }
  }

  if (layer.frame && frame && frame.paper.length > 0) {
    ctx.setTransform(world);
    ctx.transform(...local);
    tracePath(ctx, frame.paper);
    ctx.fillStyle = cssColor(layer.frame.color);
    ctx.fill("evenodd");
  }
  ctx.restore();
}
