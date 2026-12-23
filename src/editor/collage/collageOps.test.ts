// The Layout sheet's logic (pure): which templates fit, the masks, and the
// layers a template becomes. Cells and crops are the real core's through
// wasm (needs `pnpm wasm`).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { coverCrop, initGeometrySync, layoutCells, listLayouts, maskPath } from "../../core/geometry";
import type { ImageKind, Layer, LayoutInfo } from "../../core/types";
import { asset, emptyProject } from "../../test/fakeBackend";
import { slideSize } from "../layerOps";
import {
  buildCollage,
  cellMask,
  collageLayers,
  collageStartSlide,
  layoutDiagram,
  layoutFits,
  needsSlidesHint,
  ROUNDED_RADIUS_FRACTION,
  slideSpanLabel,
  SPACING_PX,
  svgPath,
} from "./collageOps";

beforeAll(() => {
  initGeometrySync(readFileSync(fileURLToPath(new URL("../../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))));
});

const layout = (id: string): LayoutInfo => {
  const l = listLayouts().find((x) => x.id === id);
  if (!l) throw new Error(`no layout ${id}`);
  return l;
};

const image = (l: Layer): ImageKind => {
  if (l.kind.type !== "image") throw new Error("not an image layer");
  return l.kind;
};

/** A box's top-left and size from its centred transform. */
const box = (l: Layer) => ({
  x: l.transform.cx - l.transform.width / 2,
  y: l.transform.cy - l.transform.height / 2,
  w: l.transform.width,
  h: l.transform.height,
});

/** A 4000 × 3000 landscape, a 3000 × 4000 portrait, alternately. */
const photos = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const a = asset(i + 1);
    return i % 2 === 0 ? a : { ...a, width: 3000, height: 4000 };
  });

describe("which templates fit", () => {
  it("starts on the slide on screen, kept inside the project", () => {
    expect(collageStartSlide(3, 1)).toBe(1);
    expect(collageStartSlide(3, -2)).toBe(0);
    expect(collageStartSlide(3, 7)).toBe(2);
  });

  it("disables a template that runs past the last slide from here", () => {
    const one = layout("split2v");
    const two = layout("bridge2");
    const three = layout("span3");
    expect([one.slides, two.slides, three.slides]).toEqual([1, 2, 3]);
    // 3 slides, on slide 0: everything fits.
    expect([one, two, three].map((l) => layoutFits(l, 3, 0))).toEqual([true, true, true]);
    // On slide 1: two slides are left.
    expect([one, two, three].map((l) => layoutFits(l, 3, 1))).toEqual([true, true, false]);
    // On the last slide: only one-slide templates.
    expect([one, two, three].map((l) => layoutFits(l, 3, 2))).toEqual([true, false, false]);
  });

  it("agrees with the core: a template that fits has cells, one that does not throws", () => {
    for (const l of listLayouts()) {
      for (let start = 0; start < 3; start++) {
        const call = () => layoutCells("portrait4x5", 3, l.id, start, 0, 0);
        if (layoutFits(l, 3, start)) expect(call()).toHaveLength(l.cells.length);
        else expect(call).toThrow();
      }
    }
  });

  it("says why, and how many slides each spans", () => {
    expect(needsSlidesHint(2)).toBe("Needs 2 slides from here");
    expect(slideSpanLabel(1)).toBe("1 slide");
    expect(slideSpanLabel(3)).toBe("3 slides");
  });
});

describe("cellMask", () => {
  it("square: no mask; rounded: 4 % of the shorter side; arch: an arch", () => {
    expect(cellMask("square", 500, 300)).toBeNull();
    expect(cellMask("rounded", 500, 300)).toEqual({ type: "roundedRect", radius: ROUNDED_RADIUS_FRACTION * 300 });
    expect(cellMask("rounded", 200, 900)).toEqual({ type: "roundedRect", radius: 8 });
    expect(cellMask("arch", 500, 300)).toEqual({ type: "arch" });
  });
});

describe("collageLayers", () => {
  const cells = [
    { x: 0, y: 0, w: 540, h: 1350 },
    { x: 540, y: 0, w: 540, h: 675 },
    { x: 540, y: 675, w: 540, h: 675 },
  ];

  it("fills the cells in order with the photos in pick order", () => {
    const ps = photos(3);
    const layers = collageLayers(cells, ps, "square");
    expect(layers).toHaveLength(3);
    layers.forEach((l, i) => {
      expect(box(l)).toEqual(cells[i]);
      expect(image(l).asset).toBe(ps[i].asset);
      expect(l.transform.rotationDeg).toBe(0);
      expect(l.mask).toBeNull();
    });
    expect(new Set(layers.map((l) => l.id)).size).toBe(3);
  });

  it("fills only the first cells when fewer photos were picked", () => {
    const layers = collageLayers(cells, photos(2), "square");
    expect(layers.map(box)).toEqual(cells.slice(0, 2));
  });

  it("ignores photos beyond the cells", () => {
    expect(collageLayers(cells, photos(5), "square")).toHaveLength(3);
  });

  it("crops each photo to cover its cell at the cell's aspect", () => {
    const ps = photos(3);
    collageLayers(cells, ps, "square").forEach((l, i) => {
      const k = image(l);
      expect(k.crop).toEqual(coverCrop(ps[i].width, ps[i].height, cells[i].w, cells[i].h));
      // The cropped part of the photo has the cell's aspect: undistorted.
      const cropAspect = (k.crop.w * k.srcWidth) / (k.crop.h * k.srcHeight);
      expect(cropAspect).toBeCloseTo(cells[i].w / cells[i].h, 6);
    });
  });

  it("masks every cell for its own size", () => {
    const rounded = collageLayers(cells, photos(3), "rounded");
    expect(rounded.map((l) => l.mask)).toEqual([
      { type: "roundedRect", radius: 0.04 * 540 },
      { type: "roundedRect", radius: 0.04 * 540 },
      { type: "roundedRect", radius: 0.04 * 540 },
    ]);
    const arch = collageLayers(cells, photos(3), "arch");
    expect(arch.every((l) => l.mask?.type === "arch")).toBe(true);
  });
});

describe("buildCollage", () => {
  it("places the template from the slide on screen at the chosen spacing", () => {
    const p = emptyProject("p", "portrait4x5", 3);
    const layers = buildCollage(p, layout("bridge2"), 1, photos(3), { corners: "rounded", spacing: "small" });
    const cells = layoutCells("portrait4x5", 3, "bridge2", 1, SPACING_PX.small, SPACING_PX.small);
    expect(layers.map(box)).toEqual(cells);
    // The span starts on slide 1, inside the margin.
    const [sw] = slideSize(p);
    expect(Math.min(...cells.map((c) => c.x))).toBe(sw + 16);
  });

  it("no spacing: no gap and no margin, the cells reach the span's edges", () => {
    const p = emptyProject("p", "square", 2);
    const layers = buildCollage(p, layout("split2v"), 0, photos(2), { corners: "square", spacing: "none" });
    const [sw, sh] = slideSize(p);
    expect(layers.map(box)).toEqual([
      { x: 0, y: 0, w: sw / 2, h: sh },
      { x: sw / 2, y: 0, w: sw / 2, h: sh },
    ]);
  });

  it("large spacing is 32 px between the cells and around them", () => {
    const p = emptyProject("p", "portrait4x5", 2);
    const [a, b] = buildCollage(p, layout("split2v"), 0, photos(2), { corners: "square", spacing: "large" }).map(box);
    expect(a.x).toBe(32);
    expect(a.y).toBe(32);
    expect(b.x - (a.x + a.w)).toBe(32);
  });

  it("makes nothing when the template no longer fits from here", () => {
    const p = emptyProject("p", "portrait4x5", 3);
    expect(buildCollage(p, layout("span3"), 1, photos(3), { corners: "square", spacing: "none" })).toEqual([]);
  });
});

describe("layoutDiagram", () => {
  it("draws each cell as its mask, spans the template's slides and marks the seams", () => {
    const p = emptyProject("p", "portrait4x5", 3);
    const [sw, sh] = slideSize(p);
    const l = layout("span3");
    const d = layoutDiagram("portrait4x5", sw, sh, l, { corners: "arch", spacing: "small" });
    expect(d.width).toBe(3 * sw);
    expect(d.height).toBe(sh);
    expect(d.seams).toEqual([sw, 2 * sw]);
    const cells = layoutCells("portrait4x5", 3, l.id, 0, 16, 16);
    expect(d.cells).toEqual(cells.map((c) => svgPath(maskPath({ type: "arch" }, c.w, c.h), c.x, c.y)));
  });

  it("one slide: no seams; square corners are plain rectangles", () => {
    const d = layoutDiagram("square", 1080, 1080, layout("split2h"), { corners: "square", spacing: "none" });
    expect(d.seams).toEqual([]);
    expect(d.cells).toEqual(["M0 0L1080 0L1080 540L0 540Z", "M0 540L1080 540L1080 1080L0 1080Z"]);
  });
});

describe("svgPath", () => {
  it("writes every command, moved", () => {
    expect(
      svgPath(
        [
          { op: "moveTo", x: 0, y: 0 },
          { op: "lineTo", x: 10, y: 0 },
          { op: "cubicTo", x1: 10, y1: 5, x2: 5, y2: 10, x: 0, y: 10 },
          { op: "close" },
        ],
        100,
        0.5,
      ),
    ).toBe("M100 0.5L110 0.5C110 5.5 105 10.5 100 10.5Z");
  });
});
