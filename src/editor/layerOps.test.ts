// Layer operations (pure) and how they land in the undo history. The slide
// size is the real core's through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { initGeometrySync, worldSize } from "../core/geometry";
import type { Layer, Project, Transform } from "../core/types";
import { asset, emptyProject } from "../test/fakeBackend";
import {
  DUPLICATE_OFFSET,
  duplicateLayer,
  LAYER_TITLE_MAX,
  layerSlide,
  layerTitle,
  moveLayerTo,
  placePhotos,
  removeLayer,
  setLayerFlags,
  slideSize,
} from "./layerOps";

const T0: Transform = { cx: 100, cy: 200, width: 50, height: 60, rotationDeg: 15, flipX: false, flipY: true };

function layer(id: string): Layer {
  return {
    id,
    kind: { type: "shape", shape: "rect", fill: { r: 0, g: 0, b: 0, a: 255 } },
    transform: { ...T0 },
    opacity: 0.5,
    blend: "multiply",
    mask: null,
    locked: false,
    hidden: false,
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

  it("the copy of a locked or hidden layer is neither", () => {
    const p = setLayerFlags(project("a"), "a", { locked: true, hidden: true });
    const copy = duplicateLayer(p, "a", "copy").layers[1];
    expect(copy).toMatchObject({ id: "copy", locked: false, hidden: false });
  });
});

describe("moveLayerTo", () => {
  it("moves one layer to a stack position, the rest keeping their order", () => {
    const p = project("a", "b", "c", "d");
    expect(ids(moveLayerTo(p, "a", 2))).toEqual(["b", "c", "a", "d"]);
    expect(ids(moveLayerTo(p, "d", 0))).toEqual(["d", "a", "b", "c"]);
    expect(ids(moveLayerTo(p, "b", 99))).toEqual(["a", "c", "d", "b"]);
    expect(ids(moveLayerTo(p, "c", -5))).toEqual(["c", "a", "b", "d"]);
    expect(ids(p)).toEqual(["a", "b", "c", "d"]);
  });

  it("returns the same project when nothing moves", () => {
    const p = project("a", "b");
    expect(moveLayerTo(p, "a", 0)).toBe(p);
    expect(moveLayerTo(p, "b", 5)).toBe(p);
    expect(moveLayerTo(p, "zz", 0)).toBe(p);
    expect(moveLayerTo(p, "a", Number.NaN)).toBe(p);
    const one = project("a");
    expect(moveLayerTo(one, "a", 3)).toBe(one);
  });

  it("rounds a fractional position and treats ±Infinity as the ends", () => {
    const p = project("a", "b", "c");
    expect(ids(moveLayerTo(p, "a", 1.6))).toEqual(["b", "c", "a"]);
    expect(ids(moveLayerTo(p, "a", 1.4))).toEqual(["b", "a", "c"]);
    expect(ids(moveLayerTo(p, "a", Infinity))).toEqual(["b", "c", "a"]);
    expect(ids(moveLayerTo(p, "c", -Infinity))).toEqual(["c", "a", "b"]);
  });

  it("keeps every layer object as it was", () => {
    const p = project("a", "b", "c");
    const q = moveLayerTo(p, "c", 0);
    for (const l of p.layers) expect(q.layers).toContain(l);
  });
});

describe("setLayerFlags", () => {
  it("sets only the flags given", () => {
    const p = project("a", "b");
    const q = setLayerFlags(p, "a", { hidden: true });
    expect(q.layers[0]).toMatchObject({ hidden: true, locked: false });
    expect(q.layers[1]).toBe(p.layers[1]);
    expect(setLayerFlags(q, "a", { locked: true }).layers[0]).toMatchObject({ hidden: true, locked: true });
  });

  it("returns the same project when nothing changes", () => {
    const p = project("a");
    expect(setLayerFlags(p, "a", {})).toBe(p);
    expect(setLayerFlags(p, "a", { locked: false, hidden: false })).toBe(p);
    expect(setLayerFlags(p, "zz", { hidden: true })).toBe(p);
    const both = setLayerFlags(p, "a", { locked: true, hidden: true });
    expect(setLayerFlags(both, "a", { locked: true })).toBe(both);
    expect(setLayerFlags(both, "a", { hidden: true, locked: true })).toBe(both);
  });

  it("touches nothing but the flags", () => {
    const p = project("a");
    const q = setLayerFlags(p, "a", { locked: true });
    expect({ ...q.layers[0], locked: false }).toEqual(p.layers[0]);
    expect(p.layers[0].locked).toBe(false);
  });
});

describe("layerSlide", () => {
  it("is the slide under the layer's centre, clamped to the project", () => {
    const p = project("a");
    const [sw] = slideSize(p);
    const at = (cx: number) => layerSlide(p, { ...p.layers[0], transform: { ...T0, cx } });
    expect(at(0)).toBe(0);
    expect(at(sw * 0.99)).toBe(0);
    expect(at(sw)).toBe(1);
    expect(at(sw * 2.5)).toBe(2);
    expect(at(sw * 3)).toBe(2);
    expect(at(-50)).toBe(0);
    expect(at(sw * 99)).toBe(2);
  });
});

describe("layerTitle", () => {
  const text = (t: string): Layer => ({
    ...layer("t"),
    kind: {
      type: "text",
      text: t,
      font: "Inter",
      fontSize: 96,
      lineHeight: 1.2,
      color: { r: 0, g: 0, b: 0, a: 255 },
      align: "left",
      weight: 400,
      outline: null,
      shadow: null,
    },
  });

  it("names a text by its first non-empty line, shortened", () => {
    expect(layerTitle(text("\n  Hello there \nsecond"))).toBe("Hello there");
    expect(layerTitle(text("   "))).toBe("Text");
    const long = layerTitle(text("x".repeat(100)));
    expect(Array.from(long)).toHaveLength(LAYER_TITLE_MAX);
    expect(long.endsWith("…")).toBe(true);
  });

  it("names other layers by kind", () => {
    expect(layerTitle(layer("s"))).toBe("Rectangle");
    const ellipse: Layer = { ...layer("e"), kind: { type: "shape", shape: "ellipse", fill: { r: 0, g: 0, b: 0, a: 255 } } };
    expect(layerTitle(ellipse)).toBe("Ellipse");
    expect(layerTitle(placePhotos(emptyProject("p"), [asset(1)], 0).layers[0])).toBe("Photo");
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
