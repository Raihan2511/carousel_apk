// The Layers sheet: every layer, top first, with visibility, lock, reorder,
// duplicate and delete (lane L4). Mounted once by EditorScreen; shows
// nothing until opened.
//
// A row tap selects its layer and brings its slide on screen (not for a
// hidden layer). Reorder: hold the grip and drag; the other rows make room
// and the drop is one "Reorder layers" step. Near the top or bottom of the
// list it scrolls. Arrow keys on the grip move a row one place.
//
// Thumbnails go through draw.ts like the canvas, at their own scale via
// `PreviewSources.forScale`, and are redrawn when a bitmap loads. A hidden
// layer's thumbnail is drawn too (`thumbLayer`), in its dimmed row.

import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";

import { layerWorldBounds } from "../../core/geometry";
import type { Layer } from "../../core/types";
import { IconButton } from "../../ui/IconButton";
import { Sheet } from "../../ui/Sheet";
import { drawLayer } from "../draw";
import { layerTitle } from "../layerOps";
import type { PreviewSources } from "../previewSources";
import { useEditor } from "../store";
import {
  closeLayersSheet,
  deleteLayerById,
  dropRow,
  duplicateLayerById,
  isRowSelectable,
  reorderLayer,
  rowShift,
  rowsTopFirst,
  selectLayerFromSheet,
  thumbLayer,
  thumbMatrix,
  toggleLayerHidden,
  toggleLayerLocked,
  useLayersSheet,
} from "./layersTool";
import "./LayersSheet.css";

export interface LayersSheetProps {
  /** For the row thumbnails (drawn with `drawLayer`). */
  sources: PreviewSources;
}

/** Thumbnail side, CSS px. */
const THUMB_PX = 40;
/** A held row scrolls the list when the finger is this close to its edge (CSS px). */
const SCROLL_EDGE_PX = 48;
/** Fastest auto-scroll, CSS px per frame. */
const SCROLL_STEP_PX = 10;

function Thumb({ layer, sources, tick }: { layer: Layer; sources: PreviewSources; tick: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const px = Math.round(THUMB_PX * (window.devicePixelRatio || 1));
    if (canvas.width !== px || canvas.height !== px) canvas.width = canvas.height = px;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, px, px);
    const m = thumbMatrix(layerWorldBounds(layer.transform), px);
    // Hidden layers too: the row is dimmed, the picture still tells them apart.
    drawLayer(ctx, thumbLayer(layer), sources.forScale(m[0]), m);
  }, [layer, sources, tick]);
  return <canvas ref={ref} className="layer-thumb" aria-hidden="true" />;
}

/** The row being dragged: picked up at row `from`, held over `to`, `dy` px from where it was. */
interface Drag {
  id: string;
  from: number;
  to: number;
  dy: number;
  pitch: number;
}

/** What the pointer handlers keep between events (no re-render). */
interface Held {
  pointerId: number;
  startY: number;
  lastY: number;
  startScroll: number;
  body: HTMLElement | null;
  count: number;
  frame: number;
}

