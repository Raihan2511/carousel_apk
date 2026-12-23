// The one drawing routine for a layer, used by the editor canvas AND the T3
// parity page, so the parity test measures the code the user actually sees.
//
// Every matrix comes from carousel-core via wasm (`../core/geometry`). The
// canvas composes them with `ctx.transform`; nothing here computes geometry.

import { imageToWorld, layerLocalToWorld, maskPath } from "../core/geometry";
import type { BlendMode, Layer, Matrix, PathCmd, Rgba8 } from "../core/types";

/** A decoded bitmap ready to draw, plus its real pixel size. */
export interface Bitmap {
  source: CanvasImageSource;
  width: number;
  height: number;
}

/** A text layer rasterised by the core (`render_text_preview`). */
export interface TextBitmap extends Bitmap {
  /** Scale it was rendered at (1.0 = export size). */
  scale: number;
  /** Local box it was rendered for; differs from the layer's while a re-render is pending. */
  boxWidth: number;
  boxHeight: number;
}

/** Where drawLayer gets pixels. Return null while not loaded yet. */
export interface DrawSources {
  image(layer: Layer): Bitmap | null;
  text(layer: Layer): TextBitmap | null;
}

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
  const t = layer.transform;
  const local = layerLocalToWorld(t);

  ctx.save();
  ctx.transform(...view);
  ctx.globalAlpha *= layer.opacity;
  ctx.globalCompositeOperation = BLEND_OP[layer.blend];
  ctx.imageSmoothingEnabled = true;
  const world = ctx.getTransform();

  // A clip survives later transform changes, so clip in local space, then
  // reset to world space before applying the content's own matrix.
  const clipLocal = (cmds: PathCmd[]) => {
    ctx.transform(...local);
    tracePath(ctx, cmds);
    ctx.clip();
    ctx.setTransform(world);
  };
  if (layer.mask) clipLocal(maskPath(layer.mask, t.width, t.height));

  const kind = layer.kind;
  switch (kind.type) {
    case "image": {
      const img = sources.image(layer);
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
    case "text": {
      const tb = sources.text(layer);
      if (!tb) break;
      ctx.transform(...local);
      // One bitmap pixel = 1/scale local units. While a re-render for a resized
      // box is pending, stretch the old bitmap to the new box.
      ctx.drawImage(
        tb.source,
        0,
        0,
        ((tb.width / tb.scale) * t.width) / tb.boxWidth,
        ((tb.height / tb.scale) * t.height) / tb.boxHeight,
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
  ctx.restore();
}
