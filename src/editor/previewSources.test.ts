// Core-drawn previews (plan B4, risk 3; Slice C P3, P9): one render in flight
// per layer with the newest wish next (latest wins), no re-render mid-gesture
// when only the box changed, and failures in plain words; the same loader for
// text, stickers and fills; derived photos for a filter or blur; small views
// (thumbnails, the strip) ask for what is missing. The Tauri bridge is the
// in-memory fake; image decoding is stubbed (Node has no Image or ImageBitmap).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The fake bridge first: the mock factory below needs it before anything
// that imports the bridge is evaluated.
import { backend, emptyProject, fakeTauriCore } from "../test/fakeBackend";
import { GENERIC_ERROR } from "../app/errors";
import type { ImageAdjust, Layer, LayerKind } from "../core/types";
import { PreviewSources } from "./previewSources";
import { useEditor } from "./store";
import { defaultTextLayer } from "./textOps";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);

class FakeImage {
  decoding = "";
  src = "";
  naturalWidth = 10;
  naturalHeight = 10;
  decode() {
    return Promise.resolve();
  }
}

interface Pending {
  layer: Layer;
  scale?: number;
  longEdge?: number;
  resolve(path: string): void;
  reject(e: unknown): void;
}
/** Every `render_layer_preview` call, each answered when the test says. */
let renders: Pending[] = [];
/** Every `render_image_preview` call, likewise. */
let derived: Pending[] = [];

