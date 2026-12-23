// Instagram-style swipe preview of the open project (plan B7; lane L5): the
// post as a follower would see it, with our own neutral header, icons and
// naming. Back (and Android back, via nav) returns to the editor.
//
// A scroll-snap pager, one full-width page per slide at the project aspect.
// Only the current slide and its neighbours (`paintWindow`) hold a <canvas>;
// the others are empty boxes of the same size, so at most three slide bitmaps
// exist however many slides there are. A canvas leaving the window is shrunk
// to 0×0 so its backing store goes now rather than at the next GC.
//
// Slides are drawn live with draw.ts and the core's `world_to_slide`, the path
// the T3 parity page checks, through the app's PreviewSources (no copy of the
// project). A bitmap that finishes loading repaints the live canvases.
//
// It opens on the slide the editor was showing (`startPage`).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { goBack } from "../app/nav";
import { layersOnSlide, worldToSlide } from "../core/geometry";
import type { Project } from "../core/types";
import { useElementSize } from "../editor/Canvas";
import { drawBackground, drawLayer } from "../editor/draw";
import type { PreviewSources } from "../editor/previewSources";
import { useEditor } from "../editor/store";
import { slideSize, useView } from "../editor/view";
import { Icon } from "../ui/icons";
import { IconButton } from "../ui/IconButton";
import { pageFromScroll, paintWindow, startPage } from "./pager";
import { PostIcon } from "./postIcons";
import "./PreviewScreen.css";

export interface PreviewScreenProps {
  sources: PreviewSources;
}

interface Paint {
  project: Project;
  sources: PreviewSources;
  /** Device px per world px. */
  k: number;
  /** Canvas backing size, device px. */
  width: number;
  height: number;
}

/** Slide `index` of the project into `canvas`, at `p.k` device px per world px. */
function paintSlide(canvas: HTMLCanvasElement, index: number, p: Paint) {
  if (canvas.width !== p.width || canvas.height !== p.height) {
    canvas.width = p.width;
    canvas.height = p.height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const [w, h] = slideSize(p.project.aspect);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(p.k, 0, 0, p.k, 0, 0);
  const view = worldToSlide(p.project.aspect, index);
  drawBackground(ctx, p.project.background, w * p.project.slideCount, h, view);
  // The layers the export draws on this slide (hidden ones are skipped by the core).
  for (const i of layersOnSlide(p.project, index)) drawLayer(ctx, p.project.layers[i], p.sources, view);
}

/** A live slide: registers its canvas with the painter, and frees it when it leaves the window. */
function SlideCanvas({
  index,
  register,
}: {
  index: number;
  register: (index: number, canvas: HTMLCanvasElement | null) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    register(index, canvas);
    return () => {
      register(index, null);
      canvas.width = canvas.height = 0;
    };
  }, [index, register]);
  return <canvas ref={ref} className="preview-canvas" />;
}

