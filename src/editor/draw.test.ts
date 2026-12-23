// `hidden` (plan B2) is enforced in two places only: the core's
// `layers_on_slide` and the first line of `drawLayer`. A hidden layer must not
// touch the context at all, whatever its kind. A drawn layer follows the
// core's raster order (render.rs `rasterize_layer`): mask clip, frame clip
// (even-odd), content, frame paper (even-odd). Needs `pnpm wasm` first.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { initGeometrySync } from "../core/geometry";
import type { Frame, FrameGeometry, ImageAdjust, Layer, LayerKind, Matrix } from "../core/types";
import { type Bitmap, drawLayer, type DrawSources, isAdjusted } from "./draw";

// The frame paths are lane C1's; these tests fix them so the order is what is checked.
const frameGeom = vi.hoisted(() => ({ value: { clip: null, paper: [] } as FrameGeometry }));
vi.mock("../core/geometry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/geometry")>()),
  frameGeometry: () => frameGeom.value,
}));

const VIEW: Matrix = [1, 0, 0, 1, 0, 0];

/** A 2D context that records every method call (with its string arguments) and property write. */
function recordingContext(extra: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const ctx = new Proxy({ ...extra } as Record<string | symbol, unknown>, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "globalAlpha") return 1;
      if (key === "getTransform") return () => (calls.push("getTransform"), VIEW);
      return (...args: unknown[]) => {
        const words = args.filter((a) => typeof a === "string");
        calls.push(words.length ? `${String(key)}(${words.join(",")})` : String(key));
      };
    },
    set(target, key, value) {
      calls.push(`set ${String(key)}`);
      target[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const bitmap = (tag: string): Bitmap => ({ source: { tag } as unknown as CanvasImageSource, width: 10, height: 10 });

const sources: DrawSources = {
  image: () => bitmap("proxy"),
  adjusted: () => bitmap("derived"),
  raster: () => ({ ...bitmap("raster"), scale: 1, boxWidth: 10, boxHeight: 10 }),
};

const black = { r: 0, g: 0, b: 0, a: 255 };
const image = (adjust: ImageAdjust | null = null): LayerKind => ({
  type: "image",
  asset: "a",
  srcWidth: 10,
  srcHeight: 10,
  crop: { x: 0, y: 0, w: 1, h: 1 },
  adjust,
});
const KINDS: LayerKind[] = [
  { type: "shape", shape: "rect", fill: black },
  image(),
  {
    type: "text",
    text: "Hi",
    font: "Inter",
    fontSize: 96,
    lineHeight: 1.2,
    color: black,
    align: "left",
    weight: 400,
    outline: null,
    shadow: null,
  },
  { type: "sticker", sticker: "heart", tint: null },
  { type: "fill", fill: { type: "linear", from: black, to: black, angleDeg: 0 } },
];

function layer(kind: LayerKind, flags: Partial<Pick<Layer, "hidden" | "locked" | "frame" | "opacity" | "blend">> = {}): Layer {
  return {
    id: kind.type,
    kind,
    transform: { cx: 50, cy: 50, width: 10, height: 10, rotationDeg: 0, flipX: false, flipY: false },
    opacity: flags.opacity ?? 1,
    blend: flags.blend ?? "normal",
    mask: { type: "ellipse" },
    locked: flags.locked ?? false,
    hidden: flags.hidden ?? false,
    frame: flags.frame ?? null,
  };
}

const frame = (): Frame => ({ style: "polaroid", color: { r: 250, g: 250, b: 245, a: 255 }, size: 0.08 });
const SQUARE = [
  { op: "moveTo", x: 0, y: 0 },
  { op: "lineTo", x: 10, y: 0 },
  { op: "lineTo", x: 10, y: 10 },
  { op: "close" },
] as FrameGeometry["paper"];

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url));
  initGeometrySync(readFileSync(wasmPath));
});

afterEach(() => {
  frameGeom.value = { clip: null, paper: [] };
  vi.unstubAllGlobals();
});

/** The calls that make pixels or change the clip, in order. */
const painting = (calls: string[]) =>
  calls.filter((c) => /^(clip|fill|drawImage|fillRect)\b/.test(c) || c.startsWith("set fillStyle"));

