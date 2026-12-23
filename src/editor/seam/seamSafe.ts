// Seam Safe (plan B6; lane L2; on ink since Slice C, P10): text whose ink
// crosses a seam or the canvas edge, the one-tap fix, and the gate before
// export. Signatures are frozen: the selection bar, the toolbar and the
// canvas call them.
//
// The issues come from the core (`text_cut_issues_ink` via wasm), once per
// project object and ink update: every caller of `useSeamIssues` and the
// actions share it. A locked layer cannot move (B2), so its issue is kept (it
// still exports cut) but its fix is dropped here: no badge, button or Fix all
// moves it. A fix that moves one text onto another slide takes the view
// there too, so the text does not seem to vanish.
//
// Ink: wasm has no fonts, so the core measures each text (`measure_text`,
// per line, local box px) over IPC. The answer depends only on the text, its
// style and its box size, so it is cached by those and a move or a turn
// reuses it. A text not measured yet (or that the core could not measure) is
// checked on its box, as in Slice B: never less strict. Measuring waits for a
// gesture to end (a resize or typing would ask once per frame); when ink
// arrives the issues are worked out again. Export waits a moment for ink
// still on its way (`INK_WAIT_MS`), then checks what it has.

import { useEffect } from "react";
import { create } from "zustand";

import { reportError } from "../../app/errors";
import { textCutIssuesInk } from "../../core/geometry";
import { measureText } from "../../core/ipc";
import type { Layer, LayerCuts, Nudge, Project, TextInk } from "../../core/types";
import { exportAndShow } from "../../export/actions";
import { layerSlide } from "../layerOps";
import { useEditor } from "../store";
import { useView } from "../view";

/** The export gate ("N texts sit on a cut"). */
export const useSeamSafeSheet = create<{ open: boolean }>()(() => ({ open: false }));

export function closeSeamSafeSheet(): void {
  useSeamSafeSheet.setState({ open: false });
}

/** How long Export waits for text still being measured before it checks the boxes instead (ms). */
export const INK_WAIT_MS = 1500;
/** Measured texts kept; the oldest go first. */
const MAX_INK = 256;

/** Ink by `inkKey`, oldest first. */
const inkCache = new Map<string, TextInk>();
/** Measurements on their way, by `inkKey`; each settles (never rejects) once it has landed or failed. */
const inkPending = new Map<string, Promise<void>>();
/** Texts the core could not measure: checked on their box from then on. */
const inkFailed = new Set<string>();

/** Bumped whenever ink lands, so issues are worked out again and `useSeamIssues` callers render. */
const useInkVersion = create<{ version: number }>()(() => ({ version: 0 }));

/** What the ink depends on: the text and its style, and the box it is laid out in. */
const inkKey = (l: Layer) => JSON.stringify([l.kind, Math.abs(l.transform.width), Math.abs(l.transform.height)]);

/** Text Seam Safe checks: visible, with something to draw. */
const isCheckedText = (l: Layer) => l.kind.type === "text" && !l.hidden && l.kind.text.trim() !== "";

/**
 * Ask the core for the ink of every checked text of `project` it has not
 * measured (or failed to measure) yet. Returns the measurements still on
 * their way for those texts, new or not.
 */
function requestInk(project: Project): Promise<void>[] {
  const waits: Promise<void>[] = [];
  for (const l of project.layers) {
    if (!isCheckedText(l)) continue;
    const key = inkKey(l);
    if (inkCache.has(key) || inkFailed.has(key)) continue;
    let pending = inkPending.get(key);
    if (!pending) {
      pending = measureText(l).then(
        (ink) => {
          inkCache.set(key, ink);
          const oldest = inkCache.keys().next();
          if (inkCache.size > MAX_INK && !oldest.done) inkCache.delete(oldest.value);
          inkPending.delete(key);
          useInkVersion.setState((s) => ({ version: s.version + 1 }));
        },
        (e: unknown) => {
          // Nothing to tell the user: the box stands in for the ink.
          reportError("Measuring text", e);
          inkFailed.add(key);
          inkPending.delete(key);
        },
      );
      inkPending.set(key, pending);
    }
    waits.push(pending);
  }
  return waits;
}

/** The measured ink of `project`'s texts, by layer id (texts not measured are left out). */
function inkOf(project: Project): Record<string, TextInk> {
  const ink: Record<string, TextInk> = {};
  for (const l of project.layers) {
    const found = isCheckedText(l) ? inkCache.get(inkKey(l)) : undefined;
    if (found) ink[l.id] = found;
  }
  return ink;
}

/**
 * Resolves once every text of `project` has been measured (or failed), or
 * after `timeoutMs`, whichever is first.
 */
export async function inkSettled(project: Project, timeoutMs = INK_WAIT_MS): Promise<void> {
  const waits = requestInk(project);
  if (waits.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([Promise.all(waits), timeout]);
  clearTimeout(timer);
}

/** One array for "no issues", so callers memoising on it do not re-run. */
const NO_ISSUES: LayerCuts[] = [];

/** Projects are replaced, never mutated: one core call per project object and ink version. */
const issuesCache = new WeakMap<Project, { version: number; issues: LayerCuts[] }>();

/** The Seam Safe issues of `project`, bottom first; locked layers have no fix. */
export function seamIssuesOf(project: Project | null): LayerCuts[] {
  if (!project) return NO_ISSUES;
  const version = useInkVersion.getState().version;
  const cached = issuesCache.get(project);
  if (cached && cached.version === version) return cached.issues;
  const locked = new Set(project.layers.filter((l) => l.locked).map((l) => l.id));
  const found = textCutIssuesInk(project, inkOf(project)).map((i) =>
    i.fix && locked.has(i.layerId) ? { ...i, fix: null } : i,
  );
  const issues = found.length > 0 ? found : NO_ISSUES;
  issuesCache.set(project, { version, issues });
  return issues;
}

/**
 * Visible text layers that cross a cut, bottom first, for the open project.
 * Asks the core for the ink of new or changed texts once no gesture is
 * active, and renders again when it lands.
 */
export function useSeamIssues(): LayerCuts[] {
  const project = useEditor((s) => s.project);
  const gestureActive = useEditor((s) => s.gestureActive);
  useInkVersion((s) => s.version);
  useEffect(() => {
    if (project && !gestureActive) requestInk(project);
  }, [project, gestureActive]);
  return seamIssuesOf(project);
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

/**
 * Toolbar "Export": ask first if any text sits on a cut, else export. Waits
 * up to `INK_WAIT_MS` for texts still being measured; any not measured by
 * then are checked on their box.
 */
export async function exportWithSeamCheck(): Promise<void> {
  const before = useEditor.getState().project;
  if (!before) return;
  await inkSettled(before);
  const project = useEditor.getState().project;
  if (!project) return;
  if (seamIssuesOf(project).length > 0) {
    useSeamSafeSheet.setState({ open: true });
    return;
  }
  await exportAndShow();
}