export function LayersSheet({ sources }: LayersSheetProps) {
  const open = useLayersSheet((s) => s.open);
  const project = useEditor((s) => s.project);
  const selectedId = useEditor((s) => s.selectedId);
  const [tick, setTick] = useState(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  const held = useRef<Held | null>(null);
  // The drag as last placed, ahead of the render that shows it: a drop may
  // arrive before React has rendered the last move.
  const dragRef = useRef<Drag | null>(null);
  const place = (d: Drag | null) => {
    dragRef.current = d;
    setDrag(d);
  };

  const visible = open && project !== null;
  useEffect(() => (visible ? sources.addLoadListener(() => setTick((t) => t + 1)) : undefined), [visible, sources]);
  // A sheet closed mid-drag (Android back) drops the drag: its rows are gone.
  useEffect(
    () => () => {
      if (held.current?.frame) cancelAnimationFrame(held.current.frame);
      held.current = null;
      place(null);
    },
    [visible],
  );

  const rows = project ? rowsTopFirst(project) : [];

  /** Re-place the held row after the finger or the list moved. */
  const follow = () => {
    const h = held.current;
    const d = dragRef.current;
    if (!h || !d) return;
    const dy = h.lastY - h.startY + (h.body ? h.body.scrollTop - h.startScroll : 0);
    place({ ...d, dy, to: dropRow(d.from, dy, d.pitch, h.count) });
  };

  /** While the finger rests near the list's top or bottom edge, scroll it. */
  const autoScroll = () => {
    const h = held.current;
    if (!h) return;
    h.frame = 0;
    if (!h.body) return;
    const r = h.body.getBoundingClientRect();
    const up = SCROLL_EDGE_PX - (h.lastY - r.top);
    const down = SCROLL_EDGE_PX - (r.bottom - h.lastY);
    const step = up > 0 ? -Math.min(1, up / SCROLL_EDGE_PX) : down > 0 ? Math.min(1, down / SCROLL_EDGE_PX) : 0;
    if (step === 0) return;
    const before = h.body.scrollTop;
    h.body.scrollTop += step * SCROLL_STEP_PX;
    if (h.body.scrollTop === before) return;
    follow();
    h.frame = requestAnimationFrame(autoScroll);
  };

  const onGripDown = (e: PointerEvent<HTMLButtonElement>, id: string, row: number) => {
    if (held.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    const li = e.currentTarget.closest("li");
    if (!li) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const body = li.closest<HTMLElement>(".sheet-body");
    held.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      lastY: e.clientY,
      startScroll: body?.scrollTop ?? 0,
      body,
      count: rows.length,
      frame: 0,
    };
    place({ id, from: row, to: row, dy: 0, pitch: li.offsetHeight });
  };

  const onGripMove = (e: PointerEvent<HTMLButtonElement>) => {
    const h = held.current;
    if (!h || e.pointerId !== h.pointerId) return;
    h.lastY = e.clientY;
    follow();
    if (!h.frame) h.frame = requestAnimationFrame(autoScroll);
  };

  const endDrag = (e: PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const h = held.current;
    if (!h || e.pointerId !== h.pointerId) return;
    if (h.frame) cancelAnimationFrame(h.frame);
    held.current = null;
    const d = dragRef.current;
    place(null);
    if (commit && d && d.to !== d.from) reorderLayer(d.id, d.to);
  };

  const onGripKey = (e: KeyboardEvent<HTMLButtonElement>, id: string, row: number) => {
    const to = e.key === "ArrowUp" ? row - 1 : e.key === "ArrowDown" ? row + 1 : null;
    if (to === null) return;
    e.preventDefault();
    if (to >= 0 && to < rows.length) reorderLayer(id, to);
  };

  return (
    <Sheet open={visible} onClose={closeLayersSheet} title="Layers" className="layers-sheet">
      {rows.length === 0 ? (
        <p className="layers-empty">No layers yet. Add photos or text.</p>
      ) : (
        <ul className={drag ? "layers-list dragging" : "layers-list"} aria-label="Layers, top first">
          {rows.map((l, row) => {
            const title = layerTitle(l);
            const selectable = isRowSelectable(l);
            const lifted = drag?.id === l.id;
            const shift = drag ? (lifted ? drag.dy : rowShift(row, drag.from, drag.to, drag.pitch)) : 0;
            const classes = [
              "layer-row",
              l.id === selectedId && "selected",
              l.hidden && "is-hidden",
              lifted && "lifted",
            ].filter(Boolean);
            return (
              <li
                key={l.id}
                className={classes.join(" ")}
                style={shift ? { transform: `translateY(${shift}px)` } : undefined}
              >
                <IconButton
                  icon="grip"
                  label={`Reorder ${title}`}
                  className="layer-grip"
                  onPointerDown={(e) => onGripDown(e, l.id, row)}
                  onPointerMove={onGripMove}
                  onPointerUp={(e) => endDrag(e, true)}
                  onPointerCancel={(e) => endDrag(e, false)}
                  onLostPointerCapture={(e) => endDrag(e, false)}
                  onKeyDown={(e) => onGripKey(e, l.id, row)}
                />
                <button
                  type="button"
                  className="layer-select"
                  disabled={!selectable}
                  aria-current={l.id === selectedId || undefined}
                  onClick={() => selectLayerFromSheet(l.id)}
                >
                  <Thumb layer={l} sources={sources} tick={tick} />
                  <span className="layer-title">{title}</span>
                </button>
                <IconButton
                  icon={l.hidden ? "eyeOff" : "eye"}
                  label={l.hidden ? "Show layer" : "Hide layer"}
                  onClick={() => toggleLayerHidden(l.id)}
                />
                <IconButton
                  icon={l.locked ? "lock" : "unlock"}
                  label={l.locked ? "Unlock layer" : "Lock layer"}
                  className={l.locked ? "layer-locked" : undefined}
                  onClick={() => toggleLayerLocked(l.id)}
                />
                <IconButton icon="duplicate" label="Duplicate" onClick={() => duplicateLayerById(l.id)} />
                <IconButton
                  icon="trash"
                  label="Delete"
                  tone="danger"
                  disabled={l.locked}
                  onClick={() => deleteLayerById(l.id)}
                />
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}
