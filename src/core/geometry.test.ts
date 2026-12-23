// The TS façade really reaches carousel-core: values here are the core's own
// test expectations (geometry.rs), fetched through the built wasm.
// Needs `pnpm wasm` first.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import {
  cutCheck,
  imageToWorld,
  initGeometrySync,
  layerLocalToWorld,
  layersOnSlide,
  maskPath,
  profileGridCrop,
  snapMove,
  snapRotation,
  textCutIssues,
  worldSize,
  worldToLocal,
  worldToSlide,
} from "./geometry";
import sample from "./sample-project.json";
import type { Aspect, Project, Transform } from "./types";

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

  it("move snapping comes back in the core's SnapResult shape", () => {
    // 4:5 × 3: left edge 1088 is 8 from seam 1080 (inclusive); 1088.5 is out of reach.
    expect(snapMove("portrait4x5", 3, t(1188, 400, 200, 100), 8)).toEqual({
      dx: -8,
      dy: 0,
      guides: [{ axis: "x", pos: 1080, kind: "seam" }],
    });
    expect(snapMove("portrait4x5", 3, t(1188.5, 400, 200, 100), 8)).toEqual({ dx: 0, dy: 0, guides: [] });
    // 3:4 is 1440 tall: centre snaps to slide centre (1620, 720).
    expect(snapMove("portrait3x4", 3, t(1625, 717, 300, 100), 8)).toEqual({
      dx: -5,
      dy: 3,
      guides: [
        { axis: "x", pos: 1620, kind: "slideCentre" },
        { axis: "y", pos: 720, kind: "slideCentre" },
      ],
    });
    // Rotated: snaps by the axis-aligned bounds (half-width 100·√2).
    const r = snapMove("portrait4x5", 3, t(1080 + 100 * Math.SQRT2 + 3, 400, 200, 200, 45), 8);
    expect(r.dx).toBeCloseTo(-3, 9);
    expect(r.guides).toEqual([{ axis: "x", pos: 1080, kind: "seam" }]);
  });

  it("move snapping rejects an unknown aspect", () => {
    expect(() => snapMove("landscape" as Aspect, 3, t(0, 0, 10, 10), 8)).toThrow(/aspect/);
  });

  it("rotation snaps to quarter turns within the threshold", () => {
    expect(snapRotation(88, 4)).toBe(90);
    expect(snapRotation(80, 4)).toBe(80);
    expect(snapRotation(358, 4)).toBe(360);
    expect(Object.is(snapRotation(-2, 4), 0)).toBe(true);
  });

  it("seam checks come back in the core's CutCheck shape", () => {
    // 4:5 × 3. Across seam 1080, centre on slide 1: moved to 1080 + 24.
    expect(cutCheck("portrait4x5", 3, t(1100, 400, 200, 100), 24)).toEqual({
      cuts: [{ kind: "seam", axis: "x", pos: 1080 }],
      fix: { dx: 104, dy: 0 },
    });
    // Poking 10 px past the left edge.
    expect(cutCheck("portrait4x5", 3, t(90, 400, 200, 100), 24)).toEqual({
      cuts: [{ kind: "canvasEdge", axis: "x", pos: 0 }],
      fix: { dx: 34, dy: 0 },
    });
    // Wider than a slide less the pad: cut, no fix. Wholly off canvas: nothing.
    expect(cutCheck("portrait4x5", 3, t(1100, 400, 1100, 100), 24).fix).toBeNull();
    expect(cutCheck("portrait4x5", 3, t(-500, 400, 200, 100), 24)).toEqual({ cuts: [], fix: null });
  });

  it("text cut issues list the sample's text across both seams", () => {
    expect(textCutIssues(sample as Project)).toEqual([
      {
        layerId: "txt-1",
        cuts: [
          { kind: "seam", axis: "x", pos: 1080 },
          { kind: "seam", axis: "x", pos: 2160 },
        ],
        fix: null,
      },
    ]);
  });

  it("the profile grid crop is a centred 3:4", () => {
    expect(profileGridCrop("portrait3x4")).toEqual({ x: 0, y: 0, w: 1080, h: 1440 });
    expect(profileGridCrop("portrait4x5")).toEqual({ x: 33.75, y: 0, w: 1012.5, h: 1350 });
  });
});
