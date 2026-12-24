// Which project the editor has open: startup, New, Open, leaving the editor,
// and the Projects screen's rename / duplicate / delete. Each runs one IPC
// flow from docs/IPC.md and reports progress and errors through the store.
//
// A failed autosave never drops work (review finding #1): every flow that
// would replace or close the open project saves it first and stops if that
// fails.
//
// Startup (plan D1): reopen the project the editor had open when the app
// stopped (`LAST_OPEN_KEY`, cleared only by a deliberate leave), else the
// newest project left with an unclean shutdown, else show Projects.

import * as ipc from "../core/ipc";
import type { Aspect, OpenedProject, Project, ProjectSummary, Recovery } from "../core/types";
import {
  AutosaveError,
  closeSession,
  flushAutosave,
  hasUnsavedEdits,
  markSaved,
  openSession,
} from "../editor/autosave";
import type { PreviewSources } from "../editor/previewSources";
import { adoptContent } from "../templates/build";
import { flushScheduledTransforms, useEditor } from "../editor/store";
import { reportError, UserError } from "./errors";
import { navigate, projectOf, type Screen, setLeaveGuard, useNav } from "./nav";
import { run } from "./run";

/** localStorage key: id of the project the editor shows, until the user leaves it on purpose. */
export const LAST_OPEN_KEY = "carouselStudio.lastOpen";

const RESTORED = "Restored your last edit";

const state = () => useEditor.getState();

function recoveryBanner(recovery: Recovery | null): string | null {
  if (!recovery) return null;
  return recovery.kind === "fromBackup"
    ? `Restored your last edit from the backup (damaged file kept as ${recovery.keptAs})`
    : RESTORED;
}

/** Put an opened project in the editor, its proxies registered first. */
async function show(opened: OpenedProject, sources: PreviewSources) {
  // Resolve proxies from the core, not from what this WebView remembers.
  const assetIds = [
    ...new Set(opened.project.layers.flatMap((l) => (l.kind.type === "image" ? [l.kind.asset] : []))),
  ];
  if (assetIds.length > 0) sources.registerAssets(await ipc.proxyInfo(assetIds));
  state().loadProject(opened.project);
}

/** Show the editor for the project just loaded; a relaunch reopens it from now on. */
async function enterEditor(id: string) {
  localStorage.setItem(LAST_OPEN_KEY, id);
  // From Templates or Photo dump the editor takes their place: Back goes to Projects, not to a finished choice.
  const replace = ["templates", "dump"].includes(useNav.getState().screen.name);
  if (!(await navigate({ name: "editor", projectId: id }, { replace }))) {
    console.warn("CarouselStudio could not show the editor for", id);
  }
}

/** Save the open project and close its session; rejects (and keeps it open) if the save fails. */
async function closeCurrent() {
  const old = state().project?.id;
  // Rejects if the current edits cannot be saved: then the current project
  // stays open and nothing is replaced (review finding #1).
  await flushAutosave();
  if (old) await closeSession(old);
}

/**
 * Open `id` at startup. False if it cannot be opened; nothing is left open
 * then and the reason is logged.
 */
async function reopen(id: string, sources: PreviewSources, fallbackBanner: string | null): Promise<boolean> {
  let opened: OpenedProject;
  try {
    opened = await ipc.openProject(id);
  } catch (e) {
    console.warn("CarouselStudio reopen failed", id, e);
    return false;
  }
  try {
    await show(opened, sources);
  } catch (e) {
    console.warn("CarouselStudio reopen failed", id, e);
    // `open_project` wrote `.session`; nothing is open, so take it back.
    await ipc.closeProject(id).catch(() => undefined);
    return false;
  }
  state().patch({ banner: recoveryBanner(opened.recovery) ?? fallbackBanner });
  markSaved();
  await enterEditor(id);
  return true;
}

let starting: Promise<void> | null = null;

/**
 * Reopen the last project, or an unclean one, or stay on Projects. Runs once
 * per page load (React StrictMode mounts effects twice in development: both
 * get the same promise). Expects `installNav` to have run.
 */
export function startup(sources: PreviewSources): Promise<void> {
  starting ??= run("Starting…", async () => {
    const [gc, device] = await Promise.all([
      // Housekeeping only: a failed sweep must not keep the user's work closed.
      ipc.gcSweep().catch((e: unknown) => {
        console.warn("CarouselStudio gc failed", e);
        return null;
      }),
      ipc.deviceInfo().catch(() => null),
    ]);
    console.info("CarouselStudio gc", gc);
    state().patch({ device });

    const last = localStorage.getItem(LAST_OPEN_KEY);
    if (last) {
      if (await reopen(last, sources, null)) return;
      localStorage.removeItem(LAST_OPEN_KEY);
    }

    const summaries = await ipc.listProjectSummaries();
    const unclean = summaries.filter((s) => s.uncleanShutdown && !s.damaged);
    for (const s of unclean) {
      if (await reopen(s.id, sources, RESTORED)) {
        // Older `.session` files are left from earlier kills; nothing has
        // them open, and left alone they would be reopened on every start.
        for (const other of unclean) {
          if (other.id !== s.id) await ipc.closeProject(other.id).catch(() => undefined);
        }
        return;
      }
    }
    // Nothing to reopen: Projects (the screen `installNav` started on).
  });
  return starting;
}

