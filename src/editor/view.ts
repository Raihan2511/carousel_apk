// The editor's view transform (plan D4): where the world is on screen. It is
// screen-only state (world → CSS px) and never touches the project; layer
// edits write the model, panning and zooming write this.
//
// One slide fills the canvas width minus 2·PEEK_PX, so both neighbours peek
// in at the sides. A pan settles on the nearest slide; a pinch on empty canvas
// zooms between that fit and MAX_ZOOM × it. No React in here: the canvas reads
// the view from `useView.getState()` inside its draw calls.

import { create } from "zustand";

import { worldSize } from "../core/geometry";
import { type Aspect, type Matrix, type Rect, SCHEMA_VERSION } from "../core/types";

export interface View {
  scale: number;
  tx: number;
  ty: number;
}

export interface Box {
  width: number;
  height: number;
}

/** How much of each neighbouring slide shows at the sides, in CSS px. */
export const PEEK_PX = 24;
/** Deepest view zoom, relative to the slide fit. */
export const MAX_ZOOM = 8;
/** Length of the settle / go-to-slide animation. */
export const SETTLE_MS = 220;
/** A pan released faster than this (CSS px per ms) moves one slide on. */
export const FLICK_VELOCITY = 0.4;
/** How far past the panorama's ends a live pan may go, in CSS px. */
export const PAN_SLACK_PX = 96;

// ---- pure maths ---------------------------------------------------------------

const slideSizes = new Map<Aspect, [number, number]>();

/** `[width, height]` of one slide in world px, from the core. */
export function slideSize(aspect: Aspect): [number, number] {
  let s = slideSizes.get(aspect);
  if (!s) {
    s = worldSize({
      schemaVersion: SCHEMA_VERSION,
      id: "",
      name: "",
      aspect,
      slideCount: 1,
      background: { r: 0, g: 0, b: 0, a: 255 },
      layers: [],
    });
    slideSizes.set(aspect, s);
  }
  return s;
}

/** Slide `index` fills the width minus 2·PEEK_PX (or the height, if that is tighter), centred. */
export function fitSlide(box: Box, aspect: Aspect, index: number): View {
  const [w, h] = slideSize(aspect);
  const scale = Math.max(1e-6, Math.min((box.width - 2 * PEEK_PX) / w, box.height / h));
  return { scale, tx: box.width / 2 - (index + 0.5) * w * scale, ty: box.height / 2 - (h * scale) / 2 };
}

/** The whole panorama inside `box`, centred (the overview strip). */
export function fitWorld(box: Box, aspect: Aspect, slideCount: number): View {
  const [w, h] = slideSize(aspect);
  const worldW = w * slideCount;
  const scale = Math.max(1e-6, Math.min(box.width / worldW, box.height / h));
  return { scale, tx: (box.width - worldW * scale) / 2, ty: (box.height - h * scale) / 2 };
}

export function screenToWorld(v: View, x: number, y: number): [number, number] {
  return [(x - v.tx) / v.scale, (y - v.ty) / v.scale];
}

export function worldToScreen(v: View, x: number, y: number): [number, number] {
  return [x * v.scale + v.tx, y * v.scale + v.ty];
}

/** The `view` argument of `drawLayer`. */
export function viewMatrix(v: View): Matrix {
  return [v.scale, 0, 0, v.scale, v.tx, v.ty];
}

/** World rectangle the box shows. */
export function visibleWorld(v: View, box: Box): Rect {
  const [x, y] = screenToWorld(v, 0, 0);
  return { x, y, w: box.width / v.scale, h: box.height / v.scale };
}

export const rectsOverlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Scale by `factor` about screen point (x, y), keeping the scale in [min, max]. */
export function zoomAt(v: View, factor: number, x: number, y: number, min: number, max: number): View {
  const scale = Math.min(max, Math.max(min, v.scale * factor));
  const k = scale / v.scale;
  return { scale, tx: x - (x - v.tx) * k, ty: y - (y - v.ty) * k };
}

/** Index of the slide whose middle is nearest the middle of the box. */
export function nearestSlide(v: View, box: Box, aspect: Aspect, slideCount: number): number {
  const [w] = slideSize(aspect);
  const [wx] = screenToWorld(v, box.width / 2, box.height / 2);
  return Math.min(slideCount - 1, Math.max(0, Math.floor(wx / w)));
}

/**
 * Where a released pan settles. A flick (`-1` = towards the previous slide,
 * `1` = the next) that has not already left the start slide moves one on;
 * otherwise the nearest slide wins.
 */
export function settleIndex(nearest: number, startSlide: number, flick: -1 | 0 | 1, slideCount: number): number {
  const i = flick !== 0 && nearest === startSlide ? startSlide + flick : nearest;
  return Math.min(slideCount - 1, Math.max(0, i));
}

/** `-1 | 0 | 1` for a pan released at `velocityX` (px/ms, signed: + = fingers moving right). */
export function flickOf(velocityX: number): -1 | 0 | 1 {
  if (Math.abs(velocityX) < FLICK_VELOCITY) return 0;
  // Fingers moving right reveal the previous slide.
  return velocityX > 0 ? -1 : 1;
}

/** True when the view is (about) at the slide fit, i.e. not zoomed in. */
export function isAtFit(v: View, box: Box, aspect: Aspect): boolean {
  return v.scale <= fitSlide(box, aspect, 0).scale * 1.02;
}

