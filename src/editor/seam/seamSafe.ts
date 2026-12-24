// Seam Safe (plan B6; lane L2; on ink since Slice C, P10; faces since Phase
// 3, Slice F): text whose ink crosses a seam or the canvas edge, photos with a
// face on a seam (`faces.ts`), the one-tap fix, and the gate before export. Signatures are frozen: the selection bar, the toolbar and the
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
import type { FaceFix, Layer, Nudge, Project, SeamIssue, TextInk } from "../../core/types";
import { exportAndShow } from "../../export/actions";
import { layerSlide } from "../layerOps";
import { useEditor } from "../store";
import { useView } from "../view";
import { faceIssuesOf, facesSettled, requestFaces, useFacesVersion } from "./faces";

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
const NO_ISSUES: SeamIssue[] = [];

/** Projects are replaced, never mutated: one core call per project object and ink and faces version. */
const issuesCache = new WeakMap<Project, { version: string; issues: SeamIssue[] }>();

/** The Seam Safe issues of `project`, bottom first; locked layers have no fix. */
export function seamIssuesOf(project: Project | null): SeamIssue[] {
  if (!project) return NO_ISSUES;
  const version = `${useInkVersion.getState().version}/${useFacesVersion.getState().version}`;
  const cached = issuesCache.get(project);
  if (cached && cached.version === version) return cached.issues;
  const locked = new Set(project.layers.filter((l) => l.locked).map((l) => l.id));
  const order = new Map(project.layers.map((l, i) => [l.id, i]));
  const found = [...textCutIssuesInk(project, inkOf(project)), ...faceIssuesOf(project)]
    .sort((a, b) => order.get(a.layerId)! - order.get(b.layerId)!)
    .map((i): SeamIssue => (i.fix && locked.has(i.layerId) ? { ...i, fix: null } : i));
  const issues = found.length > 0 ? found : NO_ISSUES;
  issuesCache.set(project, { version, issues });
  return issues;
}

/**
 * Visible text layers that cross a cut and photos with a face on one, bottom
 * first, for the open project. Asks the core for the ink of new or changed
 * texts and the faces of new photos once no gesture is active, and renders
 * again when they land.
 */
export function useSeamIssues(): SeamIssue[] {
  const project = useEditor((s) => s.project);
  const gestureActive = useEditor((s) => s.gestureActive);
  useInkVersion((s) => s.version);
  useFacesVersion((s) => s.version);
  useEffect(() => {
    if (!project || gestureActive) return;
    requestInk(project);
    requestFaces(project);
  }, [project, gestureActive]);
  return seamIssuesOf(project);
}

type Fix = Nudge | FaceFix;

/** `p` with each layer in `fixes` moved, and its photo cropped, as its fix says; `p` itself if there are none. */
function applyFixes(p: Project, fixes: ReadonlyMap<string, Fix>): Project {
  if (fixes.size === 0) return p;
  const layers = p.layers.map((l) => {
    const n = fixes.get(l.id);
    if (!n) return l;
    const kind = "crop" in n && l.kind.type === "image" ? { ...l.kind, crop: n.crop } : l.kind;
    return { ...l, kind, transform: { ...l.transform, cx: l.transform.cx + n.dx, cy: l.transform.cy + n.dy } };
  });
  return { ...p, layers };
}

/** The fixes of `p`'s issues, by layer id (only those that have one, and only `ids` if given). */
function fixesOf(p: Project, ids?: ReadonlySet<string>): Map<string, Fix> {
  const fixes = new Map<string, Fix>();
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

/** Move the selected text, or the face in the selected photo, off its cut: one undo step. */
export function moveSelectedOffSeam(): void {
  const { project, selectedId, applyEdit } = useEditor.getState();
  if (!selectedId) return;
  // Worked out from the project the edit lands on (it waits for a gesture to end).
  const what = project?.layers.find((l) => l.id === selectedId)?.kind.type === "image" ? "face" : "text";
  applyEdit(`Move ${what} off seam`, (p) => applyFixes(p, fixesOf(p, new Set([selectedId]))));
  followMovedLayer(project);
}

/** Apply every available fix: one undo step. */
export function fixAllSeamIssues(): void {
  const { project, applyEdit } = useEditor.getState();
  applyEdit("Fix seams", (p) => applyFixes(p, fixesOf(p)));
  followMovedLayer(project);
}

/**
 * The gate's "Fix all": fix what can be fixed, then export if nothing is
 * left on a cut. Otherwise the sheet stays open with what is left (too big
 * for a slide, or locked), for "Export anyway" or cancel.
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
 * Toolbar "Export": ask first if any text or face sits on a cut, else export.
 * Waits up to `INK_WAIT_MS` for texts still being measured (any not measured
 * by then are checked on their box) and photos still being looked at.
 */
export async function exportWithSeamCheck(): Promise<void> {
  const before = useEditor.getState().project;
  if (!before) return;
  const photos = before.layers.flatMap((l) => (l.kind.type === "image" ? [l.kind.asset] : []));
  await Promise.all([inkSettled(before), facesSettled(photos, INK_WAIT_MS)]);
  const project = useEditor.getState().project;
  if (!project) return;
  if (seamIssuesOf(project).length > 0) {
    useSeamSafeSheet.setState({ open: true });
    return;
  }
  await exportAndShow();
}
