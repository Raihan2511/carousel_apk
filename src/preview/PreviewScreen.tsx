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
//
// The Grid tab shows the post as the first tile of a mock profile grid:
// three columns of 3:4 tiles, the first slide cropped the way the profile
// grid crops it (`profileGridCrop`, from the core), drawn by the same
// `paintSlide`, and neutral placeholders around it. Tapping the tile opens
// the post on its first slide. The tabs are peers: Back (and Android back)
// leaves the preview from either.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { goBack } from "../app/nav";
import { layersOnSlide, profileGridCrop, worldToSlide } from "../core/geometry";
import type { Project } from "../core/types";
import { useElementSize } from "../editor/Canvas";
import { drawBackground, drawLayer } from "../editor/draw";
import type { PreviewSources } from "../editor/previewSources";
import { useEditor } from "../editor/store";
import { slideSize, useView } from "../editor/view";
import { Icon } from "../ui/icons";
import { IconButton } from "../ui/IconButton";
import { GRID_TILES, gridTile, pageFromScroll, paintWindow, startPage } from "./pager";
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
  /** Slide-local world point at the canvas's top-left (the grid tile's crop); 0, 0 for the whole slide. */
  x: number;
  y: number;
}

/** Slide `index` of the project into `canvas`, at `p.k` device px per world px, from `(p.x, p.y)`. */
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
  ctx.setTransform(p.k, 0, 0, p.k, -p.x * p.k, -p.y * p.k);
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

type PreviewTab = "post" | "grid";

export function PreviewScreen({ sources }: PreviewScreenProps) {
  const project = useEditor((s) => s.project);
  const [tab, setTab] = useState<PreviewTab>("post");
  // The editor's slide, read once: the pager opens there.
  const [page, setPage] = useState(() => {
    const { currentSlide, projectId } = useView.getState();
    const p = useEditor.getState().project;
    return p ? startPage(currentSlide, projectId, p.id, p.slideCount) : 0;
  });

  useEffect(() => {
    // The editor sets its own scale when it mounts again; put it back anyway,
    // so nothing else ever sees the preview's.
    const saved = sources.pxPerWorld;
    return () => {
      sources.pxPerWorld = saved;
    };
  }, [sources]);

  const tabs: readonly { tab: PreviewTab; label: string }[] = [
    { tab: "post", label: "Post" },
    { tab: "grid", label: "Grid" },
  ];

  return (
    <main className="screen preview-screen">
      <header className="screen-header">
        <IconButton icon="back" label="Back to editor" onClick={goBack} />
        <h1 className="screen-title">Preview</h1>
      </header>
      <div className="preview-tabs" role="tablist" aria-label="Preview">
        {tabs.map((t) => (
          <button
            key={t.tab}
            type="button"
            role="tab"
            id={`preview-tab-${t.tab}`}
            aria-selected={t.tab === tab}
            aria-controls="preview-tab-panel"
            className={t.tab === tab ? "preview-tab selected" : "preview-tab"}
            onClick={() => setTab(t.tab)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="preview-body" id="preview-tab-panel" role="tabpanel" aria-labelledby={`preview-tab-${tab}`}>
        {project &&
          (tab === "post" ? (
            <PostView project={project} sources={sources} page={page} onPage={setPage} />
          ) : (
            <GridView
              project={project}
              sources={sources}
              onOpen={() => {
                setPage(0);
                setTab("post");
              }}
            />
          ))}
      </div>
    </main>
  );
}

/** The author line over the post, and the profile's name on the Grid tab. */
function Avatar({ name }: { name: string }) {
  return (
    <span className="preview-avatar" aria-hidden="true">
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

/** The post: the swipe pager, its count and dots, the actions and the caption. Opens on `page`. */
function PostView({
  project,
  sources,
  page,
  onPage,
}: {
  project: Project;
  sources: PreviewSources;
  page: number;
  onPage: (page: number) => void;
}) {
  const pagerRef = useRef<HTMLDivElement>(null);
  const box = useElementSize(pagerRef);
  /** The pager has been scrolled to the opening page (once it had a width). */
  const opened = useRef(false);

  const name = project.name;
  const count = project.slideCount;
  const current = Math.min(page, Math.max(0, count - 1));
  const live = paintWindow(current, count);
  const [sw, sh] = slideSize(project.aspect);
  // The page width in device px, but never past the export's 1:1: beyond it a
  // canvas only upsamples the pixels the export will have, at more memory.
  const dpr = window.devicePixelRatio || 1;
  const k = box.width > 0 ? Math.min(1, (box.width * dpr) / sw) : 0;

  // Latest inputs for the rAF painter, which outlives renders.
  const paint = useRef<Paint | null>(null);
  paint.current =
    k > 0
      ? {
          project,
          sources,
          k,
          width: Math.max(1, Math.round(sw * k)),
          height: Math.max(1, Math.round(sh * k)),
          x: 0,
          y: 0,
        }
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
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    },
    [],
  );

  // Scroll to the opening page as soon as the pager has a width, before paint.
  useLayoutEffect(() => {
    const el = pagerRef.current;
    if (opened.current || !el || box.width <= 0) return;
    opened.current = true;
    if (page > 0) el.scrollLeft = page * el.clientWidth;
  }, [box.width, page]);

  const onScroll = () => {
    const el = pagerRef.current;
    if (el) onPage(pageFromScroll(el.scrollLeft, el.clientWidth, count));
  };

  return (
    <article className="preview-post">
      <div className="preview-author">
        <Avatar name={name} />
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
  );
}

/**
 * A mock profile grid: the post is the first tile, slide 1 cropped by
 * `profileGridCrop`; the other tiles are neutral. Tapping the post opens it.
 */
function GridView({ project, sources, onOpen }: { project: Project; sources: PreviewSources; onOpen: () => void }) {
  const tileRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = useElementSize(tileRef);
  const crop = useMemo(() => profileGridCrop(project.aspect), [project.aspect]);
  const dpr = window.devicePixelRatio || 1;
  const tile = size.width > 0 ? gridTile(crop, size.width * dpr) : null;

  // Latest inputs for the rAF painter, which outlives renders.
  const paint = useRef<Paint | null>(null);
  paint.current = tile && tile.k > 0 ? { project, sources, ...tile } : null;
  const frame = useRef(0);

  const request = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const p = paint.current;
      const canvas = canvasRef.current;
      if (!p || !canvas) return;
      p.sources.pxPerWorld = p.k;
      paintSlide(canvas, 0, p);
    });
  }, []);

  useEffect(() => request(), [project, tile?.k, request]);
  useEffect(() => sources.addLoadListener(request), [sources, request]);
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      // Free the bitmap now rather than at the next GC.
      if (canvas) canvas.width = canvas.height = 0;
    };
  }, []);

  return (
    <section className="preview-profile" aria-label="Profile grid">
      <div className="preview-author">
        <Avatar name={project.name} />
        <span className="preview-name">{project.name}</span>
      </div>
      <div className="preview-grid">
        <button
          ref={tileRef}
          type="button"
          className="preview-tile preview-tile-post"
          aria-label="Open the post"
          onClick={onOpen}
        >
          <canvas ref={canvasRef} className="preview-canvas" />
          {project.slideCount > 1 && (
            <span className="preview-tile-badge">
              <PostIcon name="carousel" size={18} />
            </span>
          )}
        </button>
        {Array.from({ length: GRID_TILES - 1 }, (_, i) => (
          <span key={i} className="preview-tile" aria-hidden="true" />
        ))}
      </div>
    </section>
  );
}