beforeEach(() => {
  backend.reset();
  renders = [];
  derived = [];
  backend.handlers.render_layer_preview = (args) =>
    new Promise<string>((resolve, reject) => {
      renders.push({ layer: args.layer as Layer, scale: args.scale as number, resolve, reject });
    });
  backend.handlers.render_image_preview = (args) =>
    new Promise<string>((resolve, reject) => {
      derived.push({ layer: args.layer as Layer, longEdge: args.longEdge as number, resolve, reject });
    });
  vi.stubGlobal("Image", FakeImage);
  vi.stubGlobal("ImageBitmap", class {});
  vi.stubGlobal("createImageBitmap", async () => ({ width: bitmapSize, height: bitmapSize, close() {} }));
  useEditor.getState().loadProject(emptyProject("p0"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Side of every decoded bitmap. */
let bitmapSize = 10;
beforeEach(() => {
  bitmapSize = 10;
});

function hello(): Layer {
  const l = defaultTextLayer(540, 675, 1080);
  if (l.kind.type !== "text") throw new Error("not text");
  return { ...l, kind: { ...l.kind, text: "Hello" } };
}
const withText = (l: Layer, text: string): Layer => (l.kind.type === "text" ? { ...l, kind: { ...l.kind, text } } : l);
const wider = (l: Layer): Layer => ({ ...l, transform: { ...l.transform, width: l.transform.width * 1.5 } });

/** A source with `layer` rendered and cached. */
async function rendered(layer: Layer) {
  const sources = new PreviewSources();
  expect(sources.text(layer)).toBeNull();
  renders[0].resolve("/cache/text/a.png");
  await flush();
  expect(sources.text(layer)).not.toBeNull();
  return sources;
}

describe("text previews", () => {
  it("mid-gesture, a new box alone keeps the old bitmap; outside a gesture it re-renders", async () => {
    const layer = hello();
    const sources = await rendered(layer);
    expect(renders).toHaveLength(1);

    useEditor.getState().beginGesture();
    const hit = sources.text(wider(layer));
    expect(hit).not.toBeNull();
    expect(renders).toHaveLength(1);

    // The kind changed (typing, a baked scale): render even mid-gesture.
    sources.text(withText(wider(layer), "Hello!"));
    expect(renders).toHaveLength(2);
    useEditor.getState().cancelGesture();

    renders[1].resolve("/cache/text/b.png");
    await flush();
    // Same kind, new box, no gesture: re-render.
    sources.text(wider(wider(withText(layer, "Hello!"))));
    expect(renders).toHaveLength(3);
  });

  it("one render in flight per layer; the newest wish goes next, the ones between never", async () => {
    const layer = hello();
    const sources = new PreviewSources();
    sources.text(layer);
    sources.text(withText(layer, "H"));
    sources.text(withText(layer, "He"));
    sources.text(withText(layer, "Hel"));
    expect(renders).toHaveLength(1);

    renders[0].resolve("/cache/text/a.png");
    await flush();
    // Started on landing, without waiting for a redraw.
    expect(renders).toHaveLength(2);
    expect(renders[1].layer.kind).toMatchObject({ text: "Hel" });
  });

  it("redraws while a render is in flight do not render it again once it lands", async () => {
    const layer = hello();
    const sources = new PreviewSources();
    sources.raster(layer);
    sources.raster(layer);
    sources.raster(layer);
    renders[0].resolve("/cache/text/a.png");
    await flush();
    expect(renders).toHaveLength(1);
  });

  it("a failure shows plain words, logs the raw error, and the newest wish still goes", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const errors: string[] = [];
    const sources = new PreviewSources();
    sources.onError = (m) => errors.push(m);
    const layer = hello();
    sources.text(layer);
    sources.text(withText(layer, "Hey"));

    renders[0].reject("text: shaping failed");
    await flush();

    expect(errors).toEqual([GENERIC_ERROR]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Text preview"), "text: shaping failed");
    expect(renders).toHaveLength(2);
    // The failed render is not asked for again.
    sources.text(layer);
    renders[1].resolve("/cache/text/b.png");
    await flush();
    expect(renders).toHaveLength(2);
  });
});

const withKind = (l: Layer, kind: LayerKind): Layer => ({ ...l, id: kind.type, kind });
const sticker = (): Layer => withKind(hello(), { type: "sticker", sticker: "heart", tint: null });
const fill = (): Layer =>
  withKind(hello(), {
    type: "fill",
    fill: { type: "paper", base: { r: 240, g: 236, b: 228, a: 255 }, seed: 7 },
  });

describe("sticker and fill previews", () => {
  it("go through the same loader as text, one in flight per layer, latest wins", async () => {
    const sources = new PreviewSources();
    const s = sticker();
    expect(sources.raster(s)).toBeNull();
    sources.raster(withKind(s, { type: "sticker", sticker: "star", tint: null }));
    sources.raster(withKind(s, { type: "sticker", sticker: "arrow", tint: null }));
    expect(sources.raster(fill())).toBeNull();
    // One for the sticker, one for the fill: different layers do not wait on each other.
    expect(renders.map((r) => r.layer.kind.type)).toEqual(["sticker", "fill"]);

    renders[0].resolve("/cache/previews/a.png");
    await flush();
    expect(renders).toHaveLength(3);
    expect(renders[2].layer.kind).toMatchObject({ sticker: "arrow" });
    expect(sources.raster(withKind(s, { type: "sticker", sticker: "arrow", tint: null }))).toMatchObject({
      boxWidth: s.transform.width,
    });
    // Not drawn by the core: no bitmap, no render.
    expect(sources.raster(withKind(s, { type: "shape", shape: "rect", fill: { r: 0, g: 0, b: 0, a: 255 } }))).toBeNull();
    expect(renders).toHaveLength(3);
  });

  it("a failure names the kind in the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sources = new PreviewSources();
    sources.raster(fill());
    renders[0].reject("fill: bad");
    await flush();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Background preview"), "fill: bad");
  });
});

describe("small views (forScale)", () => {
  it("ask for a layer render when nothing is cached: text thumbnails are not blank", async () => {
    const sources = new PreviewSources();
    const thumbs = sources.forScale(0.05);
    const layer = hello();
    expect(thumbs.raster(layer)).toBeNull();
    expect(renders).toHaveLength(1);
    expect(renders[0].scale).toBe(0.125);
    // Already on its way: not asked again.
    expect(thumbs.raster(layer)).toBeNull();
    expect(renders).toHaveLength(1);

    renders[0].resolve("/cache/text/a.png");
    await flush();
    expect(thumbs.raster(layer)).not.toBeNull();
    // Cached at any size (or a stale text) is enough for a thumbnail.
    expect(thumbs.raster(withText(layer, "Bye"))).not.toBeNull();
    expect(renders).toHaveLength(1);
  });

  it("never replace the canvas's render with their own", async () => {
    const sources = new PreviewSources();
    sources.pxPerWorld = 1;
    const layer = hello();
    sources.raster(layer);
    sources.forScale(0.05).raster(layer);
    expect(renders.map((r) => r.scale)).toEqual([1]);
    renders[0].resolve("/cache/text/a.png");
    await flush();
    expect(renders).toHaveLength(1);
  });

  it("ask for a derived photo when none is cached", async () => {
    const sources = new PreviewSources();
    const layer = photo({ filter: "warm", amount: 1, blur: 0 });
    const thumbs = sources.forScale(0.05);
    expect(thumbs.adjusted(layer)).toBeNull();
    expect(thumbs.adjusted(layer)).toBeNull();
    expect(derived).toHaveLength(1);
    derived[0].resolve("/cache/previews/img_a.jpg");
    await flush();
    expect(thumbs.adjusted(layer)).not.toBeNull();
    expect(derived).toHaveLength(1);
  });
});

function photo(adjust: ImageAdjust | null, id = "p1"): Layer {
  return {
    ...hello(),
    id,
    kind: { type: "image", asset: "a".repeat(64), srcWidth: 4000, srcHeight: 3000, crop: { x: 0, y: 0, w: 1, h: 1 }, adjust },
    transform: { cx: 540, cy: 675, width: 800, height: 600, rotationDeg: 0, flipX: false, flipY: false },
  };
}

describe("derived photos (filter, blur)", () => {
  it("are asked for only with a filter or blur, at the proxy's decode bucket", async () => {
    const sources = new PreviewSources();
    sources.pxPerWorld = 0.5;
    expect(sources.adjusted(photo(null))).toBeNull();
    expect(sources.adjusted(photo({ filter: null, amount: 1, blur: 0 }))).toBeNull();
    expect(derived).toHaveLength(0);

    expect(sources.adjusted(photo({ filter: "mono", amount: 1, blur: 0 }))).toBeNull();
    // 800 local px × 0.5 = 400 px on screen → the 512 bucket, as for the proxy.
    expect(derived.map((d) => d.longEdge)).toEqual([512]);
    bitmapSize = 512;
    derived[0].resolve("/cache/previews/img_a.jpg");
    await flush();
    expect(sources.adjusted(photo({ filter: "mono", amount: 1, blur: 0 }))).toMatchObject({ width: 512 });
    expect(derived).toHaveLength(1);
  });

  it("a blurred photo asks one fixed size whatever the zoom", async () => {
    const sources = new PreviewSources();
    const blurred = photo({ filter: null, amount: 0, blur: 0.02 });
    sources.adjusted(blurred);
    expect(derived.map((d) => d.longEdge)).toEqual([1024]);
    // The core made it smaller than asked: that is all there is, never ask again.
    bitmapSize = 400;
    derived[0].resolve("/cache/previews/img_b.jpg");
    await flush();
    sources.pxPerWorld = 4;
    expect(sources.adjusted(blurred)).toMatchObject({ width: 400 });
    expect(derived).toHaveLength(1);
  });

  it("are shared by layers showing the same photo the same way", async () => {
    const sources = new PreviewSources();
    const adjust: ImageAdjust = { filter: "noir", amount: 0.5, blur: 0 };
    sources.adjusted(photo(adjust, "p1"));
    derived[0].resolve("/cache/previews/img_a.jpg");
    await flush();
    expect(sources.adjusted(photo(adjust, "p2"))).not.toBeNull();
    expect(derived).toHaveLength(1);
  });

  it("one in flight per layer, latest wins, and the last one stays on screen meanwhile", async () => {
    const sources = new PreviewSources();
    const at = (amount: number) => photo({ filter: "vivid", amount, blur: 0 });
    sources.adjusted(at(0.2));
    derived[0].resolve("/cache/previews/img_02.jpg");
    await flush();
    const first = sources.adjusted(at(0.2));
    expect(first).not.toBeNull();

    // A slider drag: the first change starts, the rest wait and only the newest goes.
    expect(sources.adjusted(at(0.3))).toBe(first);
    sources.adjusted(at(0.4));
    sources.adjusted(at(0.5));
    expect(derived.map((d) => d.layer.kind.type === "image" && d.layer.kind.adjust?.amount)).toEqual([0.2, 0.3]);
    derived[1].resolve("/cache/previews/img_03.jpg");
    await flush();
    expect(derived.map((d) => d.layer.kind.type === "image" && d.layer.kind.adjust?.amount)).toEqual([0.2, 0.3, 0.5]);
    // Still not the newest, but the closest there is.
    const second = sources.adjusted(at(0.5));
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it("a failure shows plain words and is not asked for again", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const errors: string[] = [];
    const sources = new PreviewSources();
    sources.onError = (m) => errors.push(m);
    const layer = photo({ filter: "golden", amount: 1, blur: 0 });
    sources.adjusted(layer);
    derived[0].reject("proxy missing");
    await flush();
    expect(errors).toEqual([GENERIC_ERROR]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Photo style preview"), "proxy missing");
    sources.adjusted(layer);
    expect(derived).toHaveLength(1);
  });
});
