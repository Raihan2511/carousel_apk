// Export ⇄ IPC boundary tests for review finding #3 (docs/PHASE0_CODE_REVIEW.md):
// Save and Share only ever send the current canvas. The Tauri bridge is the
// in-memory fake in src/test/fakeBackend.ts; the geometry is the real core
// through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { backend, emptyProject, fakeTauriCore } from "../test/fakeBackend";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);

// Fresh modules per test: autosave and the store keep module-level state.
async function load() {
  vi.resetModules();
  const geometry = await import("../core/geometry");
  geometry.initGeometrySync(readFileSync(fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))));
  const store = await import("../editor/store");
  const autosave = await import("../editor/autosave");
  const editor = await import("../editor/actions");
  const exporting = await import("./actions");
  const s = () => store.useEditor.getState();
  s().loadProject(emptyProject("p0"));
  autosave.markSaved();
  return { store, editor, exporting, s };
}

beforeEach(() => backend.reset());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("finding #3: Save and Share only ever send the current canvas", () => {
  it("an edit after export forgets the export", async () => {
    const { editor, exporting, s } = await load();
    await exporting.exportNow();
    expect(s().exportResult?.files).toHaveLength(2);

    editor.addText();
    expect(s().exportResult).toBeNull();
    expect(s().galleryUris).toBeNull();
  });

  it("an export overtaken by an edit is discarded", async () => {
    const { editor, exporting, s } = await load();
    let release!: () => void;
    backend.exportGate = new Promise((r) => (release = r));
    const running = exporting.exportNow();
    await vi.waitFor(() => expect(backend.calls).toContain("export_project"));

    editor.addText(); // edit while the core renders
    release();
    await running;

    expect(s().exportResult).toBeNull();
    expect(s().error).toMatch(/changed while exporting/);
  });

  it("undo and redo forget the export too", async () => {
    const { editor, exporting, s } = await load();
    editor.addText();
    await exporting.exportNow();
    expect(s().exportResult).not.toBeNull();

    s().undo();
    expect(s().exportResult).toBeNull();

    await exporting.exportNow();
    s().redo();
    expect(s().exportResult).toBeNull();
    expect(s().galleryUris).toBeNull();
  });
});

describe("finding #3 on Export done: an edit sends it back to the editor", () => {
  /** Just enough of `window` + `history` for nav.ts: entries, a position, async popstate. */
  function fakeWindow() {
    const win = Object.assign(new EventTarget(), {
      entries: [null] as unknown[],
      index: 0,
      history: {} as Pick<History, "pushState" | "replaceState" | "back" | "go">,
    });
    const pop = () => win.dispatchEvent(Object.assign(new Event("popstate"), { state: win.entries[win.index] }));
    win.history = {
      pushState(state: unknown) {
        win.entries = [...win.entries.slice(0, win.index + 1), state];
        win.index += 1;
      },
      replaceState(state: unknown) {
        win.entries[win.index] = state;
      },
      go(delta = 0) {
        const to = Math.max(0, Math.min(win.entries.length - 1, win.index + delta));
        if (to === win.index) return;
        win.index = to;
        setTimeout(pop, 0);
      },
      back() {
        win.history.go(-1);
      },
    };
    return win;
  }

  it("an edit while Export done is shown goes back to the editor, once", async () => {
    const win = fakeWindow();
    vi.stubGlobal("window", win);
    const { editor, exporting, s } = await load();
    const nav = await import("../app/nav");
    nav.installNav({ name: "editor", projectId: "p0" });
    const stop = exporting.installStaleExportGuard();

    await exporting.exportAndShow();
    expect(nav.useNav.getState().screen).toEqual({ name: "export", projectId: "p0" });

    editor.addText();
    s().undo(); // a second clear must not send a second back
    await vi.waitFor(() => expect(nav.useNav.getState().screen).toEqual({ name: "editor", projectId: "p0" }));
    await new Promise((r) => setTimeout(r, 10));
    expect(nav.useNav.getState().screen).toEqual({ name: "editor", projectId: "p0" });
    expect(win.index).toBe(1);
    stop();
  });

  it("an edit while the reel screen is shown goes back through Export done to the editor", async () => {
    const win = fakeWindow();
    vi.stubGlobal("window", win);
    const { editor, exporting } = await load();
    const nav = await import("../app/nav");
    nav.installNav({ name: "editor", projectId: "p0" });
    const stop = exporting.installStaleExportGuard();
    await exporting.exportAndShow();
    await nav.navigate({ name: "reel", projectId: "p0" });

    editor.addText();
    await vi.waitFor(() => expect(nav.useNav.getState().screen).toEqual({ name: "editor", projectId: "p0" }));
    await new Promise((r) => setTimeout(r, 10));
    expect(win.index).toBe(1);
    stop();
  });
});
