// Undo in the editor store (plan D2): named steps, one step per gesture
// (live rAF frames make none), undo/redo drive the autosave and forget the
// export, and history survives a reopen only if the project is unchanged.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExportResult, Layer, Project, Transform } from "../core/types";

const T0: Transform = { cx: 100, cy: 100, width: 50, height: 50, rotationDeg: 0, flipX: false, flipY: false };

function layer(id: string): Layer {
  return {
    id,
    kind: { type: "shape", shape: "rect", fill: { r: 0, g: 0, b: 0, a: 255 } },
    transform: { ...T0 },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
  };
}

function project(id: string, layers: Layer[] = []): Project {
  return {
    schemaVersion: 2,
    id,
    name: id,
    aspect: "portrait4x5",
    slideCount: 3,
    background: { r: 255, g: 255, b: 255, a: 255 },
    layers,
  };
}

const EXPORTED = { files: ["/x/a_01.jpg"] } as ExportResult;

// A controllable requestAnimationFrame: frames run only when the test says.
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
function runFrames() {
  const due = [...frames.values()];
  frames = new Map();
  for (const f of due) f(0);
}

// Fresh module per test: the history lives in module state.
async function load(initial = project("p0", [layer("a")])) {
  vi.resetModules();
  const store = await import("./store");
  const s = () => store.useEditor.getState();
  s().loadProject(initial);
  return { store, s };
}

const cx = (p: Project | null, id = "a") => p?.layers.find((l) => l.id === id)?.transform.cx;

