// What the Templates and Photo dump screens decide and say, kept free of React
// and the DOM so it can be unit-tested.

import { isBackgroundLayer, slideSize } from "../editor/layerOps";
import type { Project } from "../core/types";
import { photoSlots } from "../templates/build";
import { DUMP_MIN_PHOTOS } from "../templates/dumpLayouts";
import type { ImageSource, TemplateFamily, TemplateSpec } from "../templates/types";

/** Largest devicePixelRatio a preview canvas is drawn for: beyond it only memory grows. */
export const MAX_PREVIEW_DPR = 2;

/** "1 photo", "8 photos". */
export const counted = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

// ---- Templates ------------------------------------------------------------------

/** The gallery's filter: one family, or everything. */
export type FamilyFilter = TemplateFamily | "all";

export const templatesIn = (all: readonly TemplateSpec[], filter: FamilyFilter): readonly TemplateSpec[] =>
  filter === "all" ? all : all.filter((t) => t.family === filter);

/** "5 slides · 8 photos". */
export const templateMeta = (spec: TemplateSpec): string =>
  `${counted(spec.slides, "slide")} · ${counted(photoSlots(spec), "photo")}`;

export const chooseLabel = (slots: number): string => (slots === 1 ? "Choose a photo" : `Choose photos (up to ${slots})`);

/** Said before picking; null when there is nothing to repeat. */
export const repeatHint = (slots: number): string | null =>
  slots === 1 ? null : `Fewer than ${slots} is fine: your photos repeat to fill the slides.`;

// ---- Photo dump -----------------------------------------------------------------

/** "9 photos · 5 slides". The background may show one of the photos again; it is not counted. */
export function dumpMeta(p: Project): string {
  const photos = p.layers.filter((l) => l.kind.type === "image" && !isBackgroundLayer(l)).length;
  return `${counted(photos, "photo")} · ${counted(p.slideCount, "slide")}`;
}

/**
 * What a visit to the picker leaves: too few photos (or none: cancelled, or
 * failed, which has its own error line) keep the ones there were.
 */
export function afterPick(
  current: readonly ImageSource[],
  picked: readonly ImageSource[],
): { photos: readonly ImageSource[]; changed: boolean; message: string | null } {
  if (picked.length === 0) return { photos: current, changed: false, message: null };
  if (picked.length < DUMP_MIN_PHOTOS) {
    return {
      photos: current,
      changed: false,
      message: `A photo dump needs at least ${DUMP_MIN_PHOTOS} photos, and only ${picked.length} ${picked.length === 1 ? "was" : "were"} added. Please choose again.`,
    };
  }
  return { photos: picked, changed: true, message: null };
}

// ---- layout ---------------------------------------------------------------------

export interface Rows {
  /** Slides in a full row. */
  perRow: number;
  /** One slide's width, CSS px; 0 until the box has a size. */
  slideWidth: number;
  /** First slide and slide count of each row. */
  rows: { first: number; count: number }[];
}

/** All `count` slides (width : height = `ratio`) in rows `gap` apart, as large as the box allows. */
export function rowsIn(box: { width: number; height: number }, count: number, ratio: number, gap: number): Rows {
  let perRow = Math.max(1, count);
  let slideWidth = 0;
  for (let n = 1; n <= count; n++) {
    const rows = Math.ceil(count / n);
    const w = Math.min(box.width / n, ((box.height - gap * (rows - 1)) / rows) * ratio);
    if (w > slideWidth) {
      slideWidth = w;
      perRow = n;
    }
  }
  const rows = [];
  for (let first = 0; first < count; first += perRow) rows.push({ first, count: Math.min(perRow, count - first) });
  return { perRow, slideWidth, rows };
}

/** Width : height of one slide. */
export function slideRatio(p: Project): number {
  const [w, h] = slideSize(p);
  return w / h;
}

/** Device px per world px for slides `cssWidth` wide: `dpr` capped, and never past the export's 1:1. */
export const previewScale = (cssWidth: number, slideWorldWidth: number, dpr: number): number =>
  Math.min(1, (cssWidth * Math.min(MAX_PREVIEW_DPR, dpr || 1)) / slideWorldWidth);
