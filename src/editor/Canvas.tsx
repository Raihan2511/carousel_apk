// The editor canvas (plan D4): one slide at a time with both neighbours
// peeking in, the whole panorama reachable by panning, every layer drawn
// through the unchanged draw.ts.
//
// The view (`./view`) is screen-only state. Shapes read it from
// `useView.getState()` when Konva draws them, so a pan or zoom is one
// `batchDraw` and no React render; only an edited layer re-renders. Layers
// whose world bounds are off screen are skipped (and so never load a bitmap).
//
// Touch routing lives in `./gestures` (tap selects, drag on the selected layer
// moves it, any other drag pans and settles on a slide, pinch scales/twists a
// layer or zooms the view; hidden and locked layers are never hit; a double
// tap on text edits it; a tap on a Seam Safe badge fixes that text). A layer
// gesture is one undo step: beginGesture → scheduleTransform per frame →
// endGesture(label), or cancelGesture if the system takes the touch away or
// the canvas unmounts. A resize or pinch of a text bakes its scale into the
// font size (`bakeTextScale`) with a `liveEdit` just before `endGesture`.
//
// Crop mode (Slice D, lane D2; store `mode`, `crop`): a double tap inside the
// selected photo enters it (the selection bar's Crop does too). The photo is
// drawn with the draft crop (`crop.draft`, substituted in the layer handed to
// `drawLayer`, never in the project), and the whole photo shows ghosted
// outside its frame. A drag anywhere pans the photo in its frame, a pinch
// anywhere zooms it about the pinch centre and follows the fingers
// (`cropDrag`/`cropPinch` → `setCropDraft`, live, no step, no IPC). Taps
// change nothing, there are no handles, and the view stays where it is: two
// fingers belong to the photo, and the wheel does not pan. The crop bar's
// Done, Cancel and Reset end or reset the session.
//
// The overlay, bottom to top: scrim, seams, the cropped photo's ghost, Seam
// Safe cut highlights, snap guides, the selection (outline only when locked;
// in crop mode the frame, highlighted), Seam Safe badges (none in crop mode).

import { useGesture } from "@use-gesture/react";
import type Konva from "konva";
import { memo, useEffect, useRef, useState } from "react";
import { Layer as KLayer, Shape, Stage } from "react-konva";

import { imageToWorld, layerWorldBounds } from "../core/geometry";
import type { CropRect, Layer, LayerCuts, Project, Rect, SnapGuide, Transform } from "../core/types";
import { cropDrag, cropPinch } from "./crop";
import { drawBackground, drawLayer, type DrawSources } from "./draw";
import {
  BADGE_R_PX,
  containsPoint,
  gestureLabel,
  hitBadge,
  hitHandle,
  hitLayer,
  isDoubleTap,
  isHittable,
  type LayerGesture,
  moveLayer,
  pinchLayer,
  type Point,
  rotateLayer,
  routeDrag,
  routePinch,
  routeTap,
  scaleLayer,
  seamBadges,
  selectionHandles,
  type TapStamp,
  withTextScaleBaked,
} from "./gestures";
import { isBackgroundLayer } from "./layerOps";
import type { PreviewSources } from "./previewSources";
import { moveSelectedOffSeam, seamIssuesOf, useSeamIssues } from "./seam/seamSafe";
import { type CropSession, scheduleTransform, useEditor } from "./store";
import { editSelectedText } from "./text/textTool";
import {
  type Box,
  clampView,
  fitSlide,
  flickOf,
  MAX_ZOOM,
  PAN_SLACK_PX,
  rectsOverlap,
  screenToWorld,
  slideSize,
  useView,
  type View,
  viewMatrix,
  visibleWorld,
  worldToScreen,
} from "./view";
import "./canvas.css";

