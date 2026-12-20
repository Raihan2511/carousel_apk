// Autosave (plan §5, P0-11): 1 s after the last edit, but never more than 1 s
// after the first unsaved one, so a long drag still loses at most ~1 s when the
// app is killed. Going to the background saves at once and closes the session
// (`.session` marks an unclean shutdown); coming back reopens it.
// Every call goes through one queue so two writes never overlap.

import { closeProject, errorMessage, openProject, saveProject } from "../core/ipc";
import { useEditor } from "./store";

const DEBOUNCE_MS = 1000;
const MAX_WAIT_MS = 1000;

let queue: Promise<unknown> = Promise.resolve();
let savedSeq = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let firstUnsavedAt = 0;

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

/** Save now if anything changed since the last save. */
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
      savedSeq = editSeq;
      useEditor.getState().patch({ lastSaveMs: Math.round(performance.now() - t0) });
    } catch (e) {
      useEditor.getState().patch({ error: `Autosave failed: ${errorMessage(e)}` });
    }
  });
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
    timer = setTimeout(() => void flushAutosave(), wait);
  });

  const onVisibility = () => {
    const id = useEditor.getState().project?.id;
    if (!id) return;
    const fail = (e: unknown) => useEditor.getState().patch({ error: errorMessage(e) });
    if (document.visibilityState === "hidden") {
      void flushAutosave()
        .then(() => closeSession(id))
        .catch(fail);
    } else {
      void openSession(id).catch(fail);
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  return () => {
    unsub();
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
