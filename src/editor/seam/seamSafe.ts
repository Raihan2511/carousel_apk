// Seam Safe v1 (plan B6; lane L2): text whose box crosses a seam or the
// canvas edge, the one-tap fix, and the gate before export. Signatures are
// frozen: the selection bar, the toolbar and the canvas call them.
//
// The issues come from the core (`text_cut_issues` via wasm), once per
// project object: every caller of `useSeamIssues` and the actions share it.
// A locked layer cannot move (B2), so its issue is kept (it still exports
// cut) but its fix is dropped here: no badge, button or Fix all moves it.
// A fix that moves one text onto another slide takes the view there too, so
// the text does not seem to vanish.

import { create } from "zustand";

import { textCutIssues } from "../../core/geometry";
import type { LayerCuts, Nudge, Project } from "../../core/types";
import { exportAndShow } from "../../export/actions";
import { layerSlide } from "../layerOps";
import { useEditor } from "../store";
import { useView } from "../view";

/** The export gate ("N texts sit on a cut"). */
export const useSeamSafeSheet = create<{ open: boolean }>()(() => ({ open: false }));

export function closeSeamSafeSheet(): void {
  useSeamSafeSheet.setState({ open: false });
}

/** One array for "no issues", so callers memoising on it do not re-run. */
const NO_ISSUES: LayerCuts[] = [];

/** Projects are replaced, never mutated: one core call per project object. */
const issuesCache = new WeakMap<Project, LayerCuts[]>();

/** The Seam Safe issues of `project`, bottom first; locked layers have no fix. */
export function seamIssuesOf(project: Project | null): LayerCuts[] {
  if (!project) return NO_ISSUES;
  let issues = issuesCache.get(project);
  if (!issues) {
    const locked = new Set(project.layers.filter((l) => l.locked).map((l) => l.id));
    const found = textCutIssues(project).map((i) => (i.fix && locked.has(i.layerId) ? { ...i, fix: null } : i));
    issues = found.length > 0 ? found : NO_ISSUES;
    issuesCache.set(project, issues);
  }
  return issues;
}

/** Visible text layers that cross a cut, bottom first (`text_cut_issues`), for the open project. */
export function useSeamIssues(): LayerCuts[] {
  return seamIssuesOf(useEditor((s) => s.project));
}

/** `p` with each layer in `fixes` moved by its nudge; `p` itself if there is nothing to move. */
function applyFixes(p: Project, fixes: ReadonlyMap<string, Nudge>): Project {
  if (fixes.size === 0) return p;
  const layers = p.layers.map((l) => {
    const n = fixes.get(l.id);
    return n ? { ...l, transform: { ...l.transform, cx: l.transform.cx + n.dx, cy: l.transform.cy + n.dy } } : l;
  });
  return { ...p, layers };
}

/** The fixes of `p`'s issues, by layer id (only those that have one, and only `ids` if given). */
function fixesOf(p: Project, ids?: ReadonlySet<string>): Map<string, Nudge> {
  const fixes = new Map<string, Nudge>();
  for (const i of seamIssuesOf(p)) if (i.fix && (!ids || ids.has(i.layerId))) fixes.set(i.layerId, i.fix);
  return fixes;
}

/**
 * After a fix landed on `before`: if it moved exactly one layer, and that
 * layer is now on a slide other than the one on screen, go to that slide.
 * Nothing when the edit moved nothing or is still waiting for a gesture.
 */
function followMovedLayer(before: Project | null): void {
  const after = useEditor.getState().project;
  if (!before || !after || after === before) return;
  const was = new Map(before.layers.map((l) => [l.id, l.transform]));
  const moved = after.layers.filter((l) => was.has(l.id) && was.get(l.id) !== l.transform);
  if (moved.length !== 1) return;
  const view = useView.getState();
  const slide = layerSlide(after, moved[0]);
  if (slide !== view.currentSlide) view.goToSlide(slide);
}

/** Move the selected text off the cut it crosses: one undo step ("Move text off seam"). */
export function moveSelectedOffSeam(): void {
  const { project, selectedId, applyEdit } = useEditor.getState();
  if (!selectedId) return;
  // Worked out from the project the edit lands on (it waits for a gesture to end).
  applyEdit("Move text off seam", (p) => applyFixes(p, fixesOf(p, new Set([selectedId]))));
  followMovedLayer(project);
}

/** Apply every available fix: one undo step. */
export function fixAllSeamIssues(): void {
  const { project, applyEdit } = useEditor.getState();
  applyEdit("Fix seams", (p) => applyFixes(p, fixesOf(p)));
  followMovedLayer(project);
}

/**
 * The gate's "Fix all": fix what can be fixed, then export if no text is
 * left on a cut. Otherwise the sheet stays open with what is left (text too
 * big for a slide, or locked), for "Export anyway" or cancel.
 */
export async function fixAllAndExport(): Promise<void> {
  fixAllSeamIssues();
  if (seamIssuesOf(useEditor.getState().project).length > 0) return;
  closeSeamSafeSheet();
  await exportAndShow();
}

/** The gate's "Export anyway". */
export async function exportAnyway(): Promise<void> {
  closeSeamSafeSheet();
  await exportAndShow();
}

/** Toolbar "Export": ask first if any text sits on a cut, else export. */
export async function exportWithSeamCheck(): Promise<void> {
  const { project } = useEditor.getState();
  if (!project) return;
  if (seamIssuesOf(project).length > 0) {
    useSeamSafeSheet.setState({ open: true });
    return;
  }
  await exportAndShow();
}