/** Layer content outside the canvas is not exported: dim it. */
const OUTSIDE_SCRIM = "rgba(14, 15, 17, 0.72)";
/** Seams: alternating dark/light dashes, visible on any photo but quiet. */
const SEAM_DARK = "rgba(0, 0, 0, 0.35)";
const SEAM_LIGHT = "rgba(255, 255, 255, 0.55)";
const SEAM_DASH = 6;
const HANDLE_R = 7;
const KNOB_R = 9;
/** Seam Safe: the cut lines and the badges. */
const WARN = "#ffb020";
const WARN_INK = "#1a1300";
const CUT_LINE_PX = 3;
/** A wheel pan this far (CSS px) moves on one slide when it settles. */
const WHEEL_STEP_PX = 40;
/** Crop mode: the whole photo, outside its frame. */
const CROP_GHOST_ALPHA = 0.35;
/** Crop mode: the frame's outline, over a dark halo so it shows on any photo. */
const CROP_FRAME_PX = 3;
const CROP_HALO = "rgba(0, 0, 0, 0.45)";

export function useElementSize(ref: React.RefObject<HTMLElement | null>): Box {
  const [size, setSize] = useState<Box>({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ width: e.contentRect.width, height: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

// Transforms are replaced, never mutated, so bounds can be cached per object.
const boundsCache = new WeakMap<Transform, Rect>();
function boundsOf(t: Transform): Rect {
  let b = boundsCache.get(t);
  if (!b) {
    b = layerWorldBounds(t);
    boundsCache.set(t, b);
  }
  return b;
}

/** `layer` as the canvas draws it: in crop mode, the photo being cropped has the draft crop. */
function withDraft(layer: Layer, crop: CropSession | null): Layer {
  if (!crop || crop.layerId !== layer.id || layer.kind.type !== "image") return layer;
  return { ...layer, kind: { ...layer.kind, crop: crop.draft } };
}

/** `drawLayer` with the current view, or nothing when the layer is off screen. */
const ViewLayerShape = memo(function ViewLayerShape(props: { layer: Layer; sources: DrawSources }) {
  const { layer, sources } = props;
  return (
    <Shape
      listening={false}
      perfectDrawEnabled={false}
      sceneFunc={(ctx) => {
        const { view, box } = useView.getState();
        if (!view || !box || !rectsOverlap(boundsOf(layer.transform), visibleWorld(view, box))) return;
        drawLayer(ctx._context, withDraft(layer, useEditor.getState().crop), sources, viewMatrix(view));
      }}
    />
  );
});

interface Overlay {
  slideW: number;
  slideH: number;
  slideCount: number;
  selected: Transform | null;
  /** A locked selection gets an outline and no handles. */
  selectedLocked: boolean;
  guides: SnapGuide[];
  issues: readonly LayerCuts[];
  layers: readonly Layer[];
  accent: string;
  /** Crop mode: the photo being cropped, with the draft crop; null in edit mode. */
  cropping: Layer | null;
  sources: DrawSources;
}

/**
 * Crop mode: the whole photo under the draft crop, faint, outside the frame
 * (`selectionHandles` corners), so the user sees what a pan can bring in.
 * The proxy, drawn once; a canvas overlay only, never in the strip or export.
 */
function drawCropGhost(ctx: CanvasRenderingContext2D, v: View, box: Box, layer: Layer, sources: DrawSources) {
  if (layer.kind.type !== "image" || layer.hidden) return;
  const img = sources.image(layer);
  if (!img) return;
  const t = layer.transform;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, box.width, box.height);
  selectionHandles(t, v).corners.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.clip("evenodd");
  ctx.transform(...viewMatrix(v));
  ctx.transform(...imageToWorld(t, layer.kind.crop, img.width, img.height));
  ctx.imageSmoothingEnabled = true;
  ctx.globalAlpha = CROP_GHOST_ALPHA;
  ctx.drawImage(img.source, 0, 0);
  ctx.restore();
}

/**
 * Scrim outside the canvas, seams, the lines text is cut by, snap guides, the
 * selection and the Seam Safe badges, in that order, all in screen px.
 */
function drawOverlay(ctx: CanvasRenderingContext2D, v: View, box: Box, o: Overlay) {
  const [x0, y0] = worldToScreen(v, 0, 0);
  const [x1, y1] = worldToScreen(v, o.slideW * o.slideCount, o.slideH);
  ctx.save();

  ctx.beginPath();
  ctx.rect(0, 0, box.width, box.height);
  ctx.rect(x0, y0, x1 - x0, y1 - y0);
  ctx.fillStyle = OUTSIDE_SCRIM;
  ctx.fill("evenodd");

  ctx.beginPath();
  for (let i = 1; i < o.slideCount; i++) {
    const x = x0 + i * o.slideW * v.scale;
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y1);
  }
  ctx.lineWidth = 1;
  ctx.setLineDash([SEAM_DASH, SEAM_DASH]);
  ctx.strokeStyle = SEAM_DARK;
  ctx.stroke();
  ctx.lineDashOffset = SEAM_DASH;
  ctx.strokeStyle = SEAM_LIGHT;
  ctx.stroke();
  ctx.setLineDash([]);

  if (o.cropping) drawCropGhost(ctx, v, box, o.cropping, o.sources);

  if (o.issues.length > 0) {
    ctx.beginPath();
    for (const issue of o.issues) {
      for (const c of issue.cuts) {
        if (c.axis === "x") {
          const [x] = worldToScreen(v, c.pos, 0);
          ctx.moveTo(x, y0);
          ctx.lineTo(x, y1);
        } else {
          const [, y] = worldToScreen(v, 0, c.pos);
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y);
        }
      }
    }
    ctx.lineWidth = CUT_LINE_PX;
    ctx.strokeStyle = WARN;
    ctx.stroke();
  }

  if (o.guides.length > 0) {
    ctx.beginPath();
    for (const g of o.guides) {
      if (g.axis === "x") {
        const [x] = worldToScreen(v, g.pos, 0);
        ctx.moveTo(x, 0);
        ctx.lineTo(x, box.height);
      } else {
        const [, y] = worldToScreen(v, 0, g.pos);
        ctx.moveTo(0, y);
        ctx.lineTo(box.width, y);
      }
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = o.accent;
    ctx.stroke();
  }

  if (o.cropping) {
    // The frame being filled: outline only, thicker, on a halo.
    const h = selectionHandles(o.cropping.transform, v);
    ctx.beginPath();
    h.corners.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.lineJoin = "round";
    ctx.lineWidth = CROP_FRAME_PX + 2;
    ctx.strokeStyle = CROP_HALO;
    ctx.stroke();
    ctx.lineWidth = CROP_FRAME_PX;
    ctx.strokeStyle = o.accent;
    ctx.stroke();
    ctx.lineJoin = "miter";
  } else if (o.selected) {
    const h = selectionHandles(o.selected, v);
    ctx.beginPath();
    h.corners.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    // Locked: the outline only, no knob or handles.
    if (!o.selectedLocked) {
      ctx.moveTo(...h.top);
      ctx.lineTo(...h.rotate);
    }
    ctx.lineWidth = 2;
    ctx.strokeStyle = o.accent;
    ctx.stroke();

    if (!o.selectedLocked) {
      ctx.lineWidth = 2;
      for (const [x, y] of h.corners) {
        ctx.beginPath();
        ctx.arc(x, y, HANDLE_R, 0, 2 * Math.PI);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.strokeStyle = o.accent;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(...h.rotate, KNOB_R, 0, 2 * Math.PI);
      ctx.fillStyle = o.accent;
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
    }
  }

  // A filled badge can be tapped to fix; an outlined one has no fix. Crop
  // mode takes every tap, so it shows none.
  const badges = o.cropping ? [] : seamBadges(o.issues, o.layers, v, box, boundsOf);
  for (const b of badges) {
    const [x, y] = b.at;
    ctx.beginPath();
    ctx.arc(x, y, BADGE_R_PX, 0, 2 * Math.PI);
    ctx.fillStyle = b.fixable ? WARN : WARN_INK;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = WARN;
    ctx.stroke();
    // "!"
    const ink = b.fixable ? WARN_INK : WARN;
    ctx.beginPath();
    ctx.moveTo(x, y - 6);
    ctx.lineTo(x, y + 1);
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.strokeStyle = ink;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y + 5, 1.5, 0, 2 * Math.PI);
    ctx.fillStyle = ink;
    ctx.fill();
    ctx.lineCap = "butt";
  }
  ctx.restore();
}

type LayerDrag = "moveLayer" | "scaleLayer" | "rotateLayer";

/** The touch currently driving the canvas. */
type Interaction =
  | { kind: "panView"; view0: View; startSlide: number }
  | { kind: LayerDrag; id: string; t0: Transform; view0: View; start: Point; centre: Point }
  | { kind: "pinchLayer"; id: string; t0: Transform; view0: View; o0: Point }
  | { kind: "zoomView"; view0: View; o0: Point }
  | { kind: "panCrop"; layer: Layer; crop0: CropRect; view0: View }
  | { kind: "zoomCrop"; layer: Layer; crop0: CropRect; view0: View; o0: Point }
  | { kind: "wheel"; startSlide: number; travel: number };

const GESTURE: Record<LayerDrag | "pinchLayer", LayerGesture> = {
  moveLayer: "moveLayer",
  scaleLayer: "scaleLayer",
  rotateLayer: "rotateLayer",
  pinchLayer: "transformLayer",
};

/** The system took the touch away (e.g. a navigation gesture): not a release. */
const isCancelEvent = (e: Event | undefined) => e?.type === "pointercancel" || e?.type === "touchcancel";

function layerOf(project: Project, id: string | null): Layer | null {
  return (id && project.layers.find((l) => l.id === id)) || null;
}

/** The transform of layer `id` if a gesture may change it (not hidden or locked). */
function editableTransform(project: Project, id: string | null): Transform | null {
  const l = layerOf(project, id);
  return l && isHittable(l) ? l.transform : null;
}

/** Crop mode: the photo being cropped as drawn (with the draft), for the overlay; null in edit mode. */
function cropOverlayLayer(): Layer | null {
  const c = cropTarget();
  return c && withDraft(c.layer, useEditor.getState().crop);
}

/** Crop mode: the photo being cropped and the draft, or null (edit mode, or the layer is gone). */
function cropTarget(): { layer: Layer; draft: CropRect } | null {
  const { project, crop } = useEditor.getState();
  const layer = project && crop ? layerOf(project, crop.layerId) : null;
  return layer && crop && layer.kind.type === "image" ? { layer, draft: crop.draft } : null;
}

export function SlideCanvas({ sources }: { sources: PreviewSources }) {
  const project = useEditor((s) => s.project);
  const selectedId = useEditor((s) => s.selectedId);

  const boxRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<Konva.Layer>(null);
  const active = useRef<Interaction | null>(null);
  const guides = useRef<SnapGuide[]>([]);
  /** Event time the last pinch began: a finger left over from it is not a tap. */
  const pinchStamp = useRef(-Infinity);
  /** The last tap, for double taps; cleared once one is used. */
  const lastTap = useRef<TapStamp | null>(null);
  const issues = useSeamIssues();
  const box = useElementSize(boxRef);
  const [accent] = useState(
    () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#4c8dff",
  );

  const projectId = project?.id;
  const aspect = project?.aspect;
  const slideCount = project?.slideCount ?? 0;

  useEffect(() => {
    if (projectId && aspect && slideCount > 0 && box.width > 0 && box.height > 0) {
      useView.getState().setFrame(box, aspect, slideCount, projectId);
    }
  }, [box, aspect, slideCount, projectId]);

  // A view change is a redraw, not a render.
  useEffect(() => {
    const apply = (v: View | null) => {
      if (v) sources.pxPerWorld = v.scale * window.devicePixelRatio;
      layerRef.current?.batchDraw();
    };
    apply(useView.getState().view);
    return useView.subscribe((s, prev) => {
      if (s.view !== prev.view || s.box !== prev.box) apply(s.view);
    });
  }, [sources]);

  // A crop draft (crop mode) is a redraw too: the shapes read it from the store.
  useEffect(
    () =>
      useEditor.subscribe((s, prev) => {
        if (s.crop !== prev.crop) layerRef.current?.batchDraw();
      }),
    [],
  );

  useEffect(() => {
    sources.onLoad = () => layerRef.current?.batchDraw();
    return () => {
      sources.onLoad = () => {};
    };
  }, [sources]);

  // ---- gestures -------------------------------------------------------------
  // Everything below reads the stores with getState(): the handlers outlive renders.

  const local = (clientX: number, clientY: number): Point => {
    const r = boxRef.current!.getBoundingClientRect();
    return [clientX - r.left, clientY - r.top];
  };

  const redraw = () => layerRef.current?.batchDraw();

  /** End the interaction: "end" commits, "cancel" reverts, "interrupt" hands over to a pinch. */
  const finish = (it: Interaction, how: "end" | "cancel" | "interrupt", flick: -1 | 0 | 1 = 0) => {
    active.current = null;
    const ed = useEditor.getState();
    const vs = useView.getState();
    switch (it.kind) {
      case "moveLayer":
      case "scaleLayer":
      case "rotateLayer":
      case "pinchLayer": {
        guides.current = [];
        if (how === "cancel") {
          ed.cancelGesture();
        } else {
          // Text grows instead of re-wrapping: part of the same undo step.
          if (it.kind === "scaleLayer" || it.kind === "pinchLayer") {
            ed.liveEdit((p) => withTextScaleBaked(p, it.id, it.t0));
          }
          const kind = ed.project && layerOf(ed.project, it.id)?.kind.type;
          ed.endGesture(gestureLabel(GESTURE[it.kind], kind || "image"));
        }
        redraw();
        break;
      }
      case "panView":
        if (how !== "interrupt") vs.settle(how === "end" ? flick : 0, it.startSlide);
        break;
      case "zoomView":
        if (how !== "interrupt") vs.settle();
        break;
      case "panCrop":
      case "zoomCrop": {
        // Cancel puts the draft back as the gesture found it; "end" keeps it (Done records it).
        const crop = ed.crop;
        if (how === "cancel" && crop?.layerId === it.layer.id) ed.setCropDraft(it.crop0);
        redraw();
        break;
      }
      case "wheel":
        if (how !== "interrupt") {
          const step = Math.abs(it.travel) >= WHEEL_STEP_PX ? (it.travel > 0 ? 1 : -1) : 0;
          vs.settle(step, it.startSlide);
        }
        break;
    }
  };

  const tap = (p: Point, time: number) => {
    const { project: pr, selectedId: sel, select, mode, setMode } = useEditor.getState();
    const { view: v, box: b } = useView.getState();
    if (!pr || !v || !b) return;
    const t = editableTransform(pr, sel);
    const selLayer = layerOf(pr, sel);
    const w = screenToWorld(v, ...p);
    const top = hitLayer(pr.layers, ...w);
    const stamp: TapStamp = { time, at: p };
    const doubleTap = isDoubleTap(lastTap.current, stamp);
    lastTap.current = doubleTap ? null : stamp;
    const cropping = mode === "crop";
    const selectedHit = !!t && containsPoint(t, ...w);
    const route = routeTap({
      cropping,
      badge: cropping ? null : hitBadge(seamBadges(seamIssuesOf(pr), pr.layers, v, b, boundsOf), ...p),
      handle: t && !cropping ? hitHandle(selectionHandles(t, v), ...p) : null,
      selectedTextHit: selectedHit && selLayer?.kind.type === "text",
      selectedImageHit: selectedHit && selLayer?.kind.type === "image" && !isBackgroundLayer(selLayer),
      topHit: top?.id ?? null,
      topHitIsText: top?.kind.type === "text",
      selectedId: sel,
      doubleTap,
    });
    if (route.id !== sel) select(route.id);
    if (route.kind === "fixSeam") moveSelectedOffSeam();
    else if (route.kind === "editText") editSelectedText();
    else if (route.kind === "crop") setMode("crop", route.id);
  };

  const startDrag = (start: Point): Interaction | null => {
    const ed = useEditor.getState();
    const vs = useView.getState();
    const v = vs.view;
    if (!ed.project || !v) return null;
    vs.stop();
    const cropping = ed.mode === "crop";
    const t0 = cropping ? null : editableTransform(ed.project, ed.selectedId);
    const route = routeDrag({
      cropping,
      handle: t0 ? hitHandle(selectionHandles(t0, v), ...start) : null,
      onSelected: !!t0 && containsPoint(t0, ...screenToWorld(v, ...start)),
    });
    if (route === "panCrop") {
      const c = cropTarget();
      // The view stays put in crop mode: with no photo to pan, the drag does nothing.
      return c ? { kind: "panCrop", layer: c.layer, crop0: c.draft, view0: v } : null;
    }
    if (route === "panView" || !t0 || !ed.selectedId) return { kind: "panView", view0: v, startSlide: vs.currentSlide };
    ed.beginGesture();
    return { kind: route, id: ed.selectedId, t0, view0: v, start, centre: worldToScreen(v, t0.cx, t0.cy) };
  };

  const updateDrag = (it: Interaction, start: Point, now: Point) => {
    const { box: b, aspect: a, slideCount: n } = useView.getState();
    switch (it.kind) {
      case "panView": {
        if (!b || !a) return;
        const v = { ...it.view0, tx: it.view0.tx + now[0] - start[0], ty: it.view0.ty + now[1] - start[1] };
        useView.getState().setView(clampView(v, b, a, n, PAN_SLACK_PX));
        return;
      }
      case "moveLayer": {
        const pr = useEditor.getState().project;
        if (!pr) return;
        const s = it.view0.scale;
        const r = moveLayer(it.t0, (now[0] - start[0]) / s, (now[1] - start[1]) / s, pr.aspect, pr.slideCount, s);
        guides.current = r.guides;
        scheduleTransform(it.id, r.transform);
        return;
      }
      case "scaleLayer":
        scheduleTransform(it.id, scaleLayer(it.t0, it.centre, it.start, now, it.view0.scale));
        return;
      case "rotateLayer":
        scheduleTransform(it.id, rotateLayer(it.t0, it.centre, it.start, now));
        return;
      case "panCrop":
        useEditor.getState().setCropDraft(cropDrag(it.layer, it.crop0, it.view0, start, now));
        return;
    }
  };

  const startPinch = (o: Point): Interaction | null => {
    const ed = useEditor.getState();
    const vs = useView.getState();
    const v = vs.view;
    if (!ed.project || !v) return null;
    vs.stop();
    const w = screenToWorld(v, ...o);
    const cropping = ed.mode === "crop";
    const sel = editableTransform(ed.project, ed.selectedId);
    const route = routePinch({
      cropping,
      selectedId: ed.selectedId,
      selectedHit: !!sel && containsPoint(sel, ...w),
      topHit: hitLayer(ed.project.layers, ...w)?.id ?? null,
    });
    if (route.kind === "zoomCrop") {
      const c = cropTarget();
      return c ? { kind: "zoomCrop", layer: c.layer, crop0: c.draft, view0: v, o0: o } : null;
    }
    const t0 = route.kind === "transformLayer" ? editableTransform(ed.project, route.id) : null;
    if (route.kind === "zoomView" || !t0) return { kind: "zoomView", view0: v, o0: o };
    if (route.id !== ed.selectedId) ed.select(route.id);
    ed.beginGesture();
    return { kind: "pinchLayer", id: route.id, t0, view0: v, o0: w };
  };

  const updatePinch = (it: Interaction, o: Point, k: number, da: number) => {
    if (it.kind === "zoomCrop") {
      // Zoom about where the pinch started, then follow its centre.
      const zoomed = cropPinch(it.layer, it.crop0, it.view0, it.o0, k);
      useEditor.getState().setCropDraft(cropDrag(it.layer, zoomed, it.view0, it.o0, o));
    } else if (it.kind === "pinchLayer") {
      const w = screenToWorld(it.view0, ...o);
      scheduleTransform(it.id, pinchLayer(it.t0, it.o0, w, k, da, it.view0.scale));
    } else if (it.kind === "zoomView") {
      const { box: b, aspect: a, slideCount: n } = useView.getState();
      if (!b || !a || !(k > 0)) return;
      const fit = fitSlide(b, a, 0).scale;
      const scale = Math.min(fit * MAX_ZOOM, Math.max(fit, it.view0.scale * k));
      const r = scale / it.view0.scale;
      // Zoom about where the pinch started, then follow its centre.
      const v = {
        scale,
        tx: o[0] - (it.o0[0] - it.view0.tx) * r,
        ty: o[1] - (it.o0[1] - it.view0.ty) * r,
      };
      useView.getState().setView(clampView(v, b, a, n, PAN_SLACK_PX));
    }
  };

  useGesture(
    {
      onDrag: (st) => {
        const { first, last, tap: isTap, initial, xy, event, memo, cancel, canceled, velocity, direction } = st;
        if (isTap) {
          if (!active.current && pinchStamp.current < st.startTime) tap(local(...xy), st.timeStamp);
          return;
        }
        let it = memo as Interaction | null | undefined;
        const start = local(...initial);
        if (first) {
          // A pinch owns the canvas until every finger is up.
          if (active.current) {
            cancel();
            return null;
          }
          it = startDrag(start);
          active.current = it;
        }
        if (!it || it !== active.current) return it;
        if (last) {
          finish(it, canceled || isCancelEvent(event) ? "cancel" : "end", flickOf(velocity[0] * direction[0]));
          return it;
        }
        updateDrag(it, start, local(...xy));
        redraw();
        return it;
      },
      onPinch: ({ first, last, origin, movement: [k, da], event, memo, canceled, timeStamp }) => {
        let it = memo as Interaction | null | undefined;
        if (first) {
          pinchStamp.current = timeStamp;
          // The second finger landed during a drag: keep what it did, then pinch.
          if (active.current) finish(active.current, "interrupt");
          it = startPinch(local(...origin));
          active.current = it;
        }
        if (!it || it !== active.current) return it;
        if (last) {
          finish(it, canceled || isCancelEvent(event) ? "cancel" : "end");
          return it;
        }
        updatePinch(it, local(...origin), k, da);
        return it;
      },
      // Desktop: the wheel pans (ctrl+wheel is a trackpad pinch: onPinch).
      onWheel: ({ first, last, delta: [dx, dy], event }) => {
        // Crop mode keeps the view still.
        if (event.ctrlKey || useEditor.getState().mode === "crop") return;
        const vs = useView.getState();
        if (first && !active.current) {
          vs.stop();
          active.current = { kind: "wheel", startSlide: vs.currentSlide, travel: 0 };
        }
        const it = active.current;
        if (it?.kind !== "wheel") return;
        if (last) {
          finish(it, "end");
          return;
        }
        const { view: v, box: b, aspect: a, slideCount: n } = vs;
        if (!v || !b || !a) return;
        // While the panorama fits vertically, a plain mouse wheel scrolls along it.
        const fitsVertically = slideSize(a)[1] * v.scale <= b.height;
        const along = fitsVertically ? dx + dy : dx;
        it.travel += along;
        const next = { ...v, tx: v.tx - along, ty: fitsVertically ? v.ty : v.ty - dy };
        vs.setView(clampView(next, b, a, n, PAN_SLACK_PX));
      },
    },
    {
      target: boxRef,
      enabled: !!project,
      eventOptions: { passive: false },
      drag: { filterTaps: true },
    },
  );

  // The app going to the background mid-gesture, or the editor closing, must
  // not leave a half-made undo step behind.
  useEffect(() => {
    const onHidden = () => {
      if (document.hidden && active.current) finish(active.current, "cancel");
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      if (active.current) finish(active.current, "cancel");
    };
    // Once per mount: `finish` only touches refs and stores.
  }, []);

  const [slideW, slideH] = aspect ? slideSize(aspect) : [0, 0];
  const selectedLayer = project ? layerOf(project, selectedId) : null;

  return (
    <div className="slide-canvas" ref={boxRef}>
      {project && box.width > 0 && box.height > 0 && (
        <Stage className="slide-canvas-stage" width={box.width} height={box.height} listening={false}>
          <KLayer ref={layerRef} listening={false}>
            <Shape
              listening={false}
              perfectDrawEnabled={false}
              sceneFunc={(ctx) => {
                const v = useView.getState().view;
                if (v) drawBackground(ctx._context, project.background, slideW * slideCount, slideH, viewMatrix(v));
              }}
            />
            {project.layers.map((l) => (
              <ViewLayerShape key={l.id} layer={l} sources={sources} />
            ))}
            <Shape
              listening={false}
              perfectDrawEnabled={false}
              sceneFunc={(ctx) => {
                const { view: v, box: b } = useView.getState();
                if (!v || !b) return;
                drawOverlay(ctx._context, v, b, {
                  slideW,
                  slideH,
                  slideCount,
                  selected: selectedLayer && !selectedLayer.hidden ? selectedLayer.transform : null,
                  selectedLocked: !!selectedLayer?.locked,
                  guides: guides.current,
                  issues,
                  layers: project.layers,
                  accent,
                  cropping: cropOverlayLayer(),
                  sources,
                });
              }}
            />
          </KLayer>
        </Stage>
      )}
    </div>
  );
}

/** Phase 0 name, kept while other screens still import it. */
export const Canvas = SlideCanvas;
