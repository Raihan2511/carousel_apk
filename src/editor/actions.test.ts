// Editor ⇄ IPC boundary tests for review finding #5 (docs/PHASE0_CODE_REVIEW.md):
// one bad photo does not cancel the others; and the selection bar's actions.
// The Tauri bridge is the in-memory fake in src/test/fakeBackend.ts; the
// geometry is the real core through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportBatch } from "../core/types";
import { asset, backend, emptyProject, fakeSources, fakeTauriCore } from "../test/fakeBackend";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);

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
  vi.restoreAllMocks();
});

describe("finding #5: one bad photo does not cancel the others", () => {
  it("adds layers for the imported photos and says in plain words how many failed", async () => {
    const { actions, s } = await load();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    backend.picked = ["a.jpg", "broken.jpg", "c.jpg"].map((n) => ({ path: `/cache/picked/${n}`, mime: "image/jpeg" }));
    const failed = [{ index: 1, name: "broken.jpg", error: "decode: corrupt JPEG data" }];
    backend.importResult = { imported: [asset(1), asset(3)], failed } satisfies ImportBatch;

    await actions.importPhotos(fakeSources());

    expect(s().project?.layers.map((l) => (l.kind.type === "image" ? l.kind.asset : ""))).toEqual([
      asset(1).asset,
      asset(3).asset,
    ]);
    // No picker copy names, no raw error text: those go to the log.
    expect(s().error).toBe("1 of 3 photos couldn't be added.");
    expect(log).toHaveBeenCalledWith(expect.any(String), failed);
  });

  it("a single failed photo reads as one", async () => {
    const { actions, s } = await load();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    backend.picked = [{ path: "/cache/picked/broken.jpg", mime: "image/jpeg" }];
    backend.importResult = {
      imported: [],
      failed: [{ index: 0, name: "broken.jpg", error: "decode: corrupt JPEG data" }],
    } satisfies ImportBatch;

    await actions.importPhotos(fakeSources());

    expect(s().error).toBe("The photo couldn't be added.");
    expect(s().project?.layers).toHaveLength(0);
    expect(s().canUndo).toBe(false);
  });

  it("the whole import is one undo step", async () => {
    const { actions, s } = await load();
    backend.picked = ["a.jpg", "c.jpg"].map((n) => ({ path: `/cache/picked/${n}`, mime: "image/jpeg" }));
    backend.importResult = { imported: [asset(1), asset(3)], failed: [] } satisfies ImportBatch;

    await actions.importPhotos(fakeSources());
    expect(s().undoLabel).toBe("Add 2 photos");

    s().undo();
    expect(s().project?.layers).toHaveLength(0);
    expect(s().canUndo).toBe(false);
  });

  it("places the photos from the given slide, wrapping round", async () => {
    const { actions, s } = await load();
    backend.picked = ["a.jpg", "b.jpg"].map((n) => ({ path: `/cache/picked/${n}`, mime: "image/jpeg" }));
    backend.importResult = { imported: [asset(1), asset(2)], failed: [] } satisfies ImportBatch;

    await actions.importPhotos(fakeSources(), 2);

    // 3 slides: the second photo wraps round to the first slide.
    const [first, second] = s().project!.layers.map((l) => l.transform.cx);
    expect(second).toBeLessThan(first);
    expect(first / second).toBeCloseTo(5);
    expect(s().undoLabel).toBe("Add 2 photos");
  });

  it("drops the photos if another project was opened meanwhile", async () => {
    const { actions, s } = await load();
    backend.picked = [{ path: "/cache/picked/a.jpg", mime: "image/jpeg" }];
    backend.handlers.import_files = () => {
      s().loadProject(emptyProject("p1"));
      return { imported: [asset(1)], failed: [] } satisfies ImportBatch;
    };

    await actions.importPhotos(fakeSources());

    expect(s().project?.id).toBe("p1");
    expect(s().project?.layers).toHaveLength(0);
  });
});

describe("selection bar", () => {
  async function withTwoPhotos() {
    const loaded = await load();
    backend.picked = ["a.jpg", "b.jpg"].map((n) => ({ path: `/cache/picked/${n}`, mime: "image/jpeg" }));
    backend.importResult = { imported: [asset(1), asset(2)], failed: [] } satisfies ImportBatch;
    await loaded.actions.importPhotos(fakeSources(), 0);
    return loaded;
  }
  const ids = (s: () => { project: { layers: { id: string }[] } | null }) => s().project!.layers.map((l) => l.id);

  it("duplicate selects the copy, just above the original, as one step", async () => {
    const { actions, s } = await withTwoPhotos();
    const [a, b] = ids(s);
    s().select(a);

    actions.duplicateSelected();

    const after = ids(s);
    expect(after).toHaveLength(3);
    expect(after[0]).toBe(a);
    expect(after[2]).toBe(b);
    expect(s().selectedId).toBe(after[1]);
    expect(s().undoLabel).toBe("Duplicate photo");
  });

  it("delete clears the selection, and undo brings the layer back", async () => {
    const { actions, s } = await withTwoPhotos();
    const [a, b] = ids(s);
    s().select(a);

    actions.deleteSelected();

    expect(ids(s)).toEqual([b]);
    expect(s().selectedId).toBeNull();
    expect(s().undoLabel).toBe("Delete photo");
    s().undo();
    expect(ids(s)).toEqual([a, b]);
  });

  it("restack moves one step, and at the end of the stack makes no step", async () => {
    const { actions, s } = await withTwoPhotos();
    const [a, b] = ids(s);
    s().select(b);

    actions.restackSelected("forward");
    expect(s().undoLabel).toBe("Add 2 photos");

    actions.restackSelected("backward");
    expect(ids(s)).toEqual([b, a]);
    expect(s().undoLabel).toBe("Send photo backward");
    expect(s().selectedId).toBe(b);
  });

  it("does nothing without a selection", async () => {
    const { actions, s } = await withTwoPhotos();
    const before = s().project;
    actions.deleteSelected();
    actions.duplicateSelected();
    actions.restackSelected("forward");
    expect(s().project).toBe(before);
  });
});
