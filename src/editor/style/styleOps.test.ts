// The Style sheet's pure edits (shape, frame, filter) and its filter
// thumbnail queue. The bridge is the in-memory fake (src/test/fakeBackend.ts);
// the mask paths are the real core's through wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The fake bridge first: the mock factory below needs it before anything
// that imports the bridge is evaluated.
import { asset, backend, emptyProject, fakeTauriCore } from "../../test/fakeBackend";
import { initGeometrySync, maskPath } from "../../core/geometry";
import { renderImagePreview } from "../../core/ipc";
import type { FilterId, Frame, ImageAdjust, Layer, Mask } from "../../core/types";
import { newImageLayer, updateLayer } from "../layerOps";
import { useEditor } from "../store";
import {
  FRAME_CREAM,
  FRAME_DEFAULT_SIZE,
  FilterThumbs,
  filterOf,
  filterProbe,
  ROUNDED_FRACTION,
  scaleMask,
  SHAPES,
  shapeMask,
  shapeOf,
  svgPath,
  THUMB_EDGE,
  withFilter,
  withFilterAmount,
  withFrameColor,
  withFrameSize,
  withFrameStyle,
  withShape,
} from "./styleOps";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);

beforeAll(() => {
  initGeometrySync(readFileSync(fileURLToPath(new URL("../../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))));
});
beforeEach(() => backend.reset());

/** A 400 × 500 photo layer, with `mask`, `frame` and `adjust` as given. */
function photo(opts: { mask?: Mask | null; frame?: Frame | null; adjust?: ImageAdjust | null } = {}): Layer {
  return newImageLayer(asset(1), { x: 0, y: 0, w: 400, h: 500 }, { x: 0, y: 0, w: 1, h: 1 }, opts);
}

const adjustOf = (l: Layer) => (l.kind.type === "image" ? l.kind.adjust : undefined);
const thin: Frame = { style: "thin", color: { r: 0, g: 0, b: 0, a: 255 }, size: 0.1 };

describe("shape", () => {
  it("maps every choice to its mask", () => {
    expect(shapeMask("none", 400, 500)).toBeNull();
    expect(shapeMask("rounded", 400, 500)).toEqual({ type: "roundedRect", radius: ROUNDED_FRACTION * 400 });
    expect(shapeMask("rounded", -600, 300)).toEqual({ type: "roundedRect", radius: ROUNDED_FRACTION * 300 });
    expect(shapeMask("oval", 400, 500)).toEqual({ type: "ellipse" });
    expect(shapeMask("arch", 400, 500)).toEqual({ type: "arch" });
    expect(shapeMask("blob0", 400, 500)).toEqual({ type: "blob", variant: 0 });
    expect(shapeMask("blob1", 400, 500)).toEqual({ type: "blob", variant: 1 });
    expect(shapeMask("blob2", 400, 500)).toEqual({ type: "blob", variant: 2 });
  });

  it("reads every mask back as the shape that made it; a custom path as none of them", () => {
    for (const { shape } of SHAPES) expect(shapeOf(shapeMask(shape, 400, 500))).toBe(shape);
    expect(shapeOf({ type: "rect" })).toBe("none");
    expect(shapeOf({ type: "roundedRect", radius: 0 })).toBe("none");
    expect(shapeOf({ type: "blob", variant: 4 })).toBe("blob1");
    expect(shapeOf({ type: "path", commands: [] })).toBeNull();
  });

  it("sets the mask, and a second tap on the same shape changes nothing", () => {
    const l = withShape(photo(), "oval");
    expect(l.mask).toEqual({ type: "ellipse" });
    expect(withShape(l, "oval")).toBe(l);
    // A collage's own rounded corners show as Rounded: tapping it keeps their radius.
    const rounded = photo({ mask: { type: "roundedRect", radius: 12 } });
    expect(withShape(rounded, "rounded")).toBe(rounded);
    expect(withShape(l, "none").mask).toBeNull();
  });

  it("takes off a frame that ignores the mask, keeps a thin one", () => {
    const polaroid: Frame = { ...thin, style: "polaroid" };
    expect(withShape(photo({ frame: polaroid }), "arch")).toMatchObject({ mask: { type: "arch" }, frame: null });
    expect(withShape(photo({ frame: thin }), "arch")).toMatchObject({ mask: { type: "arch" }, frame: thin });
    // None keeps whatever frame there is.
    const l = photo({ mask: { type: "ellipse" }, frame: polaroid });
    expect(withShape(l, "none")).toMatchObject({ mask: null, frame: polaroid });
  });

  it("draws the icons from the core's path, scaled with their box", () => {
    const d = svgPath(maskPath({ type: "ellipse" }, 40, 50));
    expect(d.startsWith("M40 25C")).toBe(true);
    expect(d.endsWith("Z")).toBe(true);
    expect(scaleMask({ type: "roundedRect", radius: 40 }, 0.1)).toEqual({ type: "roundedRect", radius: 4 });
    expect(scaleMask({ type: "path", commands: [{ op: "moveTo", x: 10, y: 20 }, { op: "close" }] }, 0.5)).toEqual({
      type: "path",
      commands: [{ op: "moveTo", x: 5, y: 10 }, { op: "close" }],
    });
  });
});

describe("frame", () => {
  it("a first frame is cream at its style's default size", () => {
    for (const style of ["thin", "film", "polaroid", "torn"] as const) {
      expect(withFrameStyle(photo(), style).frame).toEqual({ style, color: FRAME_CREAM, size: FRAME_DEFAULT_SIZE[style] });
    }
    expect(FRAME_DEFAULT_SIZE).toEqual({ thin: 0.04, polaroid: 0.06, film: 0.08, torn: 0.05 });
  });

  it("film, polaroid and torn clear the mask; thin keeps it", () => {
    const masked = photo({ mask: { type: "arch" } });
    expect(withFrameStyle(masked, "film").mask).toBeNull();
    expect(withFrameStyle(masked, "polaroid").mask).toBeNull();
    expect(withFrameStyle(masked, "torn").mask).toBeNull();
    expect(withFrameStyle(masked, "thin").mask).toEqual({ type: "arch" });
  });

  it("a new style keeps the colour; the same style changes nothing; None takes the frame off", () => {
    const l = photo({ frame: thin });
    expect(withFrameStyle(l, "polaroid").frame).toEqual({ style: "polaroid", color: thin.color, size: 0.06 });
    expect(withFrameStyle(l, "thin")).toBe(l);
    expect(withFrameStyle(l, null).frame).toBeNull();
    expect(withFrameStyle(photo(), null).frame).toBeNull();
  });

  it("colour and size change the frame only, and need one", () => {
    const l = photo({ frame: thin });
    const white = { r: 255, g: 255, b: 255, a: 255 };
    expect(withFrameColor(l, white).frame).toEqual({ ...thin, color: white });
    expect(withFrameColor(l, thin.color)).toBe(l);
    expect(withFrameSize(l, 0.07).frame).toEqual({ ...thin, size: 0.07 });
    expect(withFrameSize(l, 9).frame?.size).toBe(0.25);
    const bare = photo();
    expect(withFrameColor(bare, white)).toBe(bare);
    expect(withFrameSize(bare, 0.05)).toBe(bare);
  });
});

describe("filter", () => {
  it("a filter is at full strength and keeps the blur", () => {
    expect(adjustOf(withFilter(photo(), "mono"))).toEqual({ filter: "mono", amount: 1, blur: 0 });
    const blurred = photo({ adjust: { filter: null, amount: 1, blur: 0.02 } });
    expect(adjustOf(withFilter(blurred, "warm"))).toEqual({ filter: "warm", amount: 1, blur: 0.02 });
    // Another filter starts at full strength again, as its thumbnail shows it.
    const half = photo({ adjust: { filter: "film", amount: 0.5, blur: 0.02 } });
    expect(adjustOf(withFilter(half, "noir"))).toEqual({ filter: "noir", amount: 1, blur: 0.02 });
    expect(withFilter(half, "film")).toBe(half);
  });

  it("None keeps a blur (as the background's blur-only adjust), else drops the adjust", () => {
    expect(adjustOf(withFilter(photo({ adjust: { filter: "vivid", amount: 0.4, blur: 0.03 } }), null))).toEqual({
      filter: null,
      amount: 1,
      blur: 0.03,
    });
    expect(adjustOf(withFilter(photo({ adjust: { filter: "vivid", amount: 1, blur: 0 } }), null))).toBeNull();
    const plain = photo();
    expect(withFilter(plain, null)).toBe(plain);
  });

  it("the amount changes the filter's strength only, clamped, keeping the blur", () => {
    const l = photo({ adjust: { filter: "golden", amount: 1, blur: 0.01 } });
    expect(adjustOf(withFilterAmount(l, 0.35))).toEqual({ filter: "golden", amount: 0.35, blur: 0.01 });
    expect(adjustOf(withFilterAmount(l, -2))).toEqual({ filter: "golden", amount: 0, blur: 0.01 });
    expect(withFilterAmount(l, 1)).toBe(l);
    const blurOnly = photo({ adjust: { filter: null, amount: 1, blur: 0.01 } });
    expect(withFilterAmount(blurOnly, 0.5)).toBe(blurOnly);
    expect(filterOf(l)).toBe("golden");
    expect(filterOf(blurOnly)).toBeNull();
  });

  it("not a photo: nothing changes", () => {
    const text = { ...photo(), kind: { type: "sticker", sticker: "star", tint: null } } as Layer;
    expect(withFilter(text, "mono")).toBe(text);
    expect(withFilterAmount(text, 0.5)).toBe(text);
  });

  it("an amount drag is one step, blur kept", () => {
    const l = photo({ adjust: { filter: "matte", amount: 1, blur: 0.02 } });
    const s = () => useEditor.getState();
    s().loadProject({ ...emptyProject("p-style"), layers: [l] });
    s().beginGesture();
    for (const a of [0.9, 0.6, 0.3]) s().liveEdit((p) => updateLayer(p, l.id, (x) => withFilterAmount(x, a)));
    s().endGesture("Change filter strength");
    expect(adjustOf(s().project!.layers[0])).toEqual({ filter: "matte", amount: 0.3, blur: 0.02 });
    expect(s().undoLabel).toBe("Change filter strength");
    s().undo();
    expect(adjustOf(s().project!.layers[0])).toEqual({ filter: "matte", amount: 1, blur: 0.02 });
    expect(s().canUndo).toBe(false);
  });
});

describe("filter thumbnails", () => {
  const FILTERS: FilterId[] = ["warm", "cool", "mono"];

  /** A render that waits until the test settles it, logging what it was asked. */
  function controlled() {
    const asked: { filter: FilterId | null | undefined; edge: number; settle(url: string | Error): void }[] = [];
    const render = (probe: Layer, edge: number) =>
      new Promise<string>((resolve, reject) => {
        const filter = probe.kind.type === "image" ? probe.kind.adjust?.filter : undefined;
        asked.push({ filter, edge, settle: (u) => (u instanceof Error ? reject(u) : resolve(u)) });
      });
    return { asked, render };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("renders the photo at full strength, sharp, at 128 px", () => {
    const l = photo({ adjust: { filter: "film", amount: 0.3, blur: 0.05 } });
    expect(adjustOf(filterProbe(l, "noir"))).toEqual({ filter: "noir", amount: 1, blur: 0 });
    expect(THUMB_EDGE).toBe(128);
  });

  it("asks one at a time, in order, and keeps each for the session", async () => {
    const { asked, render } = controlled();
    const changed = vi.fn();
    const q = new FilterThumbs(render, changed);
    const l = photo();
    const a = asset(1).asset;
    q.want(l, FILTERS);
    expect(asked.map((x) => x.filter)).toEqual(["warm"]);
    expect(asked[0].edge).toBe(128);
    expect(q.get(a, "warm")).toBeUndefined();

    asked[0].settle("u-warm");
    await tick();
    expect(q.get(a, "warm")).toBe("u-warm");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(asked.map((x) => x.filter)).toEqual(["warm", "cool"]);

    asked[1].settle(new Error("decode"));
    await tick();
    expect(q.get(a, "cool")).toBeNull();
    asked[2].settle("u-mono");
    await tick();
    expect(asked).toHaveLength(3);

    // Reopened: everything made (or failed) is kept; nothing is asked again.
    q.want(l, FILTERS);
    await tick();
    expect(asked).toHaveLength(3);
  });

  it("a new want replaces what waits; the render on its way still lands", async () => {
    const { asked, render } = controlled();
    const q = new FilterThumbs(render);
    q.want(photo(), FILTERS);
    q.want(null, []);
    asked[0].settle("u-warm");
    await tick();
    expect(asked).toHaveLength(1);
    expect(q.get(asset(1).asset, "warm")).toBe("u-warm");

    // Another photo: its own thumbnails, keyed by its asset.
    const other = newImageLayer(asset(2), { x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 0, w: 1, h: 1 });
    q.want(other, ["warm"]);
    expect(asked).toHaveLength(2);
    asked[1].settle("u2-warm");
    await tick();
    expect(q.get(asset(2).asset, "warm")).toBe("u2-warm");
    expect(q.get(asset(1).asset, "warm")).toBe("u-warm");
  });

  it("through the bridge: one render_image_preview per filter, none twice", async () => {
    const q = new FilterThumbs((probe, edge) => renderImagePreview(probe, edge));
    const l = photo();
    q.want(l, FILTERS);
    q.want(l, FILTERS);
    for (let i = 0; i < 5; i++) await tick();
    expect(backend.calls).toEqual(["render_image_preview", "render_image_preview", "render_image_preview"]);
    expect(q.get(asset(1).asset, "mono")).toBe(`/cache/previews/img_${l.id}_128.jpg`);
  });
});
