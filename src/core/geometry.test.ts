// The TS façade really reaches carousel-core: values here are the core's own
// test expectations (geometry.rs), fetched through the built wasm.
// Needs `pnpm wasm` first.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import {
  coverCrop,
  cutCheck,
  frameGeometry,
  imageToWorld,
  initGeometrySync,
  layoutCells,
  layerLocalToWorld,
  layersOnSlide,
  listFilters,
  listLayouts,
  listStickers,
  maskPath,
  panCrop,
  profileGridCrop,
  snapMove,
  snapRotation,
  textCutIssues,
  textCutIssuesInk,
  worldSize,
  worldToLocal,
  worldToSlide,
  zoomCrop,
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

// Slice C contracts (C0): every Phase 2 binding reaches the core and comes
// back in the types.ts shape. Lanes C1/C2 add the behaviour tests.
describe("Phase 2 bindings via wasm", () => {
  it("lists the ten filters by id", () => {
    const filters = listFilters();
    expect(filters.map((f) => f.id)).toEqual([
      "warm",
      "cool",
      "film",
      "faded",
      "mono",
      "noir",
      "vivid",
      "matte",
      "vintage",
      "golden",
    ]);
    expect(filters[0]).toEqual({ id: "warm", label: "Warm" });
    expect(Array.isArray(listStickers())).toBe(true);
    expect(Array.isArray(listLayouts())).toBe(true);
  });

  it("ink issues fall back to the box for a layer not measured", () => {
    expect(textCutIssuesInk(sample as Project, {})).toEqual(textCutIssues(sample as Project));
  });

  it("frames, crops and Phase 2 masks come back in the core's shapes", () => {
    const g = frameGeometry({ style: "thin", color: { r: 0, g: 0, b: 0, a: 255 }, size: 0.1 }, null, 400, 300);
    expect(Array.isArray(g.paper)).toBe(true);
    expect(g.clip === null || Array.isArray(g.clip)).toBe(true);
    const crop = coverCrop(4000, 3000, 300, 300);
    expect(Object.keys(crop).sort()).toEqual(["h", "w", "x", "y"]);
    expect(Object.keys(panCrop(crop, 300, 300, 4000, 3000, 10, 0)).sort()).toEqual(["h", "w", "x", "y"]);
    expect(Object.keys(zoomCrop(crop, 300, 300, 4000, 3000, 2, 150, 150)).sort()).toEqual(["h", "w", "x", "y"]);
    for (const mask of [{ type: "arch" }, { type: "blob", variant: 4 }] as const) {
      const path = maskPath(mask, 100, 80);
      expect(path[0].op).toBe("moveTo");
      expect(path[path.length - 1]).toEqual({ op: "close" });
    }
  });
});

