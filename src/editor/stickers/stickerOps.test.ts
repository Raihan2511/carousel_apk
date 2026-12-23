// The Stickers sheet's pure parts: categories from the real catalogue (wasm,
// needs `pnpm wasm`), the tint key, thumbnail layers, swapping a sticker, and
// the thumbnail queue (one render at a time, cached, latest wish wins).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { initGeometrySync, listStickers } from "../../core/geometry";
import type { Layer, Rgba8, StickerInfo } from "../../core/types";
import { newStickerLayer } from "../layerOps";
import {
  ALL_CATEGORIES,
  categoryLabel,
  effectiveTint,
  sameTint,
  stickerCategories,
  stickersIn,
  swapSticker,
  THUMB_SIDE,
  ThumbQueue,
  thumbKey,
  thumbLayer,
  TINTS,
  tintKey,
} from "./stickerOps";

const RED: Rgba8 = { r: 255, g: 59, b: 48, a: 255 };

const info = (id: string, category: string, aspect: number, tintable = true): StickerInfo => ({
  id,
  label: id,
  category,
  aspect,
  tintable,
});

const ARROW = info("arrow-straight", "arrows", 3);
const HEART = info("heart-filled", "hearts", 100 / 90);
const TALL = info("exclamation", "doodles", 0.4);
const SQUARE = info("sun", "doodles", 1);

