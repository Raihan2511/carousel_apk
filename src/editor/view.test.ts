// The editor's view maths (plan D4): one slide fitted with peeking
// neighbours, screen ↔ world, settling on the nearest slide, zoom limits.
// Needs `pnpm wasm` first (slide sizes come from the core).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { initGeometrySync } from "../core/geometry";
import {
  clampView,
  fitSlide,
  fitWorld,
  flickOf,
  isAtFit,
  nearestSlide,
  PEEK_PX,
  screenToWorld,
  settleIndex,
  slideSize,
  useView,
  viewMatrix,
  visibleWorld,
  worldToScreen,
  zoomAt,
} from "./view";

const PHONE = { width: 390, height: 600 };

beforeAll(() => {
  const wasmPath = fileURLToPath(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url));
  initGeometrySync(readFileSync(wasmPath));
});

describe("fitSlide", () => {
  it.each([
    ["portrait3x4", 1080, 1440],
    ["portrait4x5", 1080, 1350],
    ["square", 1080, 1080],
  ] as const)("%s: the slide fills the width minus two peeks, centred", (aspect, w, h) => {
    expect(slideSize(aspect)).toEqual([w, h]);
    const v = fitSlide(PHONE, aspect, 1);
    expect(v.scale).toBeCloseTo((PHONE.width - 2 * PEEK_PX) / w, 12);
    // Slide 1 spans PEEK..width-PEEK; neighbours show PEEK px on each side.
    expect(worldToScreen(v, w, 0)[0]).toBeCloseTo(PEEK_PX, 9);
    expect(worldToScreen(v, 2 * w, 0)[0]).toBeCloseTo(PHONE.width - PEEK_PX, 9);
    // Vertically centred.
    const [, top] = worldToScreen(v, 0, 0);
    const [, bottom] = worldToScreen(v, 0, h);
    expect(top).toBeCloseTo(PHONE.height - bottom, 9);
  });

  it("is height-limited in a wide box and still centres the slide", () => {
    const wide = { width: 1600, height: 500 };
    const v = fitSlide(wide, "portrait4x5", 0);
    expect(v.scale).toBeCloseTo(500 / 1350, 12);
    const [l] = worldToScreen(v, 0, 0);
    const [r] = worldToScreen(v, 1080, 0);
    expect(l).toBeCloseTo(wide.width - r, 9);
  });

  it("fitWorld shows the whole panorama", () => {
    const v = fitWorld({ width: 300, height: 60 }, "portrait4x5", 10);
    expect(v.scale).toBeCloseTo(300 / 10800, 12);
    expect(worldToScreen(v, 10800, 0)[0]).toBeCloseTo(300, 9);
  });
});

describe("screen ↔ world", () => {
  it("round-trips and matches the draw matrix", () => {
    const v = { scale: 0.37, tx: -812.5, ty: 41.25 };
    const [wx, wy] = screenToWorld(v, 123.4, 567.8);
    const [sx, sy] = worldToScreen(v, wx, wy);
    expect(sx).toBeCloseTo(123.4, 9);
    expect(sy).toBeCloseTo(567.8, 9);
    const m = viewMatrix(v);
    expect(m[0] * wx + m[2] * wy + m[4]).toBeCloseTo(123.4, 9);
    expect(m[1] * wx + m[3] * wy + m[5]).toBeCloseTo(567.8, 9);
  });

  it("visibleWorld is the box in world px", () => {
    const v = fitSlide(PHONE, "square", 0);
    const r = visibleWorld(v, PHONE);
    expect(r.x).toBeCloseTo(-PEEK_PX / v.scale, 9);
    expect(r.w).toBeCloseTo(PHONE.width / v.scale, 9);
  });

  it("zoomAt keeps the point under the fingers and respects the limits", () => {
    const v = fitSlide(PHONE, "portrait4x5", 0);
    const z = zoomAt(v, 3, 200, 300, v.scale, v.scale * 8);
    expect(screenToWorld(z, 200, 300)[0]).toBeCloseTo(screenToWorld(v, 200, 300)[0], 9);
    expect(screenToWorld(z, 200, 300)[1]).toBeCloseTo(screenToWorld(v, 200, 300)[1], 9);
    expect(zoomAt(v, 100, 0, 0, v.scale, v.scale * 8).scale).toBeCloseTo(v.scale * 8, 12);
    expect(zoomAt(v, 0.1, 0, 0, v.scale, v.scale * 8).scale).toBe(v.scale);
  });
});

