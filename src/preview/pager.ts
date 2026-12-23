// The preview pager's bookkeeping (plan B7), kept free of React and the DOM so
// it can be unit-tested: which slides hold a live canvas, and which page a
// scroll position shows.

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
