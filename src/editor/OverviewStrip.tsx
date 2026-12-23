// The overview strip under the canvas: the whole panorama drawn small with a
// frame around what the canvas shows. Tap a slide to go to it; drag to move
// the view along (it settles on a slide when released).
//
// Drawn with the same draw.ts through `PreviewSources.forScale`, so the strip
// reuses whatever bitmaps the canvas already has and never asks the core for
// a text render. The panorama is painted into an offscreen canvas only when
// the project or a bitmap changes; a pan only repaints the frame over it.
// While a gesture edits the project every frame, the panorama follows at most
// every PANORAMA_GESTURE_MS, and once more when the gesture ends.
//
// At its end, "+" adds a slide after the last one and goes to it; "−" removes
// the last slide. Each is one undo step. Layers the removed slide held stay
// in the project, past the end of the canvas, and the banner says so.

import { useGesture } from "@use-gesture/react";
import { useEffect, useMemo, useRef } from "react";

import { MAX_SLIDES, MIN_SLIDES, type Project } from "../core/types";
import { IconButton } from "../ui/IconButton";
import { useElementSize } from "./Canvas";
import { drawBackground, drawLayer, type DrawSources } from "./draw";
import { layersLeftOff, leftOffMessage, resizeSlides } from "./layerOps";
import type { PreviewSources } from "./previewSources";
import { useEditor } from "./store";
import { PANORAMA_GESTURE_MS, repaintDelay } from "./throttle";
import { type Box, clampView, fitWorld, screenToWorld, slideSize, useView, type View, viewMatrix, visibleWorld } from "./view";
import "./canvas.css";

/** Space around the panorama inside the strip, CSS px. */
const PAD_PX = 6;
const OUTSIDE_FRAME_DIM = "rgba(14, 15, 17, 0.45)";
const SEAM = "rgba(14, 15, 17, 0.6)";

interface Paint {
  project: Project;
  layout: View;
  box: Box;
  sources: DrawSources;
}

function paintPanorama(ctx: CanvasRenderingContext2D, dpr: number, p: Paint) {
  const [w, h] = slideSize(p.project.aspect);
  const n = p.project.slideCount;
  const m = viewMatrix(p.layout);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, p.box.width, p.box.height);
  // Clip to the canvas: the strip shows the post, not what hangs off it.
  ctx.save();
  ctx.beginPath();
  ctx.rect(p.layout.tx, p.layout.ty, w * n * p.layout.scale, h * p.layout.scale);
  ctx.clip();
  drawBackground(ctx, p.project.background, w * n, h, m);
  for (const l of p.project.layers) drawLayer(ctx, l, p.sources, m);
  ctx.restore();
  ctx.beginPath();
  for (let i = 1; i < n; i++) {
    const x = p.layout.tx + i * w * p.layout.scale;
    ctx.moveTo(x, p.layout.ty);
    ctx.lineTo(x, p.layout.ty + h * p.layout.scale);
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = SEAM;
  ctx.stroke();
}

/** The cached panorama, dimmed outside the canvas's visible area, and the frame. */
function paintFrame(ctx: CanvasRenderingContext2D, dpr: number, pano: HTMLCanvasElement, p: Paint, accent: string) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.drawImage(pano, 0, 0);
  const { view, box } = useView.getState();
  if (!view || !box) return;
  const [w, h] = slideSize(p.project.aspect);
  const vis = visibleWorld(view, box);
  const L = p.layout;
  // Visible world rect, clamped to the panorama, in strip px.
  const x0 = L.tx + Math.max(0, vis.x) * L.scale;
  const x1 = L.tx + Math.min(w * p.project.slideCount, vis.x + vis.w) * L.scale;
  const y0 = L.ty + Math.max(0, vis.y) * L.scale;
  const y1 = L.ty + Math.min(h, vis.y + vis.h) * L.scale;
  if (x1 <= x0 || y1 <= y0) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.beginPath();
  ctx.rect(0, 0, p.box.width, p.box.height);
  ctx.rect(x0, y0, x1 - x0, y1 - y0);
  ctx.fillStyle = OUTSIDE_FRAME_DIM;
  ctx.fill("evenodd");
  ctx.lineWidth = 2;
  ctx.strokeStyle = accent;
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
}

/** "+": one more slide at the end ("Add slide"), and the canvas goes to it. */
function addSlide() {
  const ed = useEditor.getState();
  const before = ed.project;
  if (!before || before.slideCount >= MAX_SLIDES) return;
  ed.applyEdit("Add slide", (p) => resizeSlides(p, p.slideCount + 1));
  const after = useEditor.getState().project;
  // Nothing landed (yet): a gesture defers the edit.
  if (!after || after === before) return;
  const vs = useView.getState();
  if (vs.box && vs.aspect && vs.projectId === after.id) {
    // The canvas reports the new count after its next render; the view needs it now to reach the slide.
    vs.setFrame(vs.box, vs.aspect, after.slideCount, after.id);
    vs.goToSlide(after.slideCount - 1);
  }
}

/** "−": the last slide goes ("Remove slide"); its layers stay, and the banner says so. */
function removeLastSlide() {
  const ed = useEditor.getState();
  const before = ed.project;
  if (!before || before.slideCount <= MIN_SLIDES) return;
  ed.applyEdit("Remove slide", (p) => resizeSlides(p, p.slideCount - 1));
  const after = useEditor.getState().project;
  if (!after || after === before) return;
  const words = leftOffMessage(layersLeftOff(before, after).length);
  if (words) ed.patch({ banner: words });
}

