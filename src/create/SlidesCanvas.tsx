// Some neighbouring slides of a project that is not open, drawn as one picture
// (a template's panorama, a row of a photo dump, one page of a pager). Drawn
// by draw.ts with the core's `world_to_slide`, as the swipe preview does, and
// again whenever a bitmap finishes loading.

import { useEffect, useMemo, useRef } from "react";

import { layersOnSlide, worldToSlide } from "../core/geometry";
import type { Project } from "../core/types";
import { drawBackground, drawLayer, type DrawSources } from "../editor/draw";
import { slideSize } from "../editor/layerOps";
import type { PreviewSources } from "../editor/previewSources";
import { previewScale } from "./createOps";

const SEAM = "rgba(14, 15, 17, 0.35)";

export interface SlidesCanvasProps {
  project: Project;
  /** First slide shown, and how many. */
  first: number;
  count: number;
  /** One slide's width, CSS px. */
  slideWidth: number;
  /** Told when bitmaps load. */
  sources: PreviewSources;
  /** Where the pixels come from at `k` device px per world px; asked before each paint. Keep it stable. */
  drawSources: (k: number) => DrawSources;
  /** Thin lines where the slides are cut. */
  seams?: boolean;
}

export function SlidesCanvas({ project, first, count, slideWidth, sources, drawSources, seams = false }: SlidesCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [sw, sh] = slideSize(project);
  const k = previewScale(slideWidth, sw, window.devicePixelRatio);

  // Bottom first, each once: a layer across a cut is on both slides.
  const layers = useMemo(() => {
    const on = new Set<number>();
    for (let i = first; i < first + count; i++) for (const l of layersOnSlide(project, i)) on.add(l);
    return [...on].sort((a, b) => a - b).map((i) => project.layers[i]);
  }, [project, first, count]);

  useEffect(() => {
    let frame = 0;
    const paint = () => {
      frame = 0;
      const canvas = ref.current;
      if (!canvas || !(k > 0)) return;
      const width = Math.max(1, Math.round(sw * count * k));
      const height = Math.max(1, Math.round(sh * k));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      // CPU-drawn on purpose, like the overview strip: with a canvas-wide background the GPU-drawn one lost
      // whole blocks on the Android emulator.
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      const from = drawSources(k);
      const view = worldToSlide(project.aspect, first);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.setTransform(k, 0, 0, k, 0, 0);
      drawBackground(ctx, project.background, sw * project.slideCount, sh, view);
      for (const l of layers) drawLayer(ctx, l, from, view);
      if (!seams) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = SEAM;
      for (let i = 1; i < count; i++) ctx.fillRect(Math.round(i * sw * k), 0, 1, height);
    };
    const request = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    request();
    const stop = sources.addLoadListener(request);
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [project, layers, first, count, k, sw, sh, sources, drawSources, seams]);

  useEffect(() => {
    const canvas = ref.current;
    return () => {
      // Free the bitmap now rather than at the next GC.
      if (canvas) canvas.width = canvas.height = 0;
    };
  }, []);

  return (
    <canvas
      ref={ref}
      className="slides-canvas"
      style={{ width: slideWidth * count, height: (slideWidth * sh) / sw }}
      aria-hidden="true"
    />
  );
}
