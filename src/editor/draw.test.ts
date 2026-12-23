// `hidden` (plan B2) is enforced in two places only: the core's
// `layers_on_slide` and the first line of `drawLayer`. A hidden layer must not
// touch the context at all, whatever its kind. Needs `pnpm wasm` first.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { initGeometrySync } from "../core/geometry";
import type { Layer, LayerKind, Matrix } from "../core/types";
import { drawLayer, type DrawSources } from "./draw";

const VIEW: Matrix = [1, 0, 0, 1, 0, 0];

/** A 2D context that records every method call and property write. */
function recordingContext() {
  const calls: string[] = [];
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "globalAlpha") return 1;
      if (key === "getTransform") return () => (calls.push("getTransform"), VIEW);
      return (..._args: unknown[]) => void calls.push(String(key));
    },
    set(target, key, value) {
      calls.push(`set ${String(key)}`);
      target[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const sources: DrawSources = {
  image: () => ({ source: {} as CanvasImageSource, width: 10, height: 10 }),
  text: () => ({ source: {} as CanvasImageSource, width: 10, height: 10, scale: 1, boxWidth: 10, boxHeight: 10 }),
};

const black = { r: 0, g: 0, b: 0, a: 255 };
const KINDS: LayerKind[] = [
  { type: "shape", shape: "rect", fill: black },
  { type: "image", asset: "a", srcWidth: 10, srcHeight: 10, crop: { x: 0, y: 0, w: 1, h: 1 } },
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
];

function layer(kind: LayerKind, flags: { hidden?: boolean; locked?: boolean } = {}): Layer {
  return {
    id: kind.type,
    kind,
    transform: { cx: 50, cy: 50, width: 10, height: 10, rotationDeg: 0, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: { type: "ellipse" },
    locked: flags.locked ?? false,
    hidden: flags.hidden ?? false,
  };
}

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url));
  initGeometrySync(readFileSync(wasmPath));
});

describe("drawLayer", () => {
  it.each(KINDS.map((k) => [k.type, k] as const))("a hidden %s layer makes no context calls", (_, kind) => {
    const { ctx, calls } = recordingContext();
    drawLayer(ctx, layer(kind, { hidden: true }), sources, VIEW);
    drawLayer(ctx, layer(kind, { hidden: true, locked: true }), sources, VIEW);
    expect(calls).toEqual([]);
  });

  it.each(KINDS.map((k) => [k.type, k] as const))("a visible (or locked) %s layer is drawn", (_, kind) => {
    for (const locked of [false, true]) {
      const { ctx, calls } = recordingContext();
      drawLayer(ctx, layer(kind, { locked }), sources, VIEW);
      expect(calls).toContain(kind.type === "shape" ? "fill" : "drawImage");
    }
  });
});
