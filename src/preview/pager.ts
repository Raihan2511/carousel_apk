// The preview pager's bookkeeping (plan B7), kept free of React and the DOM so
// it can be unit-tested: which slides hold a live canvas, which page a scroll
// position shows, and how the Grid tab's first tile draws its crop.

import type { Rect } from "../core/types";

/** Live canvases either side of the current page. */
export const PAINT_RADIUS = 1;

/**
 * Indices of the slides that get a real canvas: the current one and
 * PAINT_RADIUS either side, clamped to the slides that exist, ascending.
 * At most 2·PAINT_RADIUS + 1 of them, so memory stays flat however many
 * slides the project has.
 */
export function paintWindow(current: number, count: number): number[] {
  if (count < 1) return [];
  const c = Math.min(count - 1, Math.max(0, Math.round(current)));
  const out: number[] = [];
  for (let i = Math.max(0, c - PAINT_RADIUS); i <= Math.min(count - 1, c + PAINT_RADIUS); i++) out.push(i);
  return out;
}

/**
 * The page a horizontal pager of `count` pages, each `pageWidth` wide, shows
 * at `scrollLeft`: the nearest one, so it flips half-way through a swipe.
 */
export function pageFromScroll(scrollLeft: number, pageWidth: number, count: number): number {
  if (count < 1 || !(pageWidth > 0)) return 0;
  return Math.min(count - 1, Math.max(0, Math.round(scrollLeft / pageWidth)));
}

/**
 * The page the preview opens on: the slide the editor shows (`viewSlide`,
 * when the editor's view is of this project), clamped to the slides, else
 * the first.
 */
export function startPage(viewSlide: number, viewProjectId: string | null, projectId: string, count: number): number {
  if (count < 1 || viewProjectId !== projectId || !Number.isFinite(viewSlide)) return 0;
  return Math.min(count - 1, Math.max(0, Math.round(viewSlide)));
}

/** Tiles in a row of the mock profile grid, and tiles shown (three rows). */
export const GRID_COLUMNS = 3;
export const GRID_TILES = 9;

/**
 * How a grid tile `tileWidth` device px wide draws `crop` (slide-local world
 * px, `profileGridCrop`): `k` device px per world px, the crop's top-left
 * `(x, y)` at the canvas origin, and the canvas size, `crop`'s aspect at
 * `tileWidth` px. Never past 1 device px per world px, like the pager.
 */
export function gridTile(
  crop: Rect,
  tileWidth: number,
): { k: number; x: number; y: number; width: number; height: number } {
  const k = crop.w > 0 && tileWidth > 0 ? Math.min(1, tileWidth / crop.w) : 0;
  return {
    k,
    x: crop.x,
    y: crop.y,
    width: Math.max(1, Math.round(crop.w * k)),
    height: Math.max(1, Math.round(crop.h * k)),
  };
}
