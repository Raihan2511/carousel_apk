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
/** Space `revealRect` leaves around what it brings into view, in CSS px. */
export const REVEAL_MARGIN_PX = 12;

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

/** Screen rectangle (CSS px in the canvas box) of world rectangle `r`. */
export function worldRectToScreen(v: View, r: Rect): Rect {
  return { x: r.x * v.scale + v.tx, y: r.y * v.scale + v.ty, w: r.w * v.scale, h: r.h * v.scale };
}

/** The shift that brings [a0, a1] inside [lo, hi]; one that does not fit is centred. */
function shiftInto(a0: number, a1: number, lo: number, hi: number): number {
  if (a1 - a0 > hi - lo) return (lo + hi) / 2 - (a0 + a1) / 2;
  if (a0 < lo) return lo - a0;
  if (a1 > hi) return hi - a1;
  return 0;
}

/**
 * The view that shows screen rectangle `r` (CSS px in the canvas box) inside
 * `avail` (the part of the box the user can see, e.g. above the text sheet
 * and the keyboard), `margin` px clear of its edges, by the smallest pan.
 * Only when `r` plus its margins is larger than `avail` does it also zoom
 * out, about the middle of `r`, until it fits. Never zooms in. `v` itself
 * when `r` is already in place or `avail` is empty.
 */
export function revealRect(v: View, r: Rect, avail: Rect, margin = REVEAL_MARGIN_PX): View {
  if (!(avail.w > 0 && avail.h > 0)) return v;
  const fit = (room: number, size: number) => (size > 0 && room > 0 ? room / size : 1);
  const k = Math.min(1, fit(avail.w - 2 * margin, r.w), fit(avail.h - 2 * margin, r.h));
  let view = v;
  let rect = r;
  if (k < 1) {
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    view = { scale: v.scale * k, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k };
    rect = { x: cx - (r.w * k) / 2, y: cy - (r.h * k) / 2, w: r.w * k, h: r.h * k };
  }
  const dx = shiftInto(rect.x - margin, rect.x + rect.w + margin, avail.x, avail.x + avail.w);
  const dy = shiftInto(rect.y - margin, rect.y + rect.h + margin, avail.y, avail.y + avail.h);
  if (view === v && dx === 0 && dy === 0) return v;
  return { scale: view.scale, tx: view.tx + dx, ty: view.ty + dy };
}

/**
 * The part of the canvas box (`width × height`, its top at page y `top`) a
 * sheet whose top edge is at page y `sheetTop` leaves visible, below page y
 * `visibleTop` (where the visual viewport starts when the keyboard has
 * scrolled it). In canvas box px, for `revealRect`.
 */
export function areaAbove(top: number, width: number, height: number, sheetTop: number, visibleTop = 0): Rect {
  const y = Math.min(height, Math.max(0, visibleTop - top));
  const bottom = Math.max(y, Math.min(height, sheetTop - top));
  return { x: 0, y, w: Math.max(0, width), h: bottom - y };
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
  /**
   * The view `reveal` moved away from, which `unreveal` goes back to. Null
   * when nothing is revealed, or once the view has been set some other way
   * (a pan, a slide change, a refit), which `unreveal` then leaves alone.
   */
  revealFrom: View | null;
  /**
   * Bring world rectangle `world` into `avail` (canvas box px; see
   * `revealRect`), animated, e.g. the text being typed into above the text
   * sheet and the keyboard. Worked out from where a running animation is
   * going, so it composes with a `goToSlide` just before it.
   */
  reveal(world: Rect, avail: Rect): void;
  /** Animate back to the view before the first `reveal`, if nothing else has moved it since. */
  unreveal(): void;
}

let anim = 0;
/** Where the running animation ends; null when none runs. */
let animTarget: View | null = null;

function stopAnimation() {
  if (anim && typeof cancelAnimationFrame === "function") cancelAnimationFrame(anim);
  anim = 0;
  animTarget = null;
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
    animTarget = to;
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
      if (!anim) animTarget = null;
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
    revealFrom: null,

    goToSlide: (i) => {
      const { box, aspect, slideCount } = get();
      if (!box || !aspect || slideCount < 1) return;
      const slide = Math.min(slideCount - 1, Math.max(0, Math.round(i)));
      set({ revealFrom: null });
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
      // A repeat report of the same frame (the canvas re-renders after "Add slide") must not cut short
      // a goToSlide that is already on its way.
      if (!refit && slideCount === s.slideCount) return;
      stopAnimation();
      if (refit) {
        set({
          box,
          aspect,
          slideCount,
          projectId,
          currentSlide: slide,
          view: fitSlide(box, aspect, slide),
          revealFrom: null,
        });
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
      set({
        view,
        currentSlide: ready ? nearestSlide(view, box, aspect, slideCount) : currentSlide,
        revealFrom: null,
      });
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

    reveal: (world, avail) => {
      const { view, currentSlide, revealFrom } = get();
      const base = animTarget ?? view;
      if (!base) return;
      const to = revealRect(base, worldRectToScreen(base, world), avail);
      if (to === base) return;
      animateTo(to, currentSlide);
      set({ revealFrom: revealFrom ?? base });
    },

    unreveal: () => {
      const { view, currentSlide, revealFrom } = get();
      if (!revealFrom) return;
      set({ revealFrom: null });
      if ((animTarget ?? view) !== revealFrom) animateTo(revealFrom, currentSlide);
    },
  };
});