/** Open project `id` in the editor, after saving and closing the current one. */
export function openProject(id: string, sources: PreviewSources) {
  return run("Opening…", async () => {
    await closeCurrent();
    const opened = await ipc.openProject(id);
    await show(opened, sources);
    state().patch({ banner: recoveryBanner(opened.recovery), importLog: [], importBatchMs: null });
    markSaved();
    await enterEditor(id);
  });
}

/**
 * Make an empty project and open it in the editor, after saving and closing
 * the current one. `_sources` is unused for now: a new project has no photos
 * to register.
 */
export function createProject(aspect: Aspect, slideCount: number, _sources: PreviewSources) {
  return run("Creating…", async () => {
    await closeCurrent();
    const p = await ipc.newProject(aspect, slideCount);
    await openSession(p.id);
    state().loadProject(p);
    state().patch({ banner: null, importLog: [], importBatchMs: null });
    markSaved();
    await enterEditor(p.id);
  });
}

/**
 * Make a project with the content of `draft` (a built template or a Photo
 * dump arrangement; its photos are imported) and open it in the editor. It is
 * on disk before the editor shows. False if it failed (the error is shown).
 */
export async function createFromDraft(draft: Project): Promise<boolean> {
  let done = false;
  await run("Creating…", async () => {
    await closeCurrent();
    const made = await ipc.newProject(draft.aspect, draft.slideCount);
    const p = adoptContent(made, draft);
    try {
      await ipc.saveProject(p);
    } catch (e) {
      // Do not leave an empty project behind.
      await ipc.deleteProject(made.id).catch(() => undefined);
      throw e;
    }
    await openSession(p.id);
    state().loadProject(p);
    state().patch({ banner: null, importLog: [], importBatchMs: null });
    markSaved();
    await enterEditor(p.id);
    done = true;
  });
  return done;
}

/**
 * Save before the editor goes away. False if the save failed: the error is
 * already shown and a retry scheduled, so the caller should stay put.
 */
export async function leaveEditor(): Promise<boolean> {
  // The last frame of a drag may still be waiting for rAF.
  flushScheduledTransforms();
  try {
    await flushAutosave();
    return true;
  } catch (e) {
    if (e instanceof AutosaveError) return false;
    throw e;
  }
}

/**
 * Leave the editor on purpose: save, close the session, unload the project
 * and stop reopening it on launch. False if the save failed; the project then
 * stays open with its edits, and the error is already shown.
 */
export async function closeEditor(): Promise<boolean> {
  if (!(await leaveEditor())) return false;
  const id = state().project?.id;
  if (id) {
    try {
      await closeSession(id);
    } catch (e) {
      // The edits are on disk; a `.session` left behind only marks the
      // project as not closed cleanly. Not a reason to trap the user here.
      state().patch({ error: reportError("Closing the project", e) });
    }
    // An edit can land while the session closes (the last frame of a drag):
    // save it too, or stay.
    if (hasUnsavedEdits() && !(await leaveEditor())) {
      await openSession(id).catch(() => undefined);
      return false;
    }
  }
  state().unloadProject();
  state().patch({ banner: null, importLog: [], importBatchMs: null });
  localStorage.removeItem(LAST_OPEN_KEY);
  return true;
}

/**
 * The nav leave guard. Going to Projects closes the open project (refused
 * while a job runs or if the save fails); Editor and Export done only ever
 * show the project that is open.
 */
export async function leaveGuard(from: Screen, to: Screen): Promise<boolean> {
  const target = projectOf(to);
  if (target !== null) return state().project?.id === target;
  // Templates and Photo dump open from Projects only, with no project open.
  if (from.name === "projects") return true;
  if (projectOf(from) === null) return !state().busy;
  // An import or export still running would land on a closed project.
  if (state().busy) return false;
  return closeEditor();
}

/** Install `leaveGuard`. Returns a stop function. */
export function installLeaveGuard(): () => void {
  setLeaveGuard(leaveGuard);
  return () => setLeaveGuard(null);
}

// ---- Projects screen: only while no project is open ----------------------------

function requireNoOpenProject() {
  // The open project's file is the editor's: renaming or deleting it under
  // the autosave would be overwritten or recreated by the next save.
  if (state().project) throw new UserError("Close the open project first.");
}

/** Rename `id`; the new summary, or null if it failed (the error is shown). */
export async function renameProject(id: string, name: string): Promise<ProjectSummary | null> {
  let summary: ProjectSummary | null = null;
  await run("Renaming…", async () => {
    requireNoOpenProject();
    summary = await ipc.renameProject(id, name);
  });
  return summary;
}

/** Copy `id`; the copy's summary, or null if it failed (the error is shown). */
export async function duplicateProject(id: string): Promise<ProjectSummary | null> {
  let summary: ProjectSummary | null = null;
  await run("Duplicating…", async () => {
    requireNoOpenProject();
    summary = await ipc.duplicateProject(id);
  });
  return summary;
}

/** Delete `id` from disk now; false if it failed (the error is shown). */
export async function deleteProject(id: string): Promise<boolean> {
  let done = false;
  await run("Deleting…", async () => {
    requireNoOpenProject();
    await ipc.deleteProject(id);
    done = true;
  });
  return done;
}
