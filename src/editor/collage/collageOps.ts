// The Layout sheet's logic (pure): which templates fit from the slide on
// screen, the corner and spacing options, the layers a picked template
// becomes and the paths of its diagram. Cell rects and mask paths come from
// the core (`layoutCells`, `maskPath`); nothing here does geometry of its own.
//
// Spacing is both the gap between cells and the margin to the span's outer
// edges, so a collage with spacing sits inside an even border, and one with
// none fills its slides edge to edge (photos meet across the seams).

import { coverCrop, layoutCells, maskPath } from "../../core/geometry";
import type { Aspect, Layer, LayoutInfo, Mask, PathCmd, Project, Rect } from "../../core/types";
import { type ImageSource, newImageLayer } from "../layerOps";

export type CollageCorners = "square" | "rounded" | "arch";
export type CollageSpacing = "none" | "small" | "large";

export interface CollageOptions {
  corners: CollageCorners;
  spacing: CollageSpacing;
}

export const DEFAULT_COLLAGE_OPTIONS: CollageOptions = { corners: "square", spacing: "none" };

export const CORNERS: readonly { corners: CollageCorners; label: string }[] = [
  { corners: "square", label: "Square" },
  { corners: "rounded", label: "Rounded" },
  { corners: "arch", label: "Arch" },
];

export const SPACINGS: readonly { spacing: CollageSpacing; label: string }[] = [
  { spacing: "none", label: "None" },
  { spacing: "small", label: "Small" },
  { spacing: "large", label: "Large" },
];

/** Spacing in world px: the gap between cells and the margin around them. */
export const SPACING_PX: Record<CollageSpacing, number> = { none: 0, small: 16, large: 32 };

/** A rounded cell's corner radius, as a fraction of its shorter side. */
export const ROUNDED_RADIUS_FRACTION = 0.04;

/** The slide a template starts on: the one on screen, kept inside the project. */
export function collageStartSlide(slideCount: number, currentSlide: number): number {
  return Math.min(slideCount - 1, Math.max(0, Math.round(currentSlide)));
}

/** Whether `layout` fits from the slide on screen to the last slide. */
export function layoutFits(layout: LayoutInfo, slideCount: number, currentSlide: number): boolean {
  return collageStartSlide(slideCount, currentSlide) + layout.slides <= slideCount;
}

/** "1 slide", "2 slides". */
export const slideSpanLabel = (slides: number) => (slides === 1 ? "1 slide" : `${slides} slides`);

/** Why a template is disabled. */
export const needsSlidesHint = (slides: number) => `Needs ${slides} slides from here`;

/** The mask of a `w × h` cell for `corners`; null (none) for square. */
export function cellMask(corners: CollageCorners, w: number, h: number): Mask | null {
  switch (corners) {
    case "square":
      return null;
    case "rounded":
      return { type: "roundedRect", radius: ROUNDED_RADIUS_FRACTION * Math.min(w, h) };
    case "arch":
      return { type: "arch" };
  }
}

/**
 * One image layer per cell, photo `i` in cell `i`, for the first
 * `min(cells, photos)` cells; each crop covers its cell at the cell's aspect.
 */
export function collageLayers(
  cells: readonly Rect[],
  photos: readonly ImageSource[],
  corners: CollageCorners,
): Layer[] {
  const n = Math.min(cells.length, photos.length);
  return cells.slice(0, n).map((cell, i) => {
    const src = photos[i];
    return newImageLayer(src, cell, coverCrop(src.width, src.height, cell.w, cell.h), {
      mask: cellMask(corners, cell.w, cell.h),
    });
  });
}

/**
 * The layers of template `layout` filled with `photos` (in pick order), from
 * the slide on screen. `[]` if the template does not fit from there (the
 * project may have changed while the picker was up).
 */
export function buildCollage(
  project: Project,
  layout: LayoutInfo,
  currentSlide: number,
  photos: readonly ImageSource[],
  options: CollageOptions,
): Layer[] {
  if (!layoutFits(layout, project.slideCount, currentSlide)) return [];
  const space = SPACING_PX[options.spacing];
  const start = collageStartSlide(project.slideCount, currentSlide);
  const cells = layoutCells(project.aspect, project.slideCount, layout.id, start, space, space);
  return collageLayers(cells, photos, options.corners);
}

// ---- the diagrams ---------------------------------------------------------------

/** A template's diagram: world px, its span alone (`slides` slides of `slideW × slideH`). */
export interface LayoutDiagram {
  width: number;
  height: number;
  /** One SVG path per cell, as it will be masked. */
  cells: string[];
  /** x of each seam inside the span. */
  seams: number[];
}

const num = (v: number) => String(Math.round(v * 100) / 100);

/** SVG path data for `cmds`, moved by `(dx, dy)`. */
export function svgPath(cmds: readonly PathCmd[], dx = 0, dy = 0): string {
  return cmds
    .map((c) => {
      switch (c.op) {
        case "moveTo":
          return `M${num(c.x + dx)} ${num(c.y + dy)}`;
        case "lineTo":
          return `L${num(c.x + dx)} ${num(c.y + dy)}`;
        case "cubicTo":
          return (
            `C${num(c.x1 + dx)} ${num(c.y1 + dy)} ${num(c.x2 + dx)} ${num(c.y2 + dy)} ` +
            `${num(c.x + dx)} ${num(c.y + dy)}`
          );
        case "close":
          return "Z";
      }
    })
    .join("");
}

/** The diagram of `layout` with `options`, as the collage will come out on a `slideW × slideH` slide. */
export function layoutDiagram(
  aspect: Aspect,
  slideW: number,
  slideH: number,
  layout: LayoutInfo,
  options: CollageOptions,
): LayoutDiagram {
  const space = SPACING_PX[options.spacing];
  const cells = layoutCells(aspect, layout.slides, layout.id, 0, space, space).map((r) => {
    const mask = cellMask(options.corners, r.w, r.h);
    return svgPath(maskPath(mask ?? { type: "rect" }, r.w, r.h), r.x, r.y);
  });
  const seams = Array.from({ length: layout.slides - 1 }, (_, i) => (i + 1) * slideW);
  return { width: layout.slides * slideW, height: slideH, cells, seams };
}
