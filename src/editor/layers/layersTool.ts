// The Layers sheet's state, the maths of its rows and what its buttons do.
// Every action is one named undo step through `applyEdit`. The entry points
// `openLayersSheet` and `toggleLockSelected` are frozen: the toolbar and the
// selection bar call them.
//
// Rows list the top of the stack first; the project stores it bottom first,
// so row `r` of `n` is stack index `n - 1 - r`.

import { create } from "zustand";

import type { Layer, Matrix, Project, Rect } from "../../core/types";
import { duplicateLayer, layerSlide, moveLayerTo, removeLayer, setLayerFlags } from "../layerOps";
import { newLayerId, useEditor } from "../store";
import { useView } from "../view";

export const useLayersSheet = create<{ open: boolean }>()(() => ({ open: false }));

const state = () => useEditor.getState();

/** Toolbar "Layers". */
export function openLayersSheet(): void {
  if (!state().project) return;
  useLayersSheet.setState({ open: true });
}

export function closeLayersSheet(): void {
  useLayersSheet.setState({ open: false });
}

// ---- rows (pure) --------------------------------------------------------------

/** The sheet's rows: the layers, top of the stack first. */
export function rowsTopFirst(p: Project): Layer[] {
  return [...p.layers].reverse();
}

/** Stack index (0 = bottom) of row `row` of `count`; also the row of a stack index. */
export function rowToStackIndex(count: number, row: number): number {
  return count - 1 - row;
}

/** A hidden layer's row cannot select it (plan B2); a locked one's can. */
export function isRowSelectable(l: Layer): boolean {
  return !l.hidden;
}

/**
 * Where a row picked up at `from` lands after moving `dy` px (rows `pitch` px
 * apart): the nearest row, clamped to the list.
 */
export function dropRow(from: number, dy: number, pitch: number, count: number): number {
  if (count < 1) return 0;
  const steps = pitch > 0 && Number.isFinite(dy) ? Math.round(dy / pitch) : 0;
  return Math.max(0, Math.min(count - 1, from + steps));
}

/**
 * How far (px) row `row` moves aside while the row picked up at `from` is
 * held over `to`: the rows in between shift one pitch towards `from`.
 */
export function rowShift(row: number, from: number, to: number, pitch: number): number {
  if (row === from) return 0;
  if (from < to && row > from && row <= to) return -pitch;
  if (to < from && row >= to && row < from) return pitch;
  return 0;
}

/**
 * What a row's thumbnail draws: the layer itself, shown even when hidden
 * (the row is dimmed instead), so hidden photos can be told apart. Only the
 * thumbnail does this; `drawLayer` skips hidden layers everywhere else.
 */
export function thumbLayer(l: Layer): Layer {
  return l.hidden ? { ...l, hidden: false } : l;
}

/** World → thumbnail px: `bounds` (a layer's world box) fitted and centred in a `size` square. */
export function thumbMatrix(bounds: Rect, size: number): Matrix {
  const s = size / Math.max(bounds.w, bounds.h, 1e-6);
  return [s, 0, 0, s, size / 2 - (bounds.x + bounds.w / 2) * s, size / 2 - (bounds.y + bounds.h / 2) * s];
}

// ---- actions (one undo step each) ---------------------------------------------

function findLayer(id: string): Layer | null {
  return state().project?.layers.find((l) => l.id === id) ?? null;
}

/** "photo", "text" or "shape": the noun in a step's name, as in the selection bar's. */
function noun(layer: Layer): string {
  return layer.kind.type === "image" ? "photo" : layer.kind.type;
}

/** Hide layer `id`, or show it. Hiding the selection deselects it (the store). */
export function toggleLayerHidden(id: string): void {
  const layer = findLayer(id);
  if (!layer) return;
  const hidden = !layer.hidden;
  state().applyEdit(hidden ? "Hide layer" : "Show layer", (p) => setLayerFlags(p, id, { hidden }));
}

/** Lock layer `id`, or unlock it. */
export function toggleLayerLocked(id: string): void {
  const layer = findLayer(id);
  if (!layer) return;
  const locked = !layer.locked;
  state().applyEdit(locked ? "Lock layer" : "Unlock layer", (p) => setLayerFlags(p, id, { locked }));
}

/** Lock the selected layer, or unlock it: one undo step. */
export function toggleLockSelected(): void {
  const { selectedId } = state();
  if (selectedId) toggleLayerLocked(selectedId);
}

/** Move layer `id` to row `toRow` (0 = top). Dropped where it was: no step. */
export function reorderLayer(id: string, toRow: number): void {
  state().applyEdit("Reorder layers", (p) => moveLayerTo(p, id, rowToStackIndex(p.layers.length, toRow)));
}

/** Copy layer `id` just above itself. If it was the selection, the copy takes it over. */
export function duplicateLayerById(id: string): void {
  const layer = findLayer(id);
  if (!layer) return;
  const wasSelected = state().selectedId === id;
  const copyId = newLayerId();
  state().applyEdit(`Duplicate ${noun(layer)}`, (p) => duplicateLayer(p, id, copyId));
  if (wasSelected && findLayer(copyId)) state().select(copyId);
}

/** Delete layer `id`, unless it is locked. A deleted selection is deselected (the store). */
export function deleteLayerById(id: string): void {
  const layer = findLayer(id);
  if (!layer || layer.locked) return;
  state().applyEdit(`Delete ${noun(layer)}`, (p) => removeLayer(p, id));
}

/** Row tap: select layer `id` and bring its slide on screen. Hidden: nothing. */
export function selectLayerFromSheet(id: string): void {
  const { project, select } = state();
  const layer = findLayer(id);
  if (!project || !layer || !isRowSelectable(layer)) return;
  select(id);
  useView.getState().goToSlide(layerSlide(project, layer));
}
