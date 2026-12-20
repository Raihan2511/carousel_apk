// The TS façade really reaches carousel-core: values here are the core's own
// test expectations (geometry.rs), fetched through the built wasm.
// Needs `pnpm wasm` first.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import {
  imageToWorld,
  initGeometrySync,
  layerLocalToWorld,
  layersOnSlide,
  maskPath,
  worldSize,
  worldToLocal,
  worldToSlide,
} from "./geometry";
import sample from "./sample-project.json";
import type { Project, Transform } from "./types";

const t = (cx: number, cy: number, width: number, height: number, rotationDeg = 0): Transform => ({
  cx,
  cy,
  width,
  height,
  rotationDeg,
  flipX: false,
  flipY: false,
});

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url));
  initGeometrySync(readFileSync(wasmPath));
});

describe("geometry via wasm", () => {
  it("local → world places the box around its centre", () => {
    expect(layerLocalToWorld(t(500, 400, 200, 100))).toEqual([1, 0, 0, 1, 400, 350]);
  });

  it("world → local inverts it", () => {
    const [x, y] = worldToLocal(t(321, 99, 640, 480, 33), 321, 99)!;
    expect(x).toBeCloseTo(320, 9);
    expect(y).toBeCloseTo(240, 9);
  });

  it("image → world is resolution independent", () => {
    const tr = t(1080, 675, 1600, 1200, 12);
    const crop = { x: 0.1, y: 0.2, w: 0.5, h: 0.5 };
    const apply = (m: number[], x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const full = apply(imageToWorld(tr, crop, 4000, 3000), 2000, 1500);
    const proxy = apply(imageToWorld(tr, crop, 1600, 1200), 800, 600);
    expect(full[0]).toBeCloseTo(proxy[0], 9);
    expect(full[1]).toBeCloseTo(proxy[1], 9);
  });

  it("slides, world size and seam crossers come from the core", () => {
    const p = sample as Project;
    expect(worldSize(p)).toEqual([3240, 1350]);
    expect(worldToSlide("portrait4x5", 2)).toEqual([1, 0, 0, 1, -2160, 0]);
    // img-seam (index 0) straddles seam 0|1.
    expect(layersOnSlide(p, 0)).toContain(0);
    expect(layersOnSlide(p, 1)).toContain(0);
  });

  it("mask paths use the core's tagged PathCmd shape", () => {
    const rect = maskPath({ type: "rect" }, 2, 1);
    expect(rect[0]).toEqual({ op: "moveTo", x: 0, y: 0 });
    expect(rect[rect.length - 1]).toEqual({ op: "close" });
    expect(maskPath({ type: "ellipse" }, 10, 10).filter((c) => c.op === "cubicTo")).toHaveLength(4);
  });
});