describe("drawLayer", () => {
  it.each(KINDS.map((k) => [k.type, k] as const))("a hidden %s layer makes no context calls", (_, kind) => {
    const { ctx, calls } = recordingContext();
    drawLayer(ctx, layer(kind, { hidden: true }), sources, VIEW);
    drawLayer(ctx, layer(kind, { hidden: true, locked: true }), sources, VIEW);
    drawLayer(ctx, layer(kind, { hidden: true, frame: frame() }), sources, VIEW);
    expect(calls).toEqual([]);
  });

  it.each(KINDS.map((k) => [k.type, k] as const))("a visible (or locked) %s layer is drawn", (_, kind) => {
    for (const locked of [false, true]) {
      const { ctx, calls } = recordingContext();
      drawLayer(ctx, layer(kind, { locked }), sources, VIEW);
      expect(calls).toContain(kind.type === "shape" ? "fill" : "drawImage");
    }
  });

  it("text, sticker and fill all draw the core's bitmap", () => {
    for (const kind of KINDS.filter((k) => k.type !== "shape" && k.type !== "image")) {
      const drawn: unknown[] = [];
      const { ctx } = recordingContext({ drawImage: (src: unknown) => drawn.push(src) });
      drawLayer(ctx, layer(kind), sources, VIEW);
      expect(drawn).toEqual([{ tag: "raster" }]);
    }
  });

  it("a photo with a filter or blur draws the derived image, the proxy until it loads", () => {
    const filtered = image({ filter: "mono", amount: 1, blur: 0 });
    const blurred = image({ filter: null, amount: 0, blur: 0.02 });
    const plain = image({ filter: null, amount: 1, blur: 0 });
    expect([filtered, blurred, plain, image()].map((k) => k.type === "image" && isAdjusted(k))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    const drawnWith = (kind: LayerKind, s: DrawSources) => {
      const drawn: unknown[] = [];
      const { ctx } = recordingContext({ drawImage: (src: unknown) => drawn.push(src) });
      drawLayer(ctx, layer(kind), s, VIEW);
      return drawn;
    };
    expect(drawnWith(filtered, sources)).toEqual([{ tag: "derived" }]);
    expect(drawnWith(blurred, sources)).toEqual([{ tag: "derived" }]);
    expect(drawnWith(plain, sources)).toEqual([{ tag: "proxy" }]);
    expect(drawnWith(filtered, { ...sources, adjusted: () => null })).toEqual([{ tag: "proxy" }]);
  });

  it("without a frame, only the mask clips and nothing is drawn after the content", () => {
    for (const kind of KINDS) {
      const { ctx, calls } = recordingContext();
      drawLayer(ctx, layer(kind), sources, VIEW);
      const p = painting(calls);
      expect(p[0]).toBe("clip");
      expect(p.filter((c) => c.startsWith("clip"))).toEqual(["clip"]);
      expect(p.some((c) => c.includes("evenodd"))).toBe(false);
    }
  });

  it("a frame clips even-odd after the mask, then fills its paper even-odd after the content", () => {
    frameGeom.value = { clip: SQUARE, paper: SQUARE };
    for (const kind of KINDS) {
      const { ctx, calls } = recordingContext();
      drawLayer(ctx, layer(kind, { frame: frame() }), sources, VIEW);
      const content = kind.type === "shape" ? ["set fillStyle", "fill"] : ["drawImage"];
      expect(painting(calls)).toEqual(["clip", "clip(evenodd)", ...content, "set fillStyle", "fill(evenodd)"]);
    }
  });

  it("a frame without a clip or paper (film holes only, or none yet) skips that step", () => {
    frameGeom.value = { clip: null, paper: SQUARE };
    let { ctx, calls } = recordingContext();
    drawLayer(ctx, layer(KINDS[3], { frame: frame() }), sources, VIEW);
    expect(painting(calls)).toEqual(["clip", "drawImage", "set fillStyle", "fill(evenodd)"]);

    frameGeom.value = { clip: SQUARE, paper: [] };
    ({ ctx, calls } = recordingContext());
    drawLayer(ctx, layer(KINDS[3], { frame: frame() }), sources, VIEW);
    expect(painting(calls)).toEqual(["clip", "clip(evenodd)", "drawImage"]);
  });

  it("a framed layer at partial opacity or a blend is drawn whole, then composited once", () => {
    frameGeom.value = { clip: null, paper: SQUARE };
    const scratch = recordingContext();
    const scratchCanvas = { width: 0, height: 0, getContext: () => scratch.ctx };
    vi.stubGlobal("document", { createElement: () => scratchCanvas });
    const drawn: unknown[] = [];
    const main = recordingContext({
      canvas: { width: 40, height: 30 },
      drawImage: (src: unknown) => drawn.push(src),
    });
    drawLayer(main.ctx, layer(KINDS[3], { frame: frame(), opacity: 0.5 }), sources, VIEW);

    // Content and paper on the scratch canvas, at full opacity…
    expect(painting(scratch.calls)).toEqual(["clip", "drawImage", "set fillStyle", "fill(evenodd)"]);
    expect(scratch.calls).not.toContain("set globalAlpha");
    // …then one draw of it onto the canvas, with the layer's opacity and blend.
    expect(drawn).toEqual([scratchCanvas]);
    expect(main.calls).toContain("set globalAlpha");
    expect(painting(main.calls).filter((c) => c.startsWith("clip") || c.startsWith("fill"))).toEqual([]);
    expect(scratchCanvas).toMatchObject({ width: 40, height: 30 });
  });
});