describe("settling", () => {
  it("nearest slide is the one under the middle of the box", () => {
    const v = fitSlide(PHONE, "portrait3x4", 2);
    expect(nearestSlide(v, PHONE, "portrait3x4", 5)).toBe(2);
    // Dragged 40% of a slide towards the next: still slide 2; 60%: slide 3.
    const slidePx = 1080 * v.scale;
    expect(nearestSlide({ ...v, tx: v.tx - 0.4 * slidePx }, PHONE, "portrait3x4", 5)).toBe(2);
    expect(nearestSlide({ ...v, tx: v.tx - 0.6 * slidePx }, PHONE, "portrait3x4", 5)).toBe(3);
    // Past either end clamps.
    expect(nearestSlide({ ...v, tx: v.tx + 10 * slidePx }, PHONE, "portrait3x4", 5)).toBe(0);
    expect(nearestSlide({ ...v, tx: v.tx - 10 * slidePx }, PHONE, "portrait3x4", 5)).toBe(4);
  });

  it("a flick moves one slide on unless the pan already left the start slide", () => {
    expect(settleIndex(2, 2, 1, 5)).toBe(3);
    expect(settleIndex(2, 2, -1, 5)).toBe(1);
    expect(settleIndex(3, 2, 1, 5)).toBe(3);
    expect(settleIndex(2, 2, 0, 5)).toBe(2);
    expect(settleIndex(4, 4, 1, 5)).toBe(4);
    expect(settleIndex(0, 0, -1, 5)).toBe(0);
  });

  it("flick direction: fingers moving left show the next slide", () => {
    expect(flickOf(-1)).toBe(1);
    expect(flickOf(1)).toBe(-1);
    expect(flickOf(0.1)).toBe(0);
  });

  it("clampView keeps the first and last slide at their fitted places", () => {
    const n = 4;
    const first = fitSlide(PHONE, "portrait4x5", 0);
    const last = fitSlide(PHONE, "portrait4x5", n - 1);
    expect(clampView({ ...first, tx: first.tx + 500 }, PHONE, "portrait4x5", n)).toEqual(first);
    expect(clampView({ ...last, tx: last.tx - 500 }, PHONE, "portrait4x5", n).tx).toBeCloseTo(last.tx, 9);
    // Slack lets a live pan go a little past.
    expect(clampView({ ...first, tx: first.tx + 500 }, PHONE, "portrait4x5", n, 50).tx).toBeCloseTo(first.tx + 50, 9);
    // At fit the panorama is vertically centred whatever ty asked for.
    expect(clampView({ ...first, ty: -300 }, PHONE, "portrait4x5", n).ty).toBeCloseTo(first.ty, 9);
  });

  it("isAtFit tells a fitted view from a zoomed one", () => {
    const v = fitSlide(PHONE, "square", 1);
    expect(isAtFit(v, PHONE, "square")).toBe(true);
    expect(isAtFit({ ...v, scale: v.scale * 1.5 }, PHONE, "square")).toBe(false);
  });
});

describe("useView", () => {
  beforeEach(() => {
    // No rAF in Node: animations land at once.
    useView.setState({ view: null, currentSlide: 0, box: null, aspect: null, slideCount: 0, projectId: null });
  });

  it("a new project starts fitted on slide 0; goToSlide clamps", () => {
    const s = useView.getState;
    s().setFrame(PHONE, "portrait3x4", 5, "p1");
    expect(s().view).toEqual(fitSlide(PHONE, "portrait3x4", 0));
    s().goToSlide(3);
    expect(s().currentSlide).toBe(3);
    expect(s().view).toEqual(fitSlide(PHONE, "portrait3x4", 3));
    s().goToSlide(99);
    expect(s().currentSlide).toBe(4);
    // Same project, new size: stays on the slide. Another project: slide 0.
    s().setFrame({ width: 400, height: 700 }, "portrait3x4", 5, "p1");
    expect(s().currentSlide).toBe(4);
    s().setFrame(PHONE, "portrait3x4", 5, "p2");
    expect(s().currentSlide).toBe(0);
  });

  it("settle after a pan lands on the nearest slide; zoomed in it only clamps", () => {
    const s = useView.getState;
    s().setFrame(PHONE, "portrait4x5", 4, "p1");
    const v = s().view!;
    const slidePx = 1080 * v.scale;
    s().setView({ ...v, tx: v.tx - 0.7 * slidePx });
    expect(s().currentSlide).toBe(1);
    s().settle(0, 0);
    expect(s().view).toEqual(fitSlide(PHONE, "portrait4x5", 1));

    const zoomed = { ...s().view!, scale: v.scale * 3 };
    s().setView(zoomed);
    s().settle();
    expect(s().view!.scale).toBe(zoomed.scale);

    s().fit();
    expect(s().view!.scale).toBeCloseTo(v.scale, 12);
  });

  it("fewer slides pull the view back inside", () => {
    const s = useView.getState;
    s().setFrame(PHONE, "square", 6, "p1");
    s().goToSlide(5);
    s().setFrame(PHONE, "square", 3, "p1");
    expect(s().currentSlide).toBe(2);
    expect(s().view!.tx).toBeCloseTo(fitSlide(PHONE, "square", 2).tx, 9);
  });
});
