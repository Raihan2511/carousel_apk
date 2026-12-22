// Editor ⇄ IPC boundary tests for the Phase 0 code review findings
// (docs/PHASE0_CODE_REVIEW.md): #1 failed autosave, #3 stale export,
// #5 partial import. The Tauri bridge is replaced by an in-memory fake
// backend; the geometry is the real core through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportBatch, ImportedAsset, Project } from "../core/types";

const backend = vi.hoisted(() => {
  const b = {
    calls: [] as string[],
    failSave: false,
    saved: [] as unknown[],
    exportGate: null as null | Promise<void>,
    importResult: null as unknown,
    picked: [] as { path: string; mime: string }[],
    nextId: 1,
    reset() {
      b.calls = [];
      b.failSave = false;
      b.saved = [];
      b.exportGate = null;
      b.importResult = null;
      b.picked = [];
      b.nextId = 1;
    },
  };
  return b;
});

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => p,
  invoke: async (cmd: string, args: Record<string, unknown>) => {
    backend.calls.push(cmd);
    switch (cmd) {
      case "save_project":
        if (backend.failSave) throw "No space left on device (os error 28)";
        backend.saved.push(structuredClone(args.project));
        return null;
      case "new_project":
        return emptyProject(`p${backend.nextId++}`, args.aspect as Project["aspect"], args.slideCount as number);
      case "open_project":
      case "close_project":
        return null;
      case "export_project":
        if (backend.exportGate) await backend.exportGate;
        return { files: ["/cache/exports/a_01.jpg", "/cache/exports/a_02.jpg"], perSlideMs: [1, 1], totalMs: 2, cachePeakBytes: 0, cacheBudgetBytes: 1 };
      case "pick_images":
        return backend.picked;
      case "import_files":
        return backend.importResult;
      default:
        throw `unexpected command ${cmd}`;
    }
  },
}));

function emptyProject(id: string, aspect: Project["aspect"] = "portrait4x5", slideCount = 3): Project {
  return { schemaVersion: 1, id, name: id, aspect, slideCount, background: { r: 255, g: 255, b: 255, a: 255 }, layers: [] };
}

function asset(n: number): ImportedAsset {
  return {
    asset: n.toString(16).padStart(64, "0"),
    format: "jpeg",
    width: 4000,
    height: 3000,
    proxyPath: `/cache/proxies/${n}.jpg`,
    thumbPath: `/cache/proxies/${n}_256.jpg`,
    deduplicated: false,
    decodeMs: 1,
    totalMs: 2,
  };
}

const fakeSources = () => ({ registerAssets: vi.fn() }) as never;

// Fresh modules per test: autosave and the store keep module-level state.
async function load() {
  vi.resetModules();
  const geometry = await import("../core/geometry");
  geometry.initGeometrySync(readFileSync(fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))));
  const store = await import("./store");
  const autosave = await import("./autosave");
  const actions = await import("./actions");
  const s = () => store.useEditor.getState();
  s().loadProject(emptyProject("p0"));
  autosave.markSaved();
  return { store, autosave, actions, s };
}

beforeEach(() => backend.reset());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("finding #1: a failed autosave never drops the draft", () => {
  it("New keeps the current project open and unsaved edits in memory when the save fails", async () => {
    const { actions, autosave, s } = await load();
    actions.addText();
    backend.failSave = true;

    await actions.newProject(3);

    expect(s().project?.id).toBe("p0");
    expect(s().project?.layers).toHaveLength(1);
    expect(backend.calls).not.toContain("close_project");
    expect(backend.calls).not.toContain("new_project");
    expect(s().error).toMatch(/Autosave failed/);
    expect(autosave.hasUnsavedEdits()).toBe(true);

    // Once storage is back, the same edit is what gets saved.
    backend.failSave = false;
    await autosave.flushAutosave();
    expect(autosave.hasUnsavedEdits()).toBe(false);
    expect((backend.saved.at(-1) as Project).layers).toHaveLength(1);
    expect(s().error).toBeNull();
  });

  it("schedules a retry after a failure, which saves without a new edit", async () => {
    vi.useFakeTimers();
    const { actions, autosave } = await load();
    actions.addText();
    backend.failSave = true;
    await expect(autosave.flushAutosave()).rejects.toBeInstanceOf(autosave.AutosaveError);

    backend.failSave = false;
    await vi.advanceTimersByTimeAsync(autosave.RETRY_MS + 10);
    expect(autosave.hasUnsavedEdits()).toBe(false);
    expect(backend.saved).toHaveLength(1);
  });

  it("going to the background does not close the session when the save fails", async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("document", doc);
    const { actions, autosave } = await load();
    const stop = autosave.startAutosave();
    actions.addText();
    backend.failSave = true;

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(backend.calls).toContain("save_project"));
    await new Promise((r) => setTimeout(r, 20));
    expect(backend.calls).not.toContain("close_project");

    // A good save on the next background closes it normally.
    backend.failSave = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(backend.calls).toContain("close_project"));
    stop();
  });
});

describe("finding #3: Save and Share only ever send the current canvas", () => {
  it("an edit after export forgets the export", async () => {
    const { actions, s } = await load();
    await actions.exportNow();
    expect(s().exportResult?.files).toHaveLength(2);

    actions.addText();
    expect(s().exportResult).toBeNull();
    expect(s().galleryUris).toBeNull();
  });

  it("an export overtaken by an edit is discarded", async () => {
    const { actions, s } = await load();
    let release!: () => void;
    backend.exportGate = new Promise((r) => (release = r));
    const exporting = actions.exportNow();
    await vi.waitFor(() => expect(backend.calls).toContain("export_project"));

    actions.addText(); // edit while the core renders
    release();
    await exporting;

    expect(s().exportResult).toBeNull();
    expect(s().error).toMatch(/changed while exporting/);
  });
});

describe("finding #5: one bad photo does not cancel the others", () => {
  it("adds layers for the imported photos and names the failed one", async () => {
    const { actions, s } = await load();
    backend.picked = ["a.jpg", "broken.jpg", "c.jpg"].map((n) => ({ path: `/cache/picked/${n}`, mime: "image/jpeg" }));
    backend.importResult = {
      imported: [asset(1), asset(3)],
      failed: [{ index: 1, name: "broken.jpg", error: "decode: corrupt JPEG data" }],
    } satisfies ImportBatch;

    await actions.importPhotos(fakeSources());

    expect(s().project?.layers.map((l) => (l.kind.type === "image" ? l.kind.asset : ""))).toEqual([
      asset(1).asset,
      asset(3).asset,
    ]);
    expect(s().error).toMatch(/1 of 3 photos could not be imported \(broken\.jpg\)/);
  });
});
