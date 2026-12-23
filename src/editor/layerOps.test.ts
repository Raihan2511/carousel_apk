// Layer operations (pure) and how they land in the undo history. The slide
// size is the real core's through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { coverCrop, initGeometrySync, worldSize } from "../core/geometry";
import {
  type Fill,
  type ImageKind,
  type Layer,
  MAX_SLIDES,
  MIN_SLIDES,
  type Project,
  type StickerInfo,
  type Transform,
} from "../core/types";
import { asset, emptyProject } from "../test/fakeBackend";
import {
  backgroundLayer,
  coverCropOf,
  DUPLICATE_OFFSET,
  duplicateLayer,
  isBackgroundLayer,
  LAYER_TITLE_MAX,
  layerNoun,
  layersLeftOff,
  layerSlide,
  layerTitle,
  leftOffMessage,
  moveLayerTo,
  newImageLayer,
  newStickerLayer,
  placePhotos,
  removeBackgroundLayer,
  removeLayer,
  resizeSlides,
  setAdjust,
  setCrop,
  setFrame,
  setLayerFlags,
  setMask,
  setSlideCount,
  setTint,
  slideSize,
  solidBackground,
  STICKER_SIZE_FRACTION,
  updateLayer,
  upsertBackgroundLayer,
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
    frame: null,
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
    expect(layerTitle({ ...layer("k"), kind: { type: "sticker", sticker: "heart", tint: null } })).toBe("Sticker");
    const white = { r: 255, g: 255, b: 255, a: 255 };
    const fill = (id: string, f: Fill): Layer => ({ ...layer(id), kind: { type: "fill", fill: f } });
    expect(layerTitle(fill("bg-1", { type: "paper", base: white, seed: 1 }))).toBe("Background");
    expect(layerTitle(fill("f", { type: "linear", from: white, to: white, angleDeg: 0 }))).toBe("Gradient");
    expect(layerTitle(fill("f", { type: "radial", inner: white, outer: white }))).toBe("Gradient");
    expect(layerTitle(fill("f", { type: "paper", base: white, seed: 1 }))).toBe("Paper");
    expect(layerTitle(fill("f", { type: "grain", base: white, amount: 0.5, seed: 1 }))).toBe("Grain");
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

describe("setSlideCount", () => {
  it("adds or removes slides at the end, clamped to 2..20", () => {
    const p = project("a", "b");
    expect(setSlideCount(p, 4).slideCount).toBe(4);
    expect(setSlideCount(p, 2).slideCount).toBe(2);
    expect(setSlideCount(p, 1).slideCount).toBe(MIN_SLIDES);
    expect(setSlideCount(p, -5).slideCount).toBe(MIN_SLIDES);
    expect(setSlideCount(p, 21).slideCount).toBe(MAX_SLIDES);
    expect(setSlideCount(p, Infinity).slideCount).toBe(MAX_SLIDES);
    expect(setSlideCount(p, 3.6).slideCount).toBe(4);
    expect(MIN_SLIDES).toBe(2);
    expect(MAX_SLIDES).toBe(20);
  });

  it("keeps every layer as it was, those past the new end too", () => {
    const p = project("a", "b");
    const q = setSlideCount(p, 2);
    expect(q.layers).toBe(p.layers);
    expect({ ...q, slideCount: p.slideCount }).toEqual(p);
  });

  it("returns the same project for the same count (clamped) or NaN", () => {
    const p = project("a");
    expect(setSlideCount(p, 3)).toBe(p);
    expect(setSlideCount(p, 3.2)).toBe(p);
    expect(setSlideCount(p, Number.NaN)).toBe(p);
    const two = setSlideCount(p, 2);
    expect(setSlideCount(two, 0)).toBe(two);
  });
});

describe("layersLeftOff", () => {
  // 4:5 × 3: slides are 1080 wide, the last one 2160..3240.
  const at = (id: string, cx: number, width = 200, hidden = false): Layer => ({
    ...layer(id),
    transform: { ...T0, cx, cy: 600, width, height: 100, rotationDeg: 0 },
    hidden,
  });

  it("lists the visible layers the removed slide held, and nothing that is still on the canvas", () => {
    const p = {
      ...project(),
      layers: [at("first", 500), at("last", 2700), at("across", 2160), at("hidden", 2700, 200, true), at("gone", 5000)],
    };
    const q = setSlideCount(p, 2);
    // "across" still shows on slide 2; "hidden" shows nowhere; "gone" was already off.
    expect(layersLeftOff(p, q).map((l) => l.id)).toEqual(["last"]);
    expect(layersLeftOff(p, p)).toEqual([]);
    // Adding the slide back brings it back.
    expect(layersLeftOff(q, setSlideCount(q, 3))).toEqual([]);
  });

  it("is said in plain words", () => {
    expect(leftOffMessage(0)).toBeNull();
    expect(leftOffMessage(1)).toBe("1 layer is past the last slide now. It's kept: add a slide to bring it back.");
    expect(leftOffMessage(3)).toBe(
      "3 layers are past the last slide now. They're kept: add a slide to bring them back.",
    );
  });
});

describe("adding and removing slides through the store", () => {
  it("is one undo step each, and undo brings the slide and its layers back", async () => {
    const { useEditor } = await import("./store");
    const s = () => useEditor.getState();
    const p = { ...project("a"), layers: [{ ...layer("a"), transform: { ...T0, cx: 2700, cy: 600 } }] };
    s().loadProject(p);
    s().applyEdit("Remove slide", (q) => setSlideCount(q, q.slideCount - 1));
    expect(s().project!.slideCount).toBe(2);
    expect(s().project!.layers).toEqual(p.layers);
    expect(s().undoLabel).toBe("Remove slide");
    s().applyEdit("Add slide", (q) => setSlideCount(q, q.slideCount + 1));
    s().applyEdit("Add slide", (q) => setSlideCount(q, q.slideCount + 1));
    expect(s().project!.slideCount).toBe(4);
    s().undo();
    s().undo();
    expect(s().project!.slideCount).toBe(2);
    s().undo();
    expect(s().project).toEqual(p);
    expect(s().canUndo).toBe(false);
    // At the limit: no change, so no step.
    s().applyEdit("Remove slide", (q) => setSlideCount(q, q.slideCount - 1));
    const atMin = s().project;
    s().applyEdit("Remove slide", (q) => setSlideCount(q, q.slideCount - 1));
    expect(s().project).toBe(atMin);
    s().undo();
    expect(s().project!.slideCount).toBe(3);
    expect(s().canUndo).toBe(false);
  });
});

// ---- Slice D ----------------------------------------------------------------------

const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const RED = { r: 230, g: 57, b: 70, a: 255 };

function photo(id: string): Layer {
  return {
    ...layer(id),
    kind: {
      type: "image",
      asset: asset(1).asset,
      srcWidth: 4000,
      srcHeight: 3000,
      crop: { x: 0, y: 0, w: 1, h: 1 },
      adjust: null,
    },
  };
}

function sticker(id: string): Layer {
  return { ...layer(id), kind: { type: "sticker", sticker: "heart", tint: null } };
}

describe("updateLayer", () => {
  it("replaces one layer with fn's result, the rest kept", () => {
    const p = project("a", "b");
    const q = updateLayer(p, "b", (l) => ({ ...l, opacity: 1 }));
    expect(q.layers[1].opacity).toBe(1);
    expect(q.layers[0]).toBe(p.layers[0]);
    expect(p.layers[1].opacity).toBe(0.5);
  });

  it("returns the same project for an unknown id or an unchanged layer", () => {
    const p = project("a");
    expect(updateLayer(p, "zz", (l) => ({ ...l, opacity: 1 }))).toBe(p);
    expect(updateLayer(p, "a", (l) => l)).toBe(p);
  });
});

describe("style setters", () => {
  it("setMask and setFrame set or clear, and return the layer itself when nothing changes", () => {
    const l = photo("a");
    const masked = setMask(l, { type: "arch" });
    expect(masked.mask).toEqual({ type: "arch" });
    expect(setMask(masked, { type: "arch" })).toBe(masked);
    expect(setMask(masked, null).mask).toBeNull();
    expect(setMask(l, null)).toBe(l);

    const frame = { style: "polaroid", color: WHITE, size: 0.08 } as const;
    const framed = setFrame(l, frame);
    expect(framed.frame).toEqual(frame);
    // Equal values in another key order (as read from disk) are no change.
    expect(setFrame(framed, { size: 0.08, color: { a: 255, b: 255, g: 255, r: 255 }, style: "polaroid" })).toBe(framed);
    expect(setFrame(framed, null).frame).toBeNull();
    expect(setFrame(l, null)).toBe(l);
    expect(l.mask).toBeNull();
    expect(l.frame).toBeNull();
  });

  it("setAdjust and setCrop change only image layers", () => {
    const l = photo("a");
    const adjust = { filter: "mono", amount: 1, blur: 0 } as const;
    const adjusted = setAdjust(l, adjust);
    expect(adjusted.kind).toMatchObject({ type: "image", adjust });
    expect(setAdjust(adjusted, { ...adjust })).toBe(adjusted);
    expect(setAdjust(adjusted, null).kind).toMatchObject({ adjust: null });

    const cropped = setCrop(l, { x: 0.25, y: 0, w: 0.5, h: 1 });
    expect(cropped.kind).toMatchObject({ crop: { x: 0.25, y: 0, w: 0.5, h: 1 } });
    expect(setCrop(cropped, { x: 0.25, y: 0, w: 0.5, h: 1 })).toBe(cropped);

    const s = sticker("s");
    expect(setAdjust(s, adjust)).toBe(s);
    expect(setCrop(s, { x: 0, y: 0, w: 1, h: 1 })).toBe(s);
  });

  it("setTint changes only stickers", () => {
    const s = sticker("s");
    const red = setTint(s, RED);
    expect(red.kind).toEqual({ type: "sticker", sticker: "heart", tint: RED });
    expect(setTint(red, { ...RED })).toBe(red);
    expect(setTint(red, null).kind).toMatchObject({ tint: null });
    const l = photo("a");
    expect(setTint(l, RED)).toBe(l);
  });

  it("coverCropOf is the core's cover crop for the box; null for anything else", () => {
    const l = { ...photo("a"), transform: { ...T0, width: -300, height: 300 } };
    expect(coverCropOf(l)).toEqual(coverCrop(4000, 3000, 300, 300));
    expect(coverCropOf(sticker("s"))).toBeNull();
  });
});

describe("newImageLayer", () => {
  it("fills the world rect with the crop, unrotated, with the options given", () => {
    const crop = coverCrop(4000, 3000, 500, 1000);
    const l = newImageLayer(asset(1), { x: 100, y: 200, w: 500, h: 1000 }, crop, { mask: { type: "ellipse" } });
    expect(l.transform).toEqual({ cx: 350, cy: 700, width: 500, height: 1000, rotationDeg: 0, flipX: false, flipY: false });
    expect(l.kind).toEqual({ type: "image", asset: asset(1).asset, srcWidth: 4000, srcHeight: 3000, crop, adjust: null });
    expect(l).toMatchObject({ mask: { type: "ellipse" }, frame: null, locked: false, hidden: false, opacity: 1 });
    expect(newImageLayer(asset(1), { x: 0, y: 0, w: 1, h: 1 }, crop).id).not.toBe(l.id);
  });

  it("takes an image layer's own source too", () => {
    const k = photo("a").kind as ImageKind;
    const src = { asset: k.asset, width: k.srcWidth, height: k.srcHeight };
    const l = newImageLayer(src, { x: 0, y: 0, w: 10, h: 10 }, k.crop);
    expect(l.kind).toMatchObject({ asset: k.asset, srcWidth: 4000, srcHeight: 3000 });
  });
});

describe("newStickerLayer", () => {
  const info = (aspect: number): StickerInfo => ({ id: "star", label: "Star", category: "shapes", aspect, tintable: true });

  it("centres it at the catalogue aspect, its longer side a fraction of the slide width", () => {
    const side = STICKER_SIZE_FRACTION * 1000;
    const wide = newStickerLayer(info(2), [500, 600], 1000);
    expect(wide.transform).toEqual({
      cx: 500,
      cy: 600,
      width: side,
      height: side / 2,
      rotationDeg: 0,
      flipX: false,
      flipY: false,
    });
    expect(wide.kind).toEqual({ type: "sticker", sticker: "star", tint: null });
    const tall = newStickerLayer(info(0.5), [0, 0], 1000, RED);
    expect([tall.transform.width, tall.transform.height]).toEqual([side / 2, side]);
    expect(tall.kind).toMatchObject({ tint: RED });
    expect(tall).toMatchObject({ locked: false, hidden: false, mask: null, frame: null });
  });

  it("treats a bad aspect as square", () => {
    const l = newStickerLayer(info(0), [0, 0], 1000);
    expect(l.transform.width).toBe(l.transform.height);
  });
});

describe("the background layer", () => {
  const linear: Fill = { type: "linear", from: WHITE, to: RED, angleDeg: 20 };
  const fill = { type: "fill", fill: linear } as const;

  it("goes to the bottom, locked, covering the canvas, with a bg- id", () => {
    const p = project("a", "b");
    const q = upsertBackgroundLayer(p, fill);
    const [w, h] = worldSize(p);
    expect(ids(q).slice(1)).toEqual(["a", "b"]);
    const bg = q.layers[0];
    expect(bg.id.startsWith("bg-")).toBe(true);
    expect(isBackgroundLayer(bg)).toBe(true);
    expect(backgroundLayer(q)).toBe(bg);
    expect(bg).toMatchObject({ kind: fill, locked: true, hidden: false, opacity: 1, blend: "normal", mask: null, frame: null });
    expect(bg.transform).toEqual({ cx: w / 2, cy: h / 2, width: w, height: h, rotationDeg: 0, flipX: false, flipY: false });
  });

  it("replaces the old one, keeping its id, and puts it back at the bottom, locked", () => {
    const p = upsertBackgroundLayer(project("a"), fill);
    const id = p.layers[0].id;
    const moved = moveLayerTo(setLayerFlags(p, id, { locked: false }), id, 1);
    const paper = { type: "fill", fill: { type: "paper", base: WHITE, seed: 3 } } as const;
    const q = upsertBackgroundLayer(moved, paper);
    expect(ids(q)).toEqual([id, "a"]);
    expect(q.layers[0]).toMatchObject({ kind: paper, locked: true });
    expect(q.layers.filter(isBackgroundLayer)).toHaveLength(1);
    // The same kind again, but moved and unlocked: put right.
    expect(upsertBackgroundLayer(moved, fill).layers[0]).toMatchObject({ id, locked: true });
  });

  it("a blurred photo gets the canvas's cover crop", () => {
    const p = project("a");
    const [w, h] = worldSize(p);
    const k: ImageKind = { ...(photo("x").kind as ImageKind), adjust: { filter: null, amount: 1, blur: 0.025 } };
    const bg = upsertBackgroundLayer(p, k).layers[0];
    expect(bg.kind).toEqual({ ...k, crop: coverCrop(4000, 3000, w, h) });
  });

  it("returns the same project when it is that background already", () => {
    const p = upsertBackgroundLayer(project("a"), fill);
    expect(upsertBackgroundLayer(p, { type: "fill", fill: { ...linear } })).toBe(p);
    // As read back from disk: equal JSON, fresh objects.
    const disk = JSON.parse(JSON.stringify(p)) as Project;
    expect(upsertBackgroundLayer(disk, fill)).toBe(disk);
  });

  it("is removed, and a solid colour removes it too", () => {
    const p = upsertBackgroundLayer(project("a"), fill);
    expect(ids(removeBackgroundLayer(p))).toEqual(["a"]);
    const plain = project("a");
    expect(removeBackgroundLayer(plain)).toBe(plain);
    expect(backgroundLayer(plain)).toBeNull();

    const solid = solidBackground(p, RED);
    expect(ids(solid)).toEqual(["a"]);
    expect(solid.background).toEqual(RED);
    expect(solidBackground(solid, { ...RED })).toBe(solid);
    expect(solidBackground(plain, WHITE)).toBe(plain);
  });

  it("is the noun of a step whatever its kind", () => {
    const bg = upsertBackgroundLayer(project(), fill).layers[0];
    expect(layerNoun(bg)).toBe("background");
    expect(layerNoun({ ...bg, id: "x" })).toBe("background");
    expect(layerNoun(upsertBackgroundLayer(project(), photo("x").kind as ImageKind).layers[0])).toBe("background");
    expect(layerNoun(photo("a"))).toBe("photo");
    expect(layerNoun(sticker("s"))).toBe("sticker");
    expect(layerNoun(layer("r"))).toBe("shape");
  });
});

describe("resizeSlides", () => {
  const fill = { type: "fill", fill: { type: "linear", from: WHITE, to: RED, angleDeg: 20 } } as const;

  it("refits the background to the new canvas and keeps its flags", () => {
    const p0 = upsertBackgroundLayer(project("a"), fill);
    const p = { ...p0, layers: p0.layers.map((l, i) => (i === 0 ? { ...l, hidden: true, opacity: 0.5 } : l)) };
    const q = resizeSlides(p, p.slideCount + 1);
    expect(q.slideCount).toBe(p.slideCount + 1);
    const [w, h] = worldSize(q);
    const bg = backgroundLayer(q)!;
    expect(bg.id).toBe(p.layers[0].id);
    expect(bg.transform).toMatchObject({ cx: w / 2, cy: h / 2, width: w, height: h });
    expect(bg).toMatchObject({ hidden: true, opacity: 0.5, locked: true });
    // Back down: covers the smaller canvas, nothing reported as left off.
    const r = resizeSlides(q, p.slideCount);
    expect(backgroundLayer(r)!.transform.width).toBe(worldSize(r)[0]);
    expect(layersLeftOff(q, r)).toEqual([]);
  });

  it("is setSlideCount when there is no background", () => {
    const p = project("a");
    expect(resizeSlides(p, p.slideCount + 1)).toEqual(setSlideCount(p, p.slideCount + 1));
    expect(resizeSlides(p, p.slideCount)).toBe(p);
  });
});