export function PreviewScreen({ sources }: PreviewScreenProps) {
  const project = useEditor((s) => s.project);
  const pagerRef = useRef<HTMLDivElement>(null);
  const box = useElementSize(pagerRef);
  // The editor's slide, read once: the pager opens there.
  const [page, setPage] = useState(() => {
    const { currentSlide, projectId } = useView.getState();
    const p = useEditor.getState().project;
    return p ? startPage(currentSlide, projectId, p.id, p.slideCount) : 0;
  });
  /** The pager has been scrolled to the opening page (once it had a width). */
  const opened = useRef(false);

  const name = project?.name ?? "";
  const count = project?.slideCount ?? 0;
  const current = Math.min(page, Math.max(0, count - 1));
  const live = paintWindow(current, count);
  const [sw, sh] = project ? slideSize(project.aspect) : [1, 1];
  // The page width in device px, but never past the export's 1:1: beyond it a
  // canvas only upsamples the pixels the export will have, at more memory.
  const dpr = window.devicePixelRatio || 1;
  const k = box.width > 0 ? Math.min(1, (box.width * dpr) / sw) : 0;

  // Latest inputs for the rAF painter, which outlives renders.
  const paint = useRef<Paint | null>(null);
  paint.current =
    project && k > 0
      ? { project, sources, k, width: Math.max(1, Math.round(sw * k)), height: Math.max(1, Math.round(sh * k)) }
      : null;
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  const dirty = useRef(new Set<number>());
  const frame = useRef(0);

  /** Paint the dirty live canvases on the next frame (`all`: every live one). */
  const request = useCallback((all: boolean) => {
    if (all) for (const i of canvases.current.keys()) dirty.current.add(i);
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const p = paint.current;
      // Not measured yet: the canvases stay dirty until the layout effect asks again.
      if (!p) return;
      // Shared with the editor canvas: sizes the bitmaps the sources load for us.
      p.sources.pxPerWorld = p.k;
      for (const i of dirty.current) {
        const canvas = canvases.current.get(i);
        if (canvas) paintSlide(canvas, i, p);
      }
      dirty.current.clear();
    });
  }, []);

  const register = useCallback(
    (index: number, canvas: HTMLCanvasElement | null) => {
      if (canvas) {
        canvases.current.set(index, canvas);
        dirty.current.add(index);
        request(false);
      } else {
        canvases.current.delete(index);
        dirty.current.delete(index);
      }
    },
    [request],
  );

  useEffect(() => request(true), [project, k, request]);
  useEffect(() => sources.addLoadListener(() => request(true)), [sources, request]);
  useEffect(() => {
    // The editor sets its own scale when it mounts again; put it back anyway,
    // so nothing else ever sees the preview's.
    const saved = sources.pxPerWorld;
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      sources.pxPerWorld = saved;
    };
  }, [sources]);

  // Scroll to the opening page as soon as the pager has a width, before paint.
  useLayoutEffect(() => {
    const el = pagerRef.current;
    if (opened.current || !el || box.width <= 0) return;
    opened.current = true;
    if (page > 0) el.scrollLeft = page * el.clientWidth;
  }, [box.width, page]);

  const onScroll = () => {
    const el = pagerRef.current;
    if (el) setPage(pageFromScroll(el.scrollLeft, el.clientWidth, count));
  };

  return (
    <main className="screen preview-screen">
      <header className="screen-header">
        <IconButton icon="back" label="Back to editor" onClick={goBack} />
        <h1 className="screen-title">Preview</h1>
      </header>
      <div className="preview-body">
        <article className="preview-post">
          <div className="preview-author">
            <span className="preview-avatar" aria-hidden="true">
              {name.trim().charAt(0).toUpperCase()}
            </span>
            <span className="preview-name">{name}</span>
          </div>
          <div className="preview-frame">
            <div className="preview-pager" ref={pagerRef} onScroll={onScroll} aria-label="Slides">
              {Array.from({ length: count }, (_, i) => (
                <div
                  key={i}
                  className="preview-page"
                  style={{ aspectRatio: `${sw} / ${sh}` }}
                  aria-label={`Slide ${i + 1} of ${count}`}
                >
                  {live.includes(i) && <SlideCanvas index={i} register={register} />}
                </div>
              ))}
            </div>
            {count > 1 && (
              <span className="preview-count">
                {current + 1}/{count}
              </span>
            )}
          </div>
          {count > 1 && (
            <div className="preview-dots" aria-hidden="true">
              {Array.from({ length: count }, (_, i) => (
                <span key={i} className={i === current ? "preview-dot active" : "preview-dot"} />
              ))}
            </div>
          )}
          {/* Decorative: the preview shows the post, it does not act on it. */}
          <div className="preview-actions" aria-hidden="true">
            <PostIcon name="heart" />
            <PostIcon name="comment" />
            <Icon name="share" />
            <span className="preview-actions-gap" />
            <PostIcon name="bookmark" />
          </div>
          <p className="preview-caption">
            <strong>{name}</strong>
          </p>
        </article>
      </div>
    </main>
  );
}