// Slice C behaviour (C1): the core's values, reached through the built wasm.
describe("collage geometry via wasm", () => {
  const black = { r: 0, g: 0, b: 0, a: 255 };

  it("cover, pan and zoom crops keep the box's aspect inside the photo", () => {
    // A 4:3 photo in a square box is cropped at the sides, centred.
    const cover = coverCrop(4000, 3000, 300, 300);
    expect(cover).toEqual({ x: 0.125, y: 0, w: 0.75, h: 1 });
    // +dx moves the photo right, so the crop moves left: 1 local px = 0.75 / 300.
    expect(panCrop(cover, 300, 300, 4000, 3000, 10, 0).x).toBeCloseTo(0.1, 12);
    expect(panCrop(cover, 300, 300, 4000, 3000, 1e6, 0)).toEqual({ x: 0, y: 0, w: 0.75, h: 1 });
    // Zoom 2× about the box centre: half the size, same centre.
    const z = zoomCrop(cover, 300, 300, 4000, 3000, 2, 150, 150);
    expect(z.w).toBeCloseTo(0.375, 12);
    expect(z.x + z.w / 2).toBeCloseTo(0.5, 12);
    // Never wider than the cover crop; the left edge stays under local x 0
    // until the clamp moves it back inside the photo.
    expect(zoomCrop(z, 300, 300, 4000, 3000, 0.01, 0, 0)).toEqual({ x: 0.25, y: 0, w: 0.75, h: 1 });
  });

  it("lists ten layouts and places their cells with exact gaps and margins", () => {
    const layouts = listLayouts();
    expect(layouts.map((l) => l.id)).toEqual([
      "split2v",
      "split2h",
      "trio",
      "trioCols",
      "grid4",
      "mosaic5",
      "bridge2",
      "span3",
      "strip4",
      "pano5",
    ]);
    expect(layouts[0].cells).toEqual([
      { x: 0, y: 0, w: 0.5, h: 1 },
      { x: 0.5, y: 0, w: 0.5, h: 1 },
    ]);
    // Square, slide 1 of 3: margin 16 to the slide's edges, gap 16 between.
    expect(layoutCells("square", 3, "split2v", 1, 16, 16)).toEqual([
      { x: 1096, y: 16, w: 516, h: 1048 },
      { x: 1628, y: 16, w: 516, h: 1048 },
    ]);
    // bridge2's first cell crosses the seam at 2160.
    const [hero] = layoutCells("portrait4x5", 3, "bridge2", 1, 16, 16);
    expect(hero.x < 2160 && hero.x + hero.w > 2160).toBe(true);
    expect(() => layoutCells("square", 2, "span3", 0, 0, 0)).toThrow(/past the last/);
    expect(() => layoutCells("square", 3, "nope", 0, 0, 0)).toThrow(/no layout/);
  });

  it("arch and blob masks are closed paths inside the box", () => {
    const arch = maskPath({ type: "arch" }, 200, 300);
    expect(arch.slice(0, 2)).toEqual([
      { op: "moveTo", x: 0, y: 300 },
      { op: "lineTo", x: 0, y: 100 },
    ]);
    for (const variant of [0, 1, 2]) {
      const blob = maskPath({ type: "blob", variant }, 100, 80);
      expect(blob[blob.length - 1]).toEqual({ op: "close" });
      for (const c of blob) {
        if (c.op === "cubicTo") {
          for (const [x, y] of [
            [c.x1, c.y1],
            [c.x2, c.y2],
            [c.x, c.y],
          ]) {
            expect(x).toBeGreaterThanOrEqual(-1e-9);
            expect(x).toBeLessThanOrEqual(100 + 1e-9);
            expect(y).toBeGreaterThanOrEqual(-1e-9);
            expect(y).toBeLessThanOrEqual(80 + 1e-9);
          }
        }
      }
    }
    expect(maskPath({ type: "blob", variant: 4 }, 100, 80)).toEqual(maskPath({ type: "blob", variant: 1 }, 100, 80));
  });

  it("frames come back as even-odd clip and paper paths", () => {
    // Polaroid, 400 × 300 at 0.125: the window is inset 37.5, 112.5 at the bottom.
    const polaroid = frameGeometry({ style: "polaroid", color: black, size: 0.125 }, null, 400, 300);
    expect(polaroid.clip).toBeNull();
    expect(polaroid.paper.filter((c) => c.op === "moveTo")).toEqual([
      { op: "moveTo", x: 0, y: 0 },
      { op: "moveTo", x: 37.5, y: 37.5 },
    ]);
    expect(polaroid.paper).toContainEqual({ op: "lineTo", x: 362.5, y: 187.5 });
    // Film: the holes are in both the clip and the paper.
    const film = frameGeometry({ style: "film", color: black, size: 0.1 }, null, 400, 300);
    const moves = (p: typeof film.paper) => p.filter((c) => c.op === "moveTo").length;
    expect(moves(film.clip!)).toBe(1 + 26);
    expect(moves(film.paper)).toBe(2 + 26);
    // Torn: a clip outline; no size, no frame.
    expect(frameGeometry({ style: "torn", color: black, size: 0.1 }, null, 400, 300).clip).not.toBeNull();
    expect(frameGeometry({ style: "thin", color: black, size: 0 }, null, 400, 300)).toEqual({ clip: null, paper: [] });
  });

  it("Seam Safe on ink ignores box space without ink", () => {
    // The sample's text box crosses both seams; a line of ink at its left end does not.
    const ink = { "txt-1": { lines: [{ x: 0, y: 0, w: 10, h: 10 }] } };
    expect(textCutIssuesInk(sample as Project, ink)).toEqual([]);
    // Measured with no ink at all: nothing to cut.
    expect(textCutIssuesInk(sample as Project, { "txt-1": { lines: [] } })).toEqual([]);
  });
});