beforeAll(() => {
  initGeometrySync(readFileSync(fileURLToPath(new URL("../../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))));
});

describe("categories", () => {
  it("are All then the catalogue's five, in catalogue order", () => {
    const list = listStickers();
    expect(list).toHaveLength(18);
    const cats = stickerCategories(list);
    expect(cats).toEqual([ALL_CATEGORIES, "arrows", "hearts", "stars", "tape", "doodles"]);
    expect(cats.map(categoryLabel)).toEqual(["All", "Arrows", "Hearts", "Stars", "Tape", "Doodles"]);
  });

  it("filter the catalogue, All keeping every sticker in order", () => {
    const list = listStickers();
    expect(stickersIn(list, ALL_CATEGORIES)).toEqual(list);
    expect(stickersIn(list, "hearts").map((s) => s.id)).toEqual(["heart-filled", "heart-outline"]);
    const counts = stickerCategories(list)
      .slice(1)
      .map((c) => stickersIn(list, c).length);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(list.length);
    expect(stickersIn(list, "nope")).toEqual([]);
  });

  it("an unknown category gets a capitalised label", () => {
    expect(categoryLabel("food")).toBe("Food");
  });
});

describe("tints", () => {
  it("key null as original and colours by value", () => {
    expect(tintKey(null)).toBe("original");
    expect(tintKey(RED)).toBe("255,59,48,255");
    expect(sameTint({ ...RED }, RED)).toBe(true);
    expect(sameTint(null, RED)).toBe(false);
    expect(sameTint(null, null)).toBe(true);
  });

  it("are about eight distinct swatches", () => {
    expect(TINTS.length).toBe(8);
    expect(new Set(TINTS.map(tintKey)).size).toBe(TINTS.length);
  });

  it("thumbnail keys are by id and tint; one that cannot be tinted ignores the tint", () => {
    expect(thumbKey(HEART, null)).toBe("heart-filled|original");
    expect(thumbKey(HEART, RED)).toBe("heart-filled|255,59,48,255");
    expect(thumbKey(ARROW, RED)).not.toBe(thumbKey(HEART, RED));
    const plain = info("photo-ish", "doodles", 1, false);
    expect(thumbKey(plain, RED)).toBe(thumbKey(plain, null));
    expect(effectiveTint(plain, RED)).toBeNull();
  });
});

describe("thumbLayer", () => {
  it("is THUMB_SIDE on its longer side at the catalogue aspect, tinted", () => {
    const wide = thumbLayer(ARROW, RED);
    expect(wide.kind).toEqual({ type: "sticker", sticker: "arrow-straight", tint: RED });
    expect([wide.transform.width, wide.transform.height]).toEqual([THUMB_SIDE, THUMB_SIDE / 3]);
    const tall = thumbLayer(TALL, null);
    expect(tall.transform.height).toBe(THUMB_SIDE);
    expect(tall.transform.width).toBeCloseTo(THUMB_SIDE * 0.4, 9);
  });

  it("is the same layer every time (the core's preview file is reused)", () => {
    expect(thumbLayer(HEART, RED)).toEqual(thumbLayer(HEART, RED));
  });

  it("a bad aspect counts as square", () => {
    const t = thumbLayer(info("odd", "doodles", Number.NaN), null).transform;
    expect([t.width, t.height]).toEqual([THUMB_SIDE, THUMB_SIDE]);
  });
});

describe("swapSticker", () => {
  const placed = (): Layer => {
    const l = newStickerLayer(SQUARE, [500, 600], 1000, RED);
    return { ...l, transform: { ...l.transform, rotationDeg: 20, flipX: true } };
  };

  it("keeps the centre, height, rotation, flips and tint; the width follows the aspect", () => {
    const l = placed();
    const out = swapSticker(l, ARROW);
    expect(out.kind).toEqual({ type: "sticker", sticker: "arrow-straight", tint: RED });
    expect(out.transform).toEqual({ ...l.transform, width: l.transform.height * 3 });
    expect(out.id).toBe(l.id);
    const tall = swapSticker(l, TALL);
    expect(tall.transform.height).toBe(l.transform.height);
    expect(tall.transform.width).toBeCloseTo(l.transform.height * 0.4, 9);
    expect([tall.transform.cx, tall.transform.cy]).toEqual([500, 600]);
  });

  it("keeps the box exactly when the aspect is the same", () => {
    const l = placed();
    const out = swapSticker(l, info("flower", "doodles", 1));
    expect(out.kind).toEqual({ type: "sticker", sticker: "flower", tint: RED });
    expect(out.transform).toEqual(l.transform);
  });

  it("is the layer itself for the same sticker or a layer that is not a sticker", () => {
    const l = placed();
    expect(swapSticker(l, SQUARE)).toBe(l);
    const shape: Layer = { ...l, kind: { type: "shape", shape: "rect", fill: RED } };
    expect(swapSticker(shape, ARROW)).toBe(shape);
  });
});

/** A render the test finishes by hand. */
function manualRender() {
  const calls: { layer: Layer; resolve(path: string): void; reject(e: unknown): void }[] = [];
  const render = (layer: Layer) =>
    new Promise<string>((resolve, reject) => {
      calls.push({ layer, resolve, reject });
    });
  return { calls, render };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const job = (s: StickerInfo, tint: Rgba8 | null = null) => ({ key: thumbKey(s, tint), layer: thumbLayer(s, tint) });

describe("ThumbQueue", () => {
  it("renders one at a time, in order", async () => {
    const { calls, render } = manualRender();
    const q = new ThumbQueue(render);
    q.want([job(ARROW), job(HEART), job(TALL)]);
    await flush();
    expect(calls.map((c) => c.layer.kind)).toEqual([thumbLayer(ARROW, null).kind]);
    calls[0].resolve("/a.png");
    await flush();
    expect(calls).toHaveLength(2);
    expect(q.path(thumbKey(ARROW, null))).toBe("/a.png");
    calls[1].resolve("/h.png");
    await flush();
    calls[2].resolve("/t.png");
    await flush();
    expect(calls).toHaveLength(3);
    expect(q.path(thumbKey(TALL, null))).toBe("/t.png");
  });

  it("caches by key for the session and tells listeners", async () => {
    const { calls, render } = manualRender();
    const q = new ThumbQueue(render);
    let told = 0;
    const off = q.subscribe(() => told++);
    q.want([job(HEART)]);
    await flush();
    calls[0].resolve("/h.png");
    await flush();
    expect([told, q.version]).toEqual([1, 1]);
    q.want([job(HEART), job(HEART)]);
    await flush();
    expect(calls).toHaveLength(1);
    // Another tint is another thumbnail.
    q.want([job(HEART, RED)]);
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[1].layer.kind).toEqual({ type: "sticker", sticker: "heart-filled", tint: RED });
    off();
    calls[1].resolve("/h-red.png");
    await flush();
    expect(told).toBe(1);
    expect(q.path(thumbKey(HEART, null))).toBe("/h.png");
  });

  it("a new wish replaces what was waiting, not what is running", async () => {
    const { calls, render } = manualRender();
    const q = new ThumbQueue(render);
    q.want([job(ARROW), job(HEART), job(TALL)]);
    await flush();
    q.want([job(ARROW, RED), job(SQUARE, RED), job(ARROW)]);
    await flush();
    expect(calls).toHaveLength(1);
    calls[0].resolve("/a.png");
    await flush();
    calls[1].resolve("/a-red.png");
    await flush();
    calls[2].resolve("/s-red.png");
    await flush();
    expect(calls.map((c) => c.layer.kind)).toEqual([
      thumbLayer(ARROW, null).kind,
      thumbLayer(ARROW, RED).kind,
      thumbLayer(SQUARE, RED).kind,
    ]);
    expect(q.path(thumbKey(HEART, null))).toBeUndefined();
  });

  it("nothing wanted stops after the render in flight", async () => {
    const { calls, render } = manualRender();
    const q = new ThumbQueue(render);
    q.want([job(ARROW), job(HEART)]);
    await flush();
    q.want([]);
    calls[0].resolve("/a.png");
    await flush();
    expect(calls).toHaveLength(1);
  });

  it("a failure is reported, not asked again, and the queue goes on", async () => {
    const { calls, render } = manualRender();
    const errors: unknown[] = [];
    const q = new ThumbQueue(render, (e) => errors.push(e));
    q.want([job(ARROW), job(HEART)]);
    await flush();
    calls[0].reject("render failed");
    await flush();
    expect(errors).toEqual(["render failed"]);
    expect(q.hasFailed(thumbKey(ARROW, null))).toBe(true);
    expect(calls).toHaveLength(2);
    calls[1].resolve("/h.png");
    await flush();
    q.want([job(ARROW)]);
    await flush();
    expect(calls).toHaveLength(2);
  });
});
