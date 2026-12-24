// Export, Save to gallery and Share. Each runs one IPC flow from docs/IPC.md
// and reports progress and errors through the store.
//
// Save and Share only ever send the current canvas (review finding #3): any
// edit clears `exportResult`, an export overtaken by an edit is dropped, and
// Export done goes back to the editor once its export is gone.

import { goBack, navigate, useNav } from "../app/nav";
import { run } from "../app/run";
import * as ipc from "../core/ipc";
import { flushAutosave } from "../editor/autosave";
import { useEditor } from "../editor/store";

const state = () => useEditor.getState();

export function exportNow() {
  return run("Exporting…", async () => {
    if (!state().project) return;
    await flushAutosave();
    state().patch({ exportResult: null, galleryUris: null });
    // Snapshot the project and its revision together, after the save.
    const project = state().project;
    const seq = state().editSeq;
    if (!project) return;
    const result = await ipc.exportProject(project);
    // An edit made while exporting means these files no longer match the canvas.
    if (state().editSeq !== seq || state().project?.id !== project.id) {
      state().patch({ error: "The project changed while exporting. Export again to share the latest version." });
      return;
    }
    state().patch({ exportResult: result });
  });
}

/** Export, then show the Export done screen if the export is still current. */
export async function exportAndShow() {
  await exportNow();
  const { project, exportResult } = state();
  if (project && exportResult) await navigate({ name: "export", projectId: project.id });
}

export function saveToGallery() {
  return run("Saving to gallery…", async () => {
    const files = state().exportResult?.files;
    if (!files?.length) return;
    state().patch({ galleryUris: await ipc.saveToGallery(files) });
  });
}

export function share() {
  return run("Sharing…", async () => {
    const files = state().exportResult?.files;
    if (!files?.length) return;
    await ipc.shareSlides(files);
  });
}

/**
 * While Export done (or the reel made from it) is shown, an export that is cleared (an edit, undo, a
 * reload) sends it back to the editor, one screen at a time: it must never offer Save or Share for
 * files that no longer match the canvas. Returns a stop function.
 */
export function installStaleExportGuard(): () => void {
  /** The screen a back is on its way from (it lands as an async popstate): do not send a second. */
  let returning: string | null = null;
  const check = () => {
    const { name } = useNav.getState().screen;
    if (name !== "export" && name !== "reel") {
      returning = null;
      return;
    }
    if (returning === name || state().exportResult) return;
    returning = name;
    goBack();
  };
  const unsubNav = useNav.subscribe(check);
  const unsubEditor = useEditor.subscribe((s, prev) => {
    if (s.exportResult !== prev.exportResult) check();
  });
  check();
  return () => {
    unsubNav();
    unsubEditor();
  };
}
