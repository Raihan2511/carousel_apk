// Autosave (plan §5, P0-11): 1 s after the last edit, but never more than 1 s
// after the first unsaved one, so a long drag still loses at most ~1 s when the
// app is killed. Going to the background saves at once and closes the session
// (`.session` marks an unclean shutdown); coming back reopens it.
// Every call goes through one queue so two writes never overlap.
//
// A failed save is never treated as saved: `flushAutosave` rejects, a retry is
// scheduled, and callers that would drop the in-memory project (New, going to
// the background) stop instead, so the edit survives until a save succeeds.
// The failure is shown in plain words (errors.ts), the raw text only logged.

import { AutosaveError, reportError, saveFailureWords } from "../app/errors";
import { closeProject, openProject, saveProject } from "../core/ipc";
import { useEditor } from "./store";

// Defined in errors.ts so that it imports nothing of the editor (no cycle).
export { AutosaveError };

const DEBOUNCE_MS = 1000;
const MAX_WAIT_MS = 1000;
/** After a failed save, try again this long after it (and on every new edit). */
export const RETRY_MS = 3000;

let queue: Promise<unknown> = Promise.resolve();
let savedSeq = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let firstUnsavedAt = 0;
/** The error line a failed save put up, so the next good save can take it down. */
let failureShown: string | null = null;

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * Save now if anything changed since the last save. Rejects with
 * `AutosaveError` if the save fails; the edits stay in memory and a retry is
 * scheduled.
 */
export function flushAutosave(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  firstUnsavedAt = 0;
  return enqueue(async () => {
    const { project, editSeq } = useEditor.getState();
    if (!project || editSeq === savedSeq) return;
    const t0 = performance.now();
    try {
      await saveProject(project);
    } catch (e) {
      console.error("CarouselStudio Autosave failed:", e);
      const message = saveFailureWords(e);
      failureShown = message;
      useEditor.getState().patch({ error: message });
      clearTimeout(timer);
      timer = setTimeout(autosaveInBackground, RETRY_MS);
      throw new AutosaveError(message);
    }
    savedSeq = editSeq;
    const s = useEditor.getState();
    // A save that works again clears its own earlier failure.
    const clear = failureShown !== null && s.error === failureShown;
    failureShown = null;
    s.patch({ lastSaveMs: Math.round(performance.now() - t0), ...(clear ? { error: null } : {}) });
  });
}

/** True if the in-memory project has edits not yet on disk. */
export function hasUnsavedEdits(): boolean {
  return useEditor.getState().editSeq !== savedSeq;
}

/** Timer entry point: a failure is already shown and retried. */
function autosaveInBackground() {
  flushAutosave().catch(() => undefined);
}

/** Mark the current state as saved (after open/new: it is on disk already). */
export function markSaved() {
  savedSeq = useEditor.getState().editSeq;
}

export function closeSession(id: string): Promise<void> {
  return enqueue(() => closeProject(id).then(() => undefined));
}

export function openSession(id: string): Promise<void> {
  return enqueue(() => openProject(id).then(() => undefined));
}

/** Start watching edits and visibility. Returns a stop function. */
export function startAutosave(): () => void {
  const unsub = useEditor.subscribe((s, prev) => {
    if (s.editSeq === prev.editSeq) return;
    const now = performance.now();
    if (!firstUnsavedAt) firstUnsavedAt = now;
    const wait = Math.min(DEBOUNCE_MS, Math.max(0, firstUnsavedAt + MAX_WAIT_MS - now));
    clearTimeout(timer);
    timer = setTimeout(autosaveInBackground, wait);
  });

  const onVisibility = () => {
    const id = useEditor.getState().project?.id;
    if (!id) return;
    const fail = (doing: string) => (e: unknown) => {
      const words = reportError(doing, e);
      if (words !== null) useEditor.getState().patch({ error: words });
    };
    if (document.visibilityState === "hidden") {
      // Close the session (clean shutdown) only once the edits are on disk.
      // If the save fails, `.session` stays, so a kill now is recovered as
      // an unclean shutdown from the last good save, and the retry continues.
      void flushAutosave()
        .then(() => closeSession(id))
        .catch((e) => {
          if (!(e instanceof AutosaveError)) fail("Closing the project")(e);
        });
    } else {
      void openSession(id).catch(fail("Reopening the project"));
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  return () => {
    unsub();
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