/**
 * Keep the panorama on screen: horizontally between "first slide fitted" and
 * "last slide fitted" (± `slack` px), vertically centred while it fits and
 * edge-to-edge (± `slack`) once zoomed taller than the box.
 */
export function clampView(v: View, box: Box, aspect: Aspect, slideCount: number, slack = 0): View {
  const [w, h] = slideSize(aspect);
  const worldW = w * slideCount * v.scale;
  const worldH = h * v.scale;
  // Fit-slide margins, so slide 0 and N-1 settle exactly where fitSlide puts them.
  const margin = Math.max(0, (box.width - w * v.scale) / 2);
  const clamp = (x: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, x)));
  const tx = clamp(v.tx, box.width - margin - worldW - slack, margin + slack);
  const ty =
    worldH <= box.height ? (box.height - worldH) / 2 : clamp(v.ty, box.height - worldH - slack, slack);
  return { scale: v.scale, tx, ty };
}

// ---- store --------------------------------------------------------------------

export interface ViewState {
  /** Null until the canvas has measured itself. */
  view: View | null;
  /** The slide the view is on (nearest one while panning). */
  currentSlide: number;
  box: Box | null;
  aspect: Aspect | null;
  slideCount: number;
  projectId: string | null;
  /** Animate to slide `i` (clamped), fitted. */
  goToSlide(i: number): void;
  /** Animate back to the fit of the current slide (undo any zoom). */
  fit(): void;
  /**
   * The canvas reports its size and the project's aspect / slide count. A new
   * project starts on slide 0; a resize or aspect change refits the current slide.
   */
  setFrame(box: Box, aspect: Aspect, slideCount: number, projectId: string): void;
  /** Jump (no animation); stops a running animation. */
  setView(v: View): void;
  /**
   * After a pan or zoom ends: at fit, settle on a slide (see `settleIndex`);
   * zoomed in, pull the panorama back on screen.
   */
  settle(flick?: -1 | 0 | 1, startSlide?: number): void;
  /** Stop a running animation where it is. */
  stop(): void;
}

let anim = 0;

function stopAnimation() {
  if (anim && typeof cancelAnimationFrame === "function") cancelAnimationFrame(anim);
  anim = 0;
}

function reducedMotion() {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

export const useView = create<ViewState>()((set, get) => {
  /** Animate to `to`; without rAF (tests) or with reduced motion, jump. */
  function animateTo(to: View, slide: number) {
    stopAnimation();
    const from = get().view;
    if (!from || typeof requestAnimationFrame !== "function" || reducedMotion()) {
      set({ view: to, currentSlide: slide });
      return;
    }
    set({ currentSlide: slide });
    const start = performance.now();
    const step = (now: number) => {
      const k = easeOut(Math.min(1, (now - start) / SETTLE_MS));
      set({
        view: {
          scale: from.scale + (to.scale - from.scale) * k,
          tx: from.tx + (to.tx - from.tx) * k,
          ty: from.ty + (to.ty - from.ty) * k,
        },
      });
      anim = k < 1 ? requestAnimationFrame(step) : 0;
    };
    anim = requestAnimationFrame(step);
  }

  return {
    view: null,
    currentSlide: 0,
    box: null,
    aspect: null,
    slideCount: 0,
    projectId: null,

    goToSlide: (i) => {
      const { box, aspect, slideCount } = get();
      if (!box || !aspect || slideCount < 1) return;
      const slide = Math.min(slideCount - 1, Math.max(0, Math.round(i)));
      animateTo(fitSlide(box, aspect, slide), slide);
    },

    fit: () => get().goToSlide(get().currentSlide),

    setFrame: (box, aspect, slideCount, projectId) => {
      const s = get();
      const newProject = projectId !== s.projectId;
      const refit =
        newProject ||
        !s.view ||
        aspect !== s.aspect ||
        box.width !== s.box?.width ||
        box.height !== s.box?.height;
      const slide = newProject ? 0 : Math.min(slideCount - 1, Math.max(0, s.currentSlide));
      stopAnimation();
      if (refit) {
        set({ box, aspect, slideCount, projectId, currentSlide: slide, view: fitSlide(box, aspect, slide) });
      } else if (slideCount !== s.slideCount) {
        // Fewer slides may leave the view past the end.
        const view = clampView(s.view!, box, aspect, slideCount);
        set({ slideCount, view, currentSlide: nearestSlide(view, box, aspect, slideCount) });
      }
    },

    setView: (view) => {
      stopAnimation();
      const { box, aspect, slideCount, currentSlide } = get();
      const ready = box && aspect && slideCount > 0;
      set({ view, currentSlide: ready ? nearestSlide(view, box, aspect, slideCount) : currentSlide });
    },

    settle: (flick = 0, startSlide) => {
      const { view, box, aspect, slideCount, currentSlide } = get();
      if (!view || !box || !aspect || slideCount < 1) return;
      if (isAtFit(view, box, aspect)) {
        const nearest = nearestSlide(view, box, aspect, slideCount);
        get().goToSlide(settleIndex(nearest, startSlide ?? currentSlide, flick, slideCount));
      } else {
        const to = clampView(view, box, aspect, slideCount);
        animateTo(to, nearestSlide(to, box, aspect, slideCount));
      }
    },

    stop: stopAnimation,
  };
});
