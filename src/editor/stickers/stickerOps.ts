// The Stickers sheet's pure parts (lane D5): the catalogue by category, the
// tint swatches and their cache key, the layer a thumbnail is rendered from,
// swapping a placed sticker for another, and the thumbnail queue.
//
// Thumbnails are rendered by the core (`render_layer_preview`), one at a time
// so 18 of them never queue 18 renders at once in the shell, and kept for the
// session by sticker id and tint. The sheet shows them tinted with the chosen
// colour: a tint change asks for the visible ones again, newest wish first.

import type { Layer, Rgba8, StickerInfo } from "../../core/types";
import { newStickerLayer } from "../layerOps";

/** The category chip that shows every sticker. */
export const ALL_CATEGORIES = "all";

/** Chip labels for the catalogue's categories; one not listed shows capitalised. */
const CATEGORY_LABELS: Record<string, string> = {
  all: "All",
  arrows: "Arrows",
  hearts: "Hearts",
  stars: "Stars",
  tape: "Tape",
  doodles: "Doodles",
};

/** The label of category chip `category`. */
export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category.charAt(0).toUpperCase() + category.slice(1);
}

/** The chips: "all", then each category of `list` once, in catalogue order. */
export function stickerCategories(list: readonly StickerInfo[]): string[] {
  return [ALL_CATEGORIES, ...new Set(list.map((s) => s.category))];
}

/** The stickers of `category` in catalogue order; `ALL_CATEGORIES`: all of them. */
export function stickersIn(list: readonly StickerInfo[], category: string): StickerInfo[] {
  return category === ALL_CATEGORIES ? [...list] : list.filter((s) => s.category === category);
}

/** The tint swatches after "Original" (null). */
export const TINTS: readonly Rgba8[] = [
  { r: 255, g: 255, b: 255, a: 255 },
  { r: 20, g: 20, b: 20, a: 255 },
  { r: 255, g: 59, b: 48, a: 255 },
  { r: 255, g: 149, b: 0, a: 255 },
  { r: 255, g: 214, b: 10, a: 255 },
  { r: 52, g: 199, b: 89, a: 255 },
  { r: 10, g: 132, b: 255, a: 255 },
  { r: 255, g: 45, b: 85, a: 255 },
];

/** A tint as a key: "original" for null, else "r,g,b,a". */
export function tintKey(tint: Rgba8 | null): string {
  return tint ? `${tint.r},${tint.g},${tint.b},${tint.a}` : "original";
}

/** Whether `a` and `b` are the same tint (both null: the original colours). */
export function sameTint(a: Rgba8 | null, b: Rgba8 | null): boolean {
  return tintKey(a) === tintKey(b);
}

/** The tint `info` is drawn with when `tint` is chosen: one that cannot be tinted keeps its colours. */
export function effectiveTint(info: StickerInfo, tint: Rgba8 | null): Rgba8 | null {
  return info.tintable ? tint : null;
}

/** The session cache key of `info`'s thumbnail with `tint` chosen. */
export function thumbKey(info: StickerInfo, tint: Rgba8 | null): string {
  return `${info.id}|${tintKey(effectiveTint(info, tint))}`;
}

/** Width / height of `info`'s art; a bad aspect counts as 1, as in `newStickerLayer`. */
export function stickerAspect(info: StickerInfo): number {
  return info.aspect > 0 && Number.isFinite(info.aspect) ? info.aspect : 1;
}

/** A thumbnail's longer side, world px (the core renders it at `THUMB_SCALE`). */
export const THUMB_SIDE = 96;

/**
 * Device px per thumbnail px: a cell is about 64 CSS px of art on a 360 px
 * phone, which is 128–192 device px, so scale 1 would show soft edges.
 */
export const THUMB_SCALE = 2;

/** The layer `info`'s thumbnail is rendered from: `THUMB_SIDE` on its longer side, at its aspect. */
export function thumbLayer(info: StickerInfo, tint: Rgba8 | null): Layer {
  const aspect = stickerAspect(info);
  const [width, height] = aspect >= 1 ? [THUMB_SIDE, THUMB_SIDE / aspect] : [THUMB_SIDE * aspect, THUMB_SIDE];
  const l = newStickerLayer(info, [width / 2, height / 2], 1, effectiveTint(info, tint));
  // The core's preview file is named by kind and box, never by id: a fixed id keeps this pure.
  return { ...l, id: "sticker-thumb", transform: { ...l.transform, width, height } };
}

/**
 * Sticker layer `l` showing `info` instead, with the same centre, rotation,
 * flips and tint. If the aspect differs it keeps its height and takes the
 * width `info`'s aspect needs. Not a sticker, or `info` already: `l` itself.
 */
export function swapSticker(l: Layer, info: StickerInfo): Layer {
  if (l.kind.type !== "sticker" || l.kind.sticker === info.id) return l;
  const t = l.transform;
  const aspect = stickerAspect(info);
  const width = Math.abs(t.width / t.height - aspect) < 1e-9 ? t.width : Math.abs(t.height) * aspect;
  return { ...l, kind: { ...l.kind, sticker: info.id }, transform: { ...t, width } };
}

/** Renders a thumbnail layer and resolves to the file's path. */
export type RenderThumb = (layer: Layer) => Promise<string>;

export interface ThumbJob {
  /** `thumbKey`. */
  key: string;
  layer: Layer;
}

/**
 * Thumbnail renders, one at a time, each kept for the session by key. `want`
 * says what is on screen now; whatever was waiting and is no longer wanted is
 * dropped, so a tint change does not first finish the old colour's queue. A
 * failed key is not asked again (the cell keeps its placeholder).
 */
export class ThumbQueue {
  private readonly paths = new Map<string, string>();
  private readonly failed = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private waiting: ThumbJob[] = [];
  private running: string | null = null;
  private seq = 0;

  constructor(
    private readonly render: RenderThumb,
    private readonly onError: (e: unknown) => void = () => {},
  ) {}

  /** Bumped whenever a render lands or fails (for `useSyncExternalStore`). */
  get version(): number {
    return this.seq;
  }

  /** The rendered file for `key`, once it has landed. */
  path(key: string): string | undefined {
    return this.paths.get(key);
  }

  hasFailed(key: string): boolean {
    return this.failed.has(key);
  }

  /** Render `jobs` next, in order, instead of whatever was waiting. Cached, failed and running keys are skipped. */
  want(jobs: readonly ThumbJob[]): void {
    const seen = new Set<string>();
    this.waiting = jobs.filter((j) => {
      if (seen.has(j.key) || this.paths.has(j.key) || this.failed.has(j.key) || j.key === this.running) return false;
      seen.add(j.key);
      return true;
    });
    this.next();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private next() {
    if (this.running !== null) return;
    const job = this.waiting.shift();
    if (!job) return;
    this.running = job.key;
    Promise.resolve()
      .then(() => this.render(job.layer))
      .then(
        (path) => {
          this.paths.set(job.key, path);
        },
        (e: unknown) => {
          this.failed.add(job.key);
          this.onError(e);
        },
      )
      .finally(() => {
        this.running = null;
        this.seq++;
        for (const fn of this.listeners) fn();
        this.next();
      });
  }
}
