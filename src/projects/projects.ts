// The Projects screen's state and flows: the list (newest first), the
// thumbnails, open / new from the list, and delete with a 5 s Undo.
//
// Delete is delayed in the UI only (plan D1): the card disappears at once and
// the files are removed when the Undo runs out, when the app goes to the
// background, on another delete, or before a project is opened. Nothing is
// written before that, so a kill inside the 5 s keeps the project.

import { convertFileSrc } from "@tauri-apps/api/core";
import { create } from "zustand";

import { reportError } from "../app/errors";
import * as session from "../app/session";
import * as ipc from "../core/ipc";
import type { Aspect, Project, ProjectSummary } from "../core/types";
import type { PreviewSources } from "../editor/previewSources";
import { useEditor } from "../editor/store";

export const DELETE_UNDO_MS = 5000;

export interface ProjectsState {
  /** Newest first; null until the first list arrives. */
  summaries: ProjectSummary[] | null;
  /** Deleted on screen but still on disk while Undo is offered. */
  pendingDelete: ProjectSummary | null;
  /** By `thumbKey`: a URL, or null if it could not be made (placeholder). */
  thumbs: Record<string, string | null>;
}

export const useProjects = create<ProjectsState>()(() => ({ summaries: null, pendingDelete: null, thumbs: {} }));

/** The cards to show: every project but the one waiting to be deleted. */
export function visibleSummaries(
  summaries: ProjectSummary[] | null,
  pendingDelete: ProjectSummary | null,
): ProjectSummary[] | null {
  return summaries && pendingDelete ? summaries.filter((p) => p.id !== pendingDelete.id) : summaries;
}

/** A saved edit changes `modifiedMs`, and with it the thumbnail. */
export const thumbKey = (p: ProjectSummary) => `${p.id}_${p.modifiedMs}`;

export async function refreshProjects() {
  try {
    useProjects.setState({ summaries: await ipc.listProjectSummaries() });
  } catch (e) {
    useEditor.getState().patch({ error: reportError("Listing projects", e) });
    useProjects.setState((s) => ({ summaries: s.summaries ?? [] }));
  }
}

// ---- delete with Undo -------------------------------------------------------

let deleteTimer: ReturnType<typeof setTimeout> | undefined;

/** Stop offering Undo for the pending delete and take it off the list. */
function takePending(): ProjectSummary | null {
  clearTimeout(deleteTimer);
  deleteTimer = undefined;
  const p = useProjects.getState().pendingDelete;
  if (p) {
    useProjects.setState((s) => ({ pendingDelete: null, summaries: s.summaries?.filter((x) => x.id !== p.id) ?? null }));
  }
  return p;
}

async function removeFromDisk(p: ProjectSummary) {
  // Failed: the error is shown; list again so the card comes back.
  if (!(await session.deleteProject(p.id))) await refreshProjects();
}

/**
 * Hide `p` and offer Undo for `DELETE_UNDO_MS`. A delete still waiting is
 * carried out first. Resolves once that earlier one is on disk.
 */
export function deleteWithUndo(p: ProjectSummary): Promise<void> {
  const previous = takePending();
  useProjects.setState({ pendingDelete: p });
  deleteTimer = setTimeout(() => void commitPendingDelete(), DELETE_UNDO_MS);
  return previous ? removeFromDisk(previous) : Promise.resolve();
}

/** Put the pending delete's card back; nothing was removed. */
export function undoDelete() {
  clearTimeout(deleteTimer);
  deleteTimer = undefined;
  useProjects.setState({ pendingDelete: null });
}

/** Carry out the pending delete now (no-op if there is none). */
export function commitPendingDelete(): Promise<void> {
  const p = takePending();
  return p ? removeFromDisk(p) : Promise.resolve();
}

/** Commit the pending delete when the app goes to the background. Returns a stop function. */
export function installPendingDeletes(): () => void {
  const onVisibility = () => {
    if (document.visibilityState === "hidden") void commitPendingDelete();
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => document.removeEventListener("visibilitychange", onVisibility);
}

// ---- open, new, rename, duplicate ---------------------------------------------

export async function openFromList(id: string, sources: PreviewSources) {
  await commitPendingDelete();
  await session.openProject(id, sources);
}

export async function createFromList(aspect: Aspect, slideCount: number, sources: PreviewSources) {
  await commitPendingDelete();
  await session.createProject(aspect, slideCount, sources);
}

/** `session.createFromDraft`, after a delete still waiting for Undo. */
export async function createFromDraft(draft: Project): Promise<boolean> {
  await commitPendingDelete();
  return session.createFromDraft(draft);
}

/** True if renamed (the list is refreshed); false if it failed (the error is shown). */
export async function rename(id: string, name: string): Promise<boolean> {
  const done = (await session.renameProject(id, name)) !== null;
  if (done) await refreshProjects();
  return done;
}

export async function duplicate(id: string) {
  if (await session.duplicateProject(id)) await refreshProjects();
}

// ---- thumbnails ----------------------------------------------------------------

/** Bumped to stop a running `loadThumbnails`. */
let thumbsRun = 0;

/**
 * Fetch the missing thumbnails of `list`, one at a time in list order (each
 * may render a slide). A newer call or `stopThumbnails` ends this one.
 */
export async function loadThumbnails(list: ProjectSummary[]) {
  const run = ++thumbsRun;
  for (const p of list) {
    if (run !== thumbsRun) return;
    const key = thumbKey(p);
    if (p.damaged || key in useProjects.getState().thumbs) continue;
    let url: string | null = null;
    try {
      url = convertFileSrc(await ipc.projectThumbnail(p.id));
    } catch (e) {
      console.warn("CarouselStudio thumbnail failed", p.id, e);
    }
    useProjects.setState((s) => ({ thumbs: { ...s.thumbs, [key]: url } }));
  }
}

export function stopThumbnails() {
  thumbsRun++;
}