beforeEach(() => {
  frames = new Map();
  nextFrame = 1;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => vi.unstubAllGlobals());

describe("applyEdit", () => {
  it("records a named step and bumps editSeq", async () => {
    const { s } = await load();
    const seq = s().editSeq;
    s().addLayers([layer("b")], "Add shape");
    expect(s().project?.layers).toHaveLength(2);
    expect(s().editSeq).toBe(seq + 1);
    expect(s()).toMatchObject({ canUndo: true, undoLabel: "Add shape", canRedo: false, redoLabel: null });
  });

  it("makes no step and no edit when fn returns the same project", async () => {
    const { s } = await load();
    const seq = s().editSeq;
    s().applyEdit("Nothing", (p) => p);
    s().addLayers([]);
    expect(s().canUndo).toBe(false);
    expect(s().editSeq).toBe(seq);
  });

  it("a new edit clears redo", async () => {
    const { s } = await load();
    s().addLayers([layer("b")], "Add b");
    s().undo();
    expect(s()).toMatchObject({ canRedo: true, redoLabel: "Add b" });
    s().addLayers([layer("c")], "Add c");
    expect(s()).toMatchObject({ canRedo: false, redoLabel: null, undoLabel: "Add c" });
  });
});

describe("gestures", () => {
  it("a gesture is one step, including a frame still waiting for rAF", async () => {
    const { store, s } = await load();
    const before = s().project;
    s().beginGesture();
    expect(s().gestureActive).toBe(true);
    store.scheduleTransform("a", { ...T0, cx: 110 });
    runFrames();
    store.scheduleTransform("a", { ...T0, cx: 120 });
    runFrames();
    expect(s().canUndo).toBe(false); // live frames make no steps
    store.scheduleTransform("a", { ...T0, cx: 130 }); // not drawn yet

    s().endGesture("Move photo");

    expect(cx(s().project)).toBe(130);
    expect(s()).toMatchObject({ gestureActive: false, canUndo: true, undoLabel: "Move photo" });
    runFrames(); // the flushed frame must not land twice
    s().undo();
    expect(s().project).toBe(before);
    expect(s().canUndo).toBe(false);
    s().redo();
    expect(cx(s().project)).toBe(130);
  });

  it("a gesture that changed nothing makes no step", async () => {
    const { store, s } = await load();
    s().beginGesture();
    s().endGesture("Tap");
    expect(s().canUndo).toBe(false);

    s().beginGesture();
    store.scheduleTransform("a", { ...T0, cx: 150 });
    runFrames();
    store.scheduleTransform("a", { ...T0 }); // back where it started
    s().endGesture("Move photo");
    expect(s().canUndo).toBe(false);
  });

  it("cancel puts the project back and records nothing", async () => {
    const { store, s } = await load();
    const before = s().project;
    s().beginGesture();
    store.scheduleTransform("a", { ...T0, cx: 150 });
    runFrames();
    store.scheduleTransform("a", { ...T0, cx: 160 });
    const seq = s().editSeq;

    s().cancelGesture();
    runFrames();

    expect(s().project).toBe(before);
    expect(s().editSeq).toBe(seq + 1); // the revert is saved too
    expect(s()).toMatchObject({ gestureActive: false, canUndo: false });
  });

  it("undo and redo wait while a gesture is active", async () => {
    const { store, s } = await load();
    s().addLayers([layer("b")], "Add b");
    s().beginGesture();
    store.scheduleTransform("a", { ...T0, cx: 150 });
    runFrames();

    s().undo();
    expect(s().project?.layers).toHaveLength(2);
    expect(cx(s().project)).toBe(150);

    s().endGesture("Move photo");
    s().undo();
    expect(cx(s().project)).toBe(100);
    s().undo();
    expect(s().project?.layers).toHaveLength(1);
  });

  it("an edit made during a gesture lands after it, as its own step", async () => {
    const { store, s } = await load();
    s().beginGesture();
    store.scheduleTransform("a", { ...T0, cx: 150 });
    s().addLayers([layer("b")], "Add b");
    expect(s().project?.layers).toHaveLength(1);

    s().endGesture("Move photo");

    expect(s().project?.layers.map((l) => l.id)).toEqual(["a", "b"]);
    expect(cx(s().project)).toBe(150);
    expect(s().undoLabel).toBe("Add b");
    s().undo();
    expect(s().undoLabel).toBe("Move photo");
  });
});

describe("liveEdit", () => {
  const rename = (name: string) => (p: Project) => ({ ...p, name });

  it("is ignored outside a gesture", async () => {
    const { s } = await load();
    const before = s().project;
    const seq = s().editSeq;
    s().liveEdit(rename("typed"));
    expect(s().project).toBe(before);
    expect(s().editSeq).toBe(seq);
  });

  it("lands live with no step of its own: the gesture is the one step", async () => {
    const { store, s } = await load();
    const before = s().project;
    s().patch({ exportResult: EXPORTED });
    s().beginGesture();
    store.scheduleTransform("a", { ...T0, cx: 140 }); // waiting for rAF: must not be lost
    const seq = s().editSeq;
    s().liveEdit((p) => {
      expect(cx(p)).toBe(140);
      return rename("H")(p);
    });
    s().liveEdit(rename("Hi"));
    expect(s().project?.name).toBe("Hi");
    expect(s().editSeq).toBeGreaterThan(seq);
    expect(s().exportResult).toBeNull();
    expect(s().canUndo).toBe(false);

    s().endGesture("Edit text");
    expect(s()).toMatchObject({ canUndo: true, undoLabel: "Edit text" });
    s().undo();
    expect(s().project).toBe(before);
  });

  it("is undone by cancelGesture, and a same-object result is no edit", async () => {
    const { s } = await load();
    const before = s().project;
    s().beginGesture();
    const seq = s().editSeq;
    s().liveEdit((p) => p);
    expect(s().editSeq).toBe(seq);
    s().liveEdit(rename("new text"));
    s().cancelGesture();
    expect(s().project).toBe(before);
    expect(s().canUndo).toBe(false);
  });
});

describe("undo and redo", () => {
  it("bump editSeq (so autosave saves) and forget the export", async () => {
    const { s } = await load();
    s().addLayers([layer("b")]);
    s().patch({ exportResult: EXPORTED, galleryUris: ["content://1"] });
    const seq = s().editSeq;

    s().undo();
    expect(s().editSeq).toBe(seq + 1);
    expect(s().exportResult).toBeNull();
    expect(s().galleryUris).toBeNull();

    s().patch({ exportResult: EXPORTED });
    s().redo();
    expect(s().editSeq).toBe(seq + 2);
    expect(s().exportResult).toBeNull();
  });

  it("do nothing with nothing to undo or redo", async () => {
    const { s } = await load();
    s().patch({ exportResult: EXPORTED });
    const seq = s().editSeq;
    s().undo();
    s().redo();
    expect(s().editSeq).toBe(seq);
    expect(s().exportResult).toBe(EXPORTED);
  });

  it("drop the selection when the selected layer is undone away", async () => {
    const { s } = await load();
    s().addLayers([layer("b")]);
    s().select("b");
    s().undo();
    expect(s().selectedId).toBeNull();
    s().select("a");
    s().redo();
    expect(s().selectedId).toBe("a");
  });
});

describe("selection", () => {
  it("an edit that hides the selected layer deselects it (plan B2)", async () => {
    const { s } = await load(project("p0", [layer("a"), layer("b")]));
    s().select("a");
    const hide = (p: Project) => ({ ...p, layers: p.layers.map((l) => (l.id === "a" ? { ...l, hidden: true } : l)) });
    s().applyEdit("Hide layer", hide);
    expect(s().selectedId).toBeNull();
    s().undo();
    s().select("a");
    s().redo();
    expect(s().selectedId).toBeNull();

    s().select("b");
    s().applyEdit("Lock layer", (p) => ({ ...p, layers: p.layers.map((l) => ({ ...l, locked: true })) }));
    expect(s().selectedId).toBe("b"); // locked stays selectable
  });
});

describe("history per project", () => {
  it("is kept on reopen when the project is unchanged (key order does not matter)", async () => {
    const { s } = await load();
    s().addLayers([layer("b")], "Add b");
    const left = s().project!;
    s().unloadProject();
    expect(s()).toMatchObject({ project: null, canUndo: false });

    s().loadProject(project("p1"));
    expect(s().canUndo).toBe(false);

    // As read back from disk: equal JSON, fresh objects, other key order.
    const fromDisk = JSON.parse(JSON.stringify(left)) as Project;
    const reordered = Object.fromEntries(Object.entries(fromDisk).reverse()) as unknown as Project;
    s().loadProject(reordered);
    expect(s()).toMatchObject({ canUndo: true, undoLabel: "Add b" });
    s().undo();
    expect(s().project?.layers.map((l) => l.id)).toEqual(["a"]);
  });

  it("is reset when the project changed elsewhere", async () => {
    const { s } = await load();
    s().addLayers([layer("b")], "Add b");
    const changed = { ...s().project!, name: "renamed" };
    s().unloadProject();

    s().loadProject(changed);
    expect(s()).toMatchObject({ canUndo: false, canRedo: false, undoLabel: null });
  });

  it("a pending frame of the old project never lands on the new one", async () => {
    const { store, s } = await load();
    store.scheduleTransform("a", { ...T0, cx: 999 });
    const seq = s().editSeq;
    s().loadProject(project("p1", [layer("a")]));
    runFrames();
    expect(cx(s().project)).toBe(100);
    expect(s().editSeq).toBe(seq);
  });
});

describe("crop mode (Slice D)", () => {
  const CROP = { x: 0.1, y: 0.2, w: 0.5, h: 0.6 };
  function photo(id: string, extra: Partial<Layer> = {}): Layer {
    return {
      ...layer(id),
      kind: { type: "image", asset: "a".repeat(64), srcWidth: 400, srcHeight: 300, crop: { ...CROP }, adjust: null },
      ...extra,
    };
  }
  const cropOf = (p: Project | null, id = "ph") => {
    const k = p?.layers.find((l) => l.id === id)?.kind;
    return k?.type === "image" ? k.crop : null;
  };

  it("enters for an unlocked, visible photo: selects it, closes the sheet, drafts its crop", async () => {
    const { s } = await load(project("p0", [layer("a"), photo("ph")]));
    s().openSheet("layout");
    s().setMode("crop", "ph");
    expect(s()).toMatchObject({
      mode: "crop",
      selectedId: "ph",
      sheet: null,
      crop: { layerId: "ph", before: CROP, draft: CROP },
    });
  });

  it("ignores anything but an unlocked, visible photo, a gesture, and a second entry", async () => {
    const { s } = await load(
      project("p0", [layer("a"), photo("ph"), photo("locked", { locked: true }), photo("hidden", { hidden: true })]),
    );
    for (const id of ["a", "locked", "hidden", "zz", undefined]) {
      s().setMode("crop", id);
      expect(s().mode).toBe("edit");
      expect(s().crop).toBeNull();
    }
    s().beginGesture();
    s().setMode("crop", "ph");
    expect(s().mode).toBe("edit");
    s().endGesture("Tap");

    s().setMode("crop", "ph");
    s().setMode("crop", "a");
    expect(s().crop?.layerId).toBe("ph");
  });

  it("the draft is live and makes no step; Cancel (edit mode) drops it", async () => {
    const { s } = await load(project("p0", [photo("ph")]));
    const before = s().project;
    const seq = s().editSeq;
    s().setMode("crop", "ph");
    s().setCropDraft({ x: 0, y: 0, w: 0.5, h: 0.5 });
    expect(s().crop?.draft).toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 });
    expect(s().crop?.before).toEqual(CROP);
    expect(s().project).toBe(before);
    expect(s().editSeq).toBe(seq);

    s().setMode("edit");
    expect(s()).toMatchObject({ mode: "edit", crop: null, canUndo: false });
    expect(s().project).toBe(before);
    // Outside crop mode a draft goes nowhere.
    s().setCropDraft({ x: 0, y: 0, w: 1, h: 1 });
    expect(s().crop).toBeNull();
  });

  it("Done records the draft as one step, undone in one", async () => {
    const { s } = await load(project("p0", [photo("ph")]));
    s().setMode("crop", "ph");
    s().setCropDraft({ x: 0.2, y: 0.2, w: 0.5, h: 0.6 });
    s().setCropDraft({ x: 0.3, y: 0.1, w: 0.5, h: 0.6 });
    s().commitCrop();
    expect(s()).toMatchObject({ mode: "edit", crop: null, undoLabel: "Crop photo", selectedId: "ph" });
    expect(cropOf(s().project)).toEqual({ x: 0.3, y: 0.1, w: 0.5, h: 0.6 });
    s().undo();
    expect(cropOf(s().project)).toEqual(CROP);
    expect(s().canUndo).toBe(false);
  });

  it("Done with the crop unchanged makes no step", async () => {
    const { s } = await load(project("p0", [photo("ph")]));
    s().setMode("crop", "ph");
    s().setCropDraft({ ...CROP });
    s().commitCrop();
    expect(s()).toMatchObject({ mode: "edit", canUndo: false });
  });

  it("undo and redo wait for crop mode to end", async () => {
    const { s } = await load(project("p0", [photo("ph")]));
    s().addLayers([layer("b")], "Add b");
    s().setMode("crop", "ph");
    s().undo();
    expect(s().project?.layers).toHaveLength(2);
    s().setMode("edit");
    s().undo();
    expect(s().project?.layers).toHaveLength(1);
    s().setMode("crop", "ph");
    s().redo();
    expect(s().project?.layers).toHaveLength(1);
  });

  it("opening or closing a project leaves crop mode", async () => {
    const { s } = await load(project("p0", [photo("ph")]));
    s().setMode("crop", "ph");
    s().loadProject(project("p1", [photo("ph")]));
    expect(s()).toMatchObject({ mode: "edit", crop: null });
    s().setMode("crop", "ph");
    s().unloadProject();
    expect(s()).toMatchObject({ mode: "edit", crop: null });
  });
});

describe("tool sheets (Slice D)", () => {
  it("one at a time, for a layer or none", async () => {
    const { s } = await load();
    expect(s().sheet).toBeNull();
    s().openSheet("layout");
    expect(s().sheet).toEqual({ kind: "layout", layerId: null });
    s().openSheet("style", "a");
    expect(s().sheet).toEqual({ kind: "style", layerId: "a" });
    s().closeSheet();
    expect(s().sheet).toBeNull();
  });

  it("not without a project, nor in crop mode; a project change closes it", async () => {
    const { s } = await load();
    s().openSheet("background");
    s().loadProject(project("p1"));
    expect(s().sheet).toBeNull();
    s().unloadProject();
    s().openSheet("stickers");
    expect(s().sheet).toBeNull();

    s().loadProject(
      project("p2", [
        {
          ...layer("ph"),
          kind: { type: "image", asset: "a".repeat(64), srcWidth: 4, srcHeight: 3, crop: { x: 0, y: 0, w: 1, h: 1 }, adjust: null },
        },
      ]),
    );
    s().setMode("crop", "ph");
    s().openSheet("style", "ph");
    expect(s().sheet).toBeNull();
  });
});
