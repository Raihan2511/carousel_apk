// The Layers sheet's row maths (pure) and its actions: each toggle, reorder,
// duplicate and delete is exactly one named undo step. The slide size is the
// real core's through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import type { Layer, Project } from "../../core/types";
import { emptyProject } from "../../test/fakeBackend";
import {
  dropRow,
  isRowSelectable,
  rowShift,
  rowsTopFirst,
  rowToStackIndex,
  thumbLayer,
  thumbMatrix,
} from "./layersTool";

const WASM = new URL("../../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url);

function layer(id: string, cx = 100): Layer {
  return {
    id,
    kind: { type: "shape", shape: "rect", fill: { r: 0, g: 0, b: 0, a: 255 } },
    transform: { cx, cy: 100, width: 50, height: 50, rotationDeg: 0, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
  };
}

function project(...layers: Layer[]): Project {
  return { ...emptyProject("p0", "portrait4x5", 3), layers };
}

const ids = (p: Project | null) => p?.layers.map((l) => l.id);

describe("rows", () => {
  it("list the top of the stack first, without touching the project", () => {
    const p = project(layer("bottom"), layer("middle"), layer("top"));
    expect(rowsTopFirst(p).map((l) => l.id)).toEqual(["top", "middle", "bottom"]);
    expect(ids(p)).toEqual(["bottom", "middle", "top"]);
    expect(rowsTopFirst(project())).toEqual([]);
  });

  it("map row to stack index and back", () => {
    expect([0, 1, 2].map((r) => rowToStackIndex(3, r))).toEqual([2, 1, 0]);
    for (let r = 0; r < 4; r++) expect(rowToStackIndex(4, rowToStackIndex(4, r))).toBe(r);
  });

  it("only rows of shown layers can select them; locked ones can", () => {
    expect(isRowSelectable(layer("a"))).toBe(true);
    expect(isRowSelectable({ ...layer("a"), locked: true })).toBe(true);
    expect(isRowSelectable({ ...layer("a"), hidden: true })).toBe(false);
    expect(isRowSelectable({ ...layer("a"), hidden: true, locked: true })).toBe(false);
  });

  it("thumbnails draw hidden layers too (the row is dimmed), without touching the layer", () => {
    const shown = layer("a");
    expect(thumbLayer(shown)).toBe(shown);
    const hidden = { ...layer("h"), hidden: true, locked: true };
    const drawn = thumbLayer(hidden);
    expect(drawn).toEqual({ ...hidden, hidden: false });
    expect(hidden.hidden).toBe(true);
  });
});

describe("drag maths", () => {
  it("drops on the nearest row, clamped to the list", () => {
    expect(dropRow(2, 0, 56, 5)).toBe(2);
    expect(dropRow(2, 27, 56, 5)).toBe(2);
    expect(dropRow(2, 29, 56, 5)).toBe(3);
    expect(dropRow(2, -60, 56, 5)).toBe(1);
    expect(dropRow(2, 1000, 56, 5)).toBe(4);
    expect(dropRow(2, -1000, 56, 5)).toBe(0);
    expect(dropRow(0, 100, 0, 3)).toBe(0);
    expect(dropRow(1, Number.NaN, 56, 3)).toBe(1);
    expect(dropRow(0, 100, 56, 0)).toBe(0);
  });

  it("moves the rows between pick-up and drop one pitch towards the gap", () => {
    // Row 1 held over row 3: rows 2 and 3 move up.
    expect([0, 1, 2, 3, 4].map((r) => rowShift(r, 1, 3, 10))).toEqual([0, 0, -10, -10, 0]);
    // Row 3 held over row 1: rows 1 and 2 move down.
    expect([0, 1, 2, 3, 4].map((r) => rowShift(r, 3, 1, 10))).toEqual([0, 10, 10, 0, 0]);
    // Held where it was: nothing moves.
    expect([0, 1, 2].map((r) => rowShift(r, 1, 1, 10))).toEqual([0, 0, 0]);
  });
});

describe("thumbMatrix", () => {
  it("fits the long side of the box and centres it", () => {
    const [a, b, c, d, e, f] = thumbMatrix({ x: 100, y: 50, w: 400, h: 200 }, 40);
    expect([a, b, c, d]).toEqual([0.1, 0, 0, 0.1]);
    // Box corners land at (0, 10) and (40, 30).
    expect([100 * a + e, 50 * d + f]).toEqual([0, 10]);
    expect([500 * a + e, 250 * d + f]).toEqual([40, 30]);
  });

  it("stays finite for an empty box", () => {
    expect(thumbMatrix({ x: 5, y: 5, w: 0, h: 0 }, 40).every(Number.isFinite)).toBe(true);
  });
});

// Fresh modules per test: the history lives in the store's module state.
async function load(initial: Project) {
  vi.resetModules();
  const geometry = await import("../../core/geometry");
  geometry.initGeometrySync(readFileSync(fileURLToPath(WASM)));
  const store = await import("../store");
  const view = await import("../view");
  const tool = await import("./layersTool");
  const s = () => store.useEditor.getState();
  s().loadProject(initial);
  return { s, view, tool };
}

describe("actions", () => {
  type Loaded = Awaited<ReturnType<typeof load>>;

  /**
   * `act` makes exactly one step named `label`: one undo takes the project
   * back, then nothing is left to undo. `setup` runs first (e.g. a selection).
   */
  async function expectOneStep(
    initial: Project,
    act: (tool: Loaded["tool"]) => void,
    label: string,
    setup: (s: Loaded["s"]) => void = () => {},
  ) {
    const { s, tool } = await load(initial);
    setup(s);
    const before = s().project;
    const seq = s().editSeq;
    act(tool);
    expect(s().project).not.toBe(before);
    expect(s().editSeq).toBe(seq + 1);
    expect(s().undoLabel).toBe(label);
    s().undo();
    expect(s().project).toBe(before);
    expect(s().canUndo).toBe(false);
    return s;
  }

  it("hide and show are one step each", async () => {
    await expectOneStep(project(layer("a")), (t) => t.toggleLayerHidden("a"), "Hide layer");
    const s = await expectOneStep(project({ ...layer("a"), hidden: true }), (t) => t.toggleLayerHidden("a"), "Show layer");
    s().redo();
    expect(s().project?.layers[0].hidden).toBe(false);
  });

  it("lock and unlock are one step each, by id or on the selection", async () => {
    await expectOneStep(project(layer("a")), (t) => t.toggleLayerLocked("a"), "Lock layer");
    await expectOneStep(project({ ...layer("a"), locked: true }), (t) => t.toggleLayerLocked("a"), "Unlock layer");
    const s = await expectOneStep(
      project(layer("a"), layer("b")),
      (t) => t.toggleLockSelected(),
      "Lock layer",
      (st) => st().select("b"),
    );
    s().redo();
    expect(s().project?.layers.map((l) => l.locked)).toEqual([false, true]);
    // Locking keeps the selection (a locked layer stays selectable).
    expect(s().selectedId).toBe("b");
  });

  it("the sheet opens only on an open project", async () => {
    const { s, tool } = await load(project(layer("a")));
    tool.openLayersSheet();
    expect(tool.useLayersSheet.getState().open).toBe(true);
    tool.closeLayersSheet();
    expect(tool.useLayersSheet.getState().open).toBe(false);
    s().unloadProject();
    tool.openLayersSheet();
    expect(tool.useLayersSheet.getState().open).toBe(false);
  });

  it("toggleLockSelected with nothing selected does nothing", async () => {
    const { s, tool } = await load(project(layer("a")));
    tool.toggleLockSelected();
    expect(s().canUndo).toBe(false);
  });

  it("hiding the selected layer deselects it", async () => {
    const { s, tool } = await load(project(layer("a")));
    s().select("a");
    tool.toggleLayerHidden("a");
    expect(s().selectedId).toBeNull();
  });

  it("a reorder is one step; dropping in place is none", async () => {
    // Rows top first: c, b, a. Drag "c" (row 0) to the bottom row.
    const s = await expectOneStep(
      project(layer("a"), layer("b"), layer("c")),
      (t) => t.reorderLayer("c", 2),
      "Reorder layers",
    );
    s().redo();
    expect(ids(s().project)).toEqual(["c", "a", "b"]);

    const { s: s2, tool } = await load(project(layer("a"), layer("b"), layer("c")));
    tool.reorderLayer("b", 1);
    tool.reorderLayer("zz", 0);
    expect(s2().canUndo).toBe(false);
    // "a" (bottom row) to the top row.
    tool.reorderLayer("a", 0);
    expect(ids(s2().project)).toEqual(["b", "c", "a"]);
  });

  it("duplicate is one step; the copy takes over the selection only from its original", async () => {
    const s = await expectOneStep(project(layer("a")), (t) => t.duplicateLayerById("a"), "Duplicate shape");
    s().redo();
    expect(s().project?.layers).toHaveLength(2);
    expect(s().selectedId).toBeNull();

    const { s: s2, tool } = await load(project(layer("a"), layer("b")));
    s2().select("a");
    tool.duplicateLayerById("a");
    const copy = s2().project!.layers[1];
    expect(copy.id).not.toBe("a");
    expect(s2().selectedId).toBe(copy.id);
    tool.duplicateLayerById("b");
    expect(s2().selectedId).toBe(copy.id);
  });

  it("delete is one step, and nothing for a locked layer", async () => {
    await expectOneStep(project(layer("a"), layer("b")), (t) => t.deleteLayerById("a"), "Delete shape");
    const { s, tool } = await load(project({ ...layer("a"), locked: true }));
    tool.deleteLayerById("a");
    expect(ids(s().project)).toEqual(["a"]);
    expect(s().canUndo).toBe(false);
  });

  it("a row tap selects the layer and goes to its slide; a hidden layer's does nothing", async () => {
    const { s, view, tool } = await load(project());
    const [sw] = view.slideSize("portrait4x5");
    s().loadProject(project(layer("a", sw * 2.5), { ...layer("h", sw * 1.5), hidden: true }, layer("off", -sw)));
    view.useView.getState().setFrame({ width: 360, height: 480 }, "portrait4x5", 3, "p0");
    expect(view.useView.getState().currentSlide).toBe(0);

    tool.selectLayerFromSheet("a");
    expect(s().selectedId).toBe("a");
    expect(view.useView.getState().currentSlide).toBe(2);

    tool.selectLayerFromSheet("h");
    expect(s().selectedId).toBe("a");
    expect(view.useView.getState().currentSlide).toBe(2);

    // A centre off the panorama goes to the nearest slide.
    tool.selectLayerFromSheet("off");
    expect(s().selectedId).toBe("off");
    expect(view.useView.getState().currentSlide).toBe(0);
    // Selecting makes no undo step.
    expect(s().canUndo).toBe(false);
  });
});
