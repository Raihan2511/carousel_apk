// Layer operations (pure) and how they land in the undo history. The slide
// size is the real core's through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { initGeometrySync, worldSize } from "../core/geometry";
import type { Layer, Project, Transform } from "../core/types";
import { asset, emptyProject } from "../test/fakeBackend";
import { DUPLICATE_OFFSET, duplicateLayer, placePhotos, removeLayer, restackLayer, slideSize } from "./layerOps";

const T0: Transform = { cx: 100, cy: 200, width: 50, height: 60, rotationDeg: 15, flipX: false, flipY: true };

function layer(id: string): Layer {
  return {
    id,
    kind: { type: "shape", shape: "rect", fill: { r: 0, g: 0, b: 0, a: 255 } },
    transform: { ...T0 },
    opacity: 0.5,
    blend: "multiply",
    mask: null,
  };
}

function project(...ids: string[]): Project {
  return { ...emptyProject("p0"), layers: ids.map(layer) };
}

const ids = (p: Project) => p.layers.map((l) => l.id);

beforeAll(() => {
  initGeometrySync(readFileSync(fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))));
});

describe("removeLayer", () => {
  it("drops the layer and keeps the order of the rest", () => {
    const p = project("a", "b", "c");
    expect(ids(removeLayer(p, "b"))).toEqual(["a", "c"]);
    expect(ids(p)).toEqual(["a", "b", "c"]);
  });

  it("returns the same project for an unknown id", () => {
    const p = project("a");
    expect(removeLayer(p, "zz")).toBe(p);
  });
});

describe("duplicateLayer", () => {
  it("inserts a copy with a new id just above the original, offset right and down", () => {
    const p = project("a", "b", "c");
    const q = duplicateLayer(p, "a", "copy");
    expect(ids(q)).toEqual(["a", "copy", "b", "c"]);
    const copy = q.layers[1];
    expect(copy.transform).toEqual({ ...T0, cx: T0.cx + DUPLICATE_OFFSET, cy: T0.cy + DUPLICATE_OFFSET });
    expect(copy.kind).toEqual(p.layers[0].kind);
    expect(copy.opacity).toBe(0.5);
    expect(copy.blend).toBe("multiply");
    // The original is untouched.
    expect(q.layers[0]).toBe(p.layers[0]);
  });

  it("makes a fresh id when none is given", () => {
    const q = duplicateLayer(project("a"), "a");
    expect(q.layers).toHaveLength(2);
    expect(q.layers[1].id).not.toBe("a");
    expect(q.layers[1].id).toBeTruthy();
  });

  it("returns the same project for an unknown id", () => {
    const p = project("a");
    expect(duplicateLayer(p, "zz", "copy")).toBe(p);
  });
});

describe("restackLayer", () => {
  it("swaps with the neighbour above or below", () => {
    const p = project("a", "b", "c");
    expect(ids(restackLayer(p, "a", "forward"))).toEqual(["b", "a", "c"]);
    expect(ids(restackLayer(p, "c", "backward"))).toEqual(["a", "c", "b"]);
  });

  it("returns the same project at either end of the stack", () => {
    const p = project("a", "b", "c");
    expect(restackLayer(p, "c", "forward")).toBe(p);
    expect(restackLayer(p, "a", "backward")).toBe(p);
    expect(restackLayer(p, "zz", "forward")).toBe(p);
  });

  it("makes no undo step at the ends", async () => {
    vi.resetModules();
    const geometry = await import("../core/geometry");
    geometry.initGeometrySync(readFileSync(fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))));
    const store = await import("./store");
    const ops = await import("./layerOps");
    const s = () => store.useEditor.getState();
    s().loadProject(project("a", "b"));
    const seq = s().editSeq;

    s().applyEdit("Bring forward", (p) => ops.restackLayer(p, "b", "forward"));
    s().applyEdit("Send backward", (p) => ops.restackLayer(p, "a", "backward"));
    expect(s().canUndo).toBe(false);
    expect(s().editSeq).toBe(seq);

    s().applyEdit("Bring forward", (p) => ops.restackLayer(p, "a", "forward"));
    expect(ids(s().project!)).toEqual(["b", "a"]);
    expect(s().undoLabel).toBe("Bring forward");
  });
});

describe("placePhotos", () => {
  it("fits each photo inside one slide, centred, wrapping round from the start slide", () => {
    const p = emptyProject("p0", "portrait3x4", 3);
    const [sw, sh] = slideSize(p);
    expect(sw * 3).toBeCloseTo(worldSize(p)[0]);
    // 4000 × 3000 landscape: width-limited.
    const wide = asset(1);
    // 1000 × 4000 portrait: height-limited.
    const tall = { ...asset(2), width: 1000, height: 4000 };

    const q = placePhotos(p, [wide, tall, wide, tall], 2);
    expect(q.layers).toHaveLength(4);
    const centres = q.layers.map((l) => [l.transform.cx, l.transform.cy]);
    expect(centres).toEqual([
      [2.5 * sw, sh / 2],
      [0.5 * sw, sh / 2],
      [1.5 * sw, sh / 2],
      [2.5 * sw, sh / 2],
    ]);

    const [a, b] = q.layers.map((l) => l.transform);
    expect(a.width).toBeCloseTo(sw);
    expect(a.height).toBeCloseTo(sw * 0.75);
    expect(a.height).toBeLessThanOrEqual(sh);
    expect(b.height).toBeCloseTo(sh);
    expect(b.width).toBeCloseTo(sh / 4);
    expect(b.width).toBeLessThanOrEqual(sw);
    for (const t of [a, b]) expect(t).toMatchObject({ rotationDeg: 0, flipX: false, flipY: false });

    expect(q.layers[0].kind).toMatchObject({
      type: "image",
      asset: wide.asset,
      srcWidth: 4000,
      srcHeight: 3000,
      crop: { x: 0, y: 0, w: 1, h: 1 },
    });
    expect(new Set(ids(q)).size).toBe(4);
  });

  it("adds on top of the existing layers", () => {
    const p = project("a");
    expect(ids(placePhotos(p, [asset(1)], 0))[0]).toBe("a");
  });

  it("returns the same project when there is nothing to place", () => {
    const p = project("a");
    expect(placePhotos(p, [], 1)).toBe(p);
  });
});
