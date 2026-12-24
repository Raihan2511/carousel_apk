// A template and some photos -> a project (pure). Crops come from the core
// (`coverCrop`), the background goes through the same helper the Background
// sheet uses.

import { listStickers } from "../core/geometry";
import type { Aspect, Layer, Mask, Project, Rgba8 } from "../core/types";
import { SCHEMA_VERSION } from "../core/types";
import { coverCrop } from "../core/geometry";
import { ROUNDED_RADIUS_FRACTION } from "../editor/collage/collageOps";
import { photoBackground } from "../editor/background/backgroundOps";
import {
  BACKGROUND_ID_PREFIX,
  type ImageSource,
  isBackgroundLayer,
  newImageLayer,
  slideSize,
  upsertBackgroundLayer,
} from "../editor/layerOps";
import { newLayerId } from "../editor/store";
import type { PhotoItem, TemplateItem, TemplateSpec } from "./types";

const WHITE: Rgba8 = { r: 255, g: 255, b: 255, a: 255 };
export const DEFAULT_TEMPLATE_LINE_HEIGHT = 1.2;
/**
 * Extra box height (fraction of the font size), so a "y" is not cut off. The
 * core also insets Pacifico by a quarter of the font size on every side
 * (`OVERHANG_PAD` in text.rs); without room for that, it drops the last line.
 */
const bottomRoom = (font: string) => (font === "Pacifico" ? 0.8 : 0.3);

/** An empty project that is not on disk. */
export function draftProject(id: string, aspect: Aspect, slideCount: number, name = "Untitled"): Project {
  return { schemaVersion: SCHEMA_VERSION, id, name, aspect, slideCount, background: WHITE, layers: [] };
}

/** Photo slots a template has. */
export function photoSlots(spec: TemplateSpec): number {
  let max = -1;
  for (const i of spec.items) if (i.type === "photo") max = Math.max(max, i.slot);
  if (spec.background.type === "photo") max = Math.max(max, spec.background.slot);
  return max + 1;
}

function photoMask(mask: PhotoItem["mask"], w: number, h: number): Mask | null {
  if (mask === undefined) return null;
  if (typeof mask === "object") return mask;
  return mask === "rounded"
    ? { type: "roundedRect", radius: ROUNDED_RADIUS_FRACTION * Math.min(w, h) }
    : { type: mask };
}

/** One item as a layer of a `sw × sh` slide project. */
export function itemLayer(item: TemplateItem, photos: readonly ImageSource[], sw: number, sh: number): Layer {
  const base = {
    id: newLayerId(),
    opacity: 1,
    blend: "normal" as const,
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
  };
  const at = (cx: number, cy: number, width: number, height: number) => ({
    cx,
    cy,
    width,
    height,
    rotationDeg: item.rot ?? 0,
    flipX: false,
    flipY: false,
  });
  switch (item.type) {
    case "photo": {
      const src = photos[item.slot % photos.length];
      const rect = { x: item.x * sw, y: item.y * sh, w: item.w * sw, h: item.h * sh };
      const layer = newImageLayer(src, rect, coverCrop(src.width, src.height, rect.w, rect.h), {
        mask: photoMask(item.mask, rect.w, rect.h),
        frame: item.frame ?? null,
        adjust: item.filter ? { filter: item.filter, amount: item.amount ?? 1, blur: 0 } : null,
      });
      return { ...layer, transform: { ...layer.transform, rotationDeg: item.rot ?? 0 } };
    }
    case "text": {
      const fontSize = item.size * sw;
      const lineHeight = item.lineHeight ?? DEFAULT_TEMPLATE_LINE_HEIGHT;
      const height = Math.ceil(item.text.split("\n").length * fontSize * lineHeight + bottomRoom(item.font) * fontSize);
      const width = item.w * sw;
      return {
        ...base,
        kind: {
          type: "text",
          text: item.text,
          font: item.font,
          fontSize,
          lineHeight,
          color: item.color,
          align: item.align ?? "center",
          weight: item.weight ?? 400,
          outline: null,
          shadow: null,
        },
        transform: at(item.x * sw + width / 2, item.y * sh + height / 2, width, height),
      };
    }
    case "sticker": {
      const info = listStickers().find((s) => s.id === item.sticker);
      if (!info) throw new Error(`unknown sticker ${item.sticker}`);
      const side = item.size * sw;
      const [w, h] = info.aspect >= 1 ? [side, side / info.aspect] : [side * info.aspect, side];
      return {
        ...base,
        kind: { type: "sticker", sticker: item.sticker, tint: item.tint ?? null },
        transform: at(item.cx * sw, item.cy * sh, w, h),
      };
    }
    case "shape": {
      const [w, h] = [item.w * sw, item.h * sh];
      return {
        ...base,
        kind: { type: "shape", shape: item.shape, fill: item.fill },
        opacity: item.opacity ?? 1,
        transform: at(item.x * sw + w / 2, item.y * sh + h / 2, w, h),
      };
    }
  }
}

/** `p` with ids `<prefix>0`, `<prefix>1`… (the background keeps its `bg-`), so previews are cached by a stable id. */
export function withStableIds(p: Project, prefix: string): Project {
  return {
    ...p,
    layers: p.layers.map((l, i) => ({
      ...l,
      id: `${isBackgroundLayer(l) ? BACKGROUND_ID_PREFIX : ""}${prefix}${i}`,
    })),
  };
}

/**
 * `into` (just made by the core) with the content of `from`, under fresh
 * layer ids: the preview cache is keyed by layer id, so ids must not be
 * shared between projects.
 */
export function adoptContent(into: Project, from: Project): Project {
  return {
    ...into,
    name: from.name,
    background: from.background,
    layers: from.layers.map((l) => ({
      ...l,
      id: `${isBackgroundLayer(l) ? BACKGROUND_ID_PREFIX : ""}${newLayerId()}`,
    })),
  };
}

/** `spec` at `aspect` with `photos` (at least one if it has slots), layer ids starting `tpl-<id>-<aspect>-`. */
export function buildTemplate(spec: TemplateSpec, aspect: Aspect, photos: readonly ImageSource[]): Project {
  if (photos.length === 0 && photoSlots(spec) > 0) throw new Error(`template ${spec.id} needs photos`);
  let p = draftProject(`tpl-${spec.id}`, aspect, spec.slides, spec.label);
  const [sw, sh] = slideSize(p);
  p = { ...p, layers: spec.items.map((i) => itemLayer(i, photos, sw, sh)) };
  const bg = spec.background;
  if (bg.type === "solid") p = { ...p, background: bg.color };
  else if (bg.type === "fill") p = upsertBackgroundLayer(p, { type: "fill", fill: bg.fill });
  else p = upsertBackgroundLayer(p, photoBackground(photos[bg.slot % photos.length], bg.blur));
  return withStableIds(p, `tpl-${spec.id}-${aspect}-`);
}