export function OverviewStrip({ sources }: { sources: PreviewSources }) {
  const project = useEditor((s) => s.project);
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const box = useElementSize(boxRef);

  const layout = useMemo(() => {
    if (!project || box.width <= 2 * PAD_PX || box.height <= 2 * PAD_PX) return null;
    const inner = fitWorld(
      { width: box.width - 2 * PAD_PX, height: box.height - 2 * PAD_PX },
      project.aspect,
      project.slideCount,
    );
    return { ...inner, tx: inner.tx + PAD_PX, ty: inner.ty + PAD_PX };
  }, [project?.aspect, project?.slideCount, box]);
  const dpr = window.devicePixelRatio;
  const stripSources = useMemo(() => sources.forScale((layout?.scale ?? 0) * dpr), [sources, layout, dpr]);
  const accent = useMemo(
    () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#4c8dff",
    [],
  );

  // Latest inputs for the rAF painter, which outlives renders.
  const paint = useRef<Paint | null>(null);
  paint.current = project && layout ? { project, layout, box, sources: stripSources } : null;
  const pano = useRef<HTMLCanvasElement | null>(null);
  const panoDirty = useRef(true);
  const frame = useRef(0);
  /** When the panorama was last painted (performance.now()), and a held-back repaint. */
  const panoAt = useRef(-Infinity);
  const panoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const request = (panorama: boolean) => {
    if (panorama) panoDirty.current = true;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const p = paint.current;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!p || !canvas || !ctx) return;
      const pw = Math.round(p.box.width * dpr);
      const ph = Math.round(p.box.height * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      pano.current ??= document.createElement("canvas");
      const pc = pano.current;
      if (pc.width !== pw || pc.height !== ph) {
        pc.width = pw;
        pc.height = ph;
        panoDirty.current = true;
      }
      if (panoDirty.current) {
        panoDirty.current = false;
        panoAt.current = performance.now();
        // CPU-drawn on purpose: with a canvas-wide background the GPU-drawn one lost whole blocks of the
        // panorama on the Android emulator (WebView 145). It is small, and repaints are throttled.
        const pctx = pc.getContext("2d", { willReadFrequently: true });
        if (pctx) paintPanorama(pctx, dpr, p);
      }
      paintFrame(ctx, dpr, pc, p, accent);
    });
  };

  /** The project changed: repaint the panorama now, or later during a gesture. */
  const projectChanged = () => {
    const wait = repaintDelay(performance.now(), panoAt.current, useEditor.getState().gestureActive, PANORAMA_GESTURE_MS);
    if (wait > 0) {
      // One held-back repaint at a time; it draws whatever the project is by then.
      panoTimer.current ??= setTimeout(() => {
        panoTimer.current = undefined;
        request(true);
      }, wait);
      return;
    }
    clearTimeout(panoTimer.current);
    panoTimer.current = undefined;
    request(true);
  };

  useEffect(() => projectChanged(), [project]);
  useEffect(() => request(true), [layout, stripSources]);
  // The gesture's last state, drawn at once rather than up to an interval late.
  useEffect(
    () =>
      useEditor.subscribe((s, prev) => {
        if (prev.gestureActive && !s.gestureActive) projectChanged();
      }),
    [],
  );
  useEffect(() => sources.addLoadListener(() => request(true)), [sources]);
  useEffect(
    () =>
      useView.subscribe((s, prev) => {
        if (s.view !== prev.view || s.box !== prev.box) request(false);
      }),
    [],
  );
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      clearTimeout(panoTimer.current);
      panoTimer.current = undefined;
      // Free the offscreen bitmap now rather than at the next GC.
      if (pano.current) pano.current.width = pano.current.height = 0;
      pano.current = null;
    },
    [],
  );

  useGesture(
    {
      onDrag: ({ tap, last, xy }) => {
        const p = paint.current;
        const vs = useView.getState();
        const el = boxRef.current;
        if (!p || !el || !vs.view || !vs.box || !vs.aspect) return;
        const [wx] = screenToWorld(p.layout, xy[0] - el.getBoundingClientRect().left, 0);
        if (tap) {
          vs.goToSlide(Math.floor(wx / slideSize(vs.aspect)[0]));
          return;
        }
        if (last) {
          vs.settle();
          return;
        }
        // Centre the canvas on the world x under the finger.
        const v = { ...vs.view, tx: vs.box.width / 2 - wx * vs.view.scale };
        vs.setView(clampView(v, vs.box, vs.aspect, vs.slideCount));
      },
    },
    { target: boxRef, enabled: !!project, eventOptions: { passive: false }, drag: { filterTaps: true } },
  );

  const count = project?.slideCount ?? 0;
  return (
    <div className="overview-row">
      <div className="overview-strip" ref={boxRef}>
        <canvas ref={canvasRef} />
      </div>
      <div className="overview-slide-actions">
        <IconButton icon="plus" label="Add slide" disabled={!project || count >= MAX_SLIDES} onClick={addSlide} />
        <IconButton
          icon="minus"
          label="Remove last slide"
          disabled={!project || count <= MIN_SLIDES}
          onClick={removeLastSlide}
        />
      </div>
    </div>
  );
}
