// The Background sheet's presets and choice maths (pure): what each preset
// sets, the CSS swatch angles, blur levels, which choice the project shows,
// and that a new blur keeps the photo. No wasm: nothing here sizes the canvas.

import { describe, expect, it } from "vitest";

import { CROP_FULL, type ImageKind, type Layer, type LayerKind, MAX_BLUR, type Project } from "../../core/types";
import { emptyProject } from "../../test/fakeBackend";
import {
  BLUR_PRESETS,
  blurLevelOf,
  blurOf,
  canvasPhotos,
  COLOR_PRESETS,
  cssGradientAngle,
  currentBackground,
  DEFAULT_BLUR_LEVEL,
  fillCss,
  fillKind,
  GRADIENT_PRESETS,
  GRAIN_AMOUNT,
  isCurrentColor,
  isCurrentFill,
  isCurrentPhoto,
  photoBackground,
  tabOf,
  TEXTURE_PRESETS,
  TEXTURE_SEED,
  TEXTURE_THUMB_WORLD,
  textureThumbLayer,
  withBlur,
} from "./backgroundOps";

const A = "a".repeat(64);
const B = "b".repeat(64);

function layer(id: string, kind: LayerKind): Layer {
  return {
    id,
    kind,
    transform: { cx: 100, cy: 100, width: 200, height: 200, rotationDeg: 0, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
  };
}

const image = (asset: string, w = 4000, h = 3000): ImageKind => ({
  type: "image",
  asset,
  srcWidth: w,
  srcHeight: h,
  crop: { ...CROP_FULL },
  adjust: null,
});

function project(...layers: Layer[]): Project {
  return { ...emptyProject("p0"), layers };
}

describe("presets", () => {
  it("offer 12 colours, 8 gradients and 6 textures, each distinct", () => {
    expect(COLOR_PRESETS).toHaveLength(12);
    expect(GRADIENT_PRESETS).toHaveLength(8);
    expect(TEXTURE_PRESETS).toHaveLength(6);
    expect(new Set(COLOR_PRESETS.map((c) => JSON.stringify(c.color))).size).toBe(12);
    const ids = [...GRADIENT_PRESETS, ...TEXTURE_PRESETS].map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of COLOR_PRESETS) expect(c.color.a).toBe(255);
  });

  it("make gradients linear or radial, with a finite angle", () => {
    for (const p of GRADIENT_PRESETS) {
      expect(["linear", "radial"]).toContain(p.fill.type);
      if (p.fill.type === "linear") expect(Number.isFinite(p.fill.angleDeg)).toBe(true);
    }
    expect(GRADIENT_PRESETS.some((p) => p.fill.type === "radial")).toBe(true);
  });

  it("make textures paper and grain on a fixed seed, grain at amount 0.5", () => {
    expect(TEXTURE_PRESETS.filter((p) => p.fill.type === "paper")).toHaveLength(3);
    expect(TEXTURE_PRESETS.filter((p) => p.fill.type === "grain")).toHaveLength(3);
    for (const p of TEXTURE_PRESETS) {
      if (p.fill.type !== "paper" && p.fill.type !== "grain") throw new Error("not a texture");
      expect(p.fill.seed).toBe(TEXTURE_SEED);
      if (p.fill.type === "grain") expect(p.fill.amount).toBe(GRAIN_AMOUNT);
      // The swatch shows the short name; the full one (for screen readers) says which texture.
      expect(p.label).toBe(`${p.short} ${p.fill.type}`);
    }
    expect(GRAIN_AMOUNT).toBe(0.5);
  });

  it("wrap a fill as a fill kind for setBackground", () => {
    const fill = GRADIENT_PRESETS[0].fill;
    expect(fillKind(fill)).toEqual({ type: "fill", fill });
  });
});

describe("swatch CSS", () => {
  it("maps the core's angle (0 = left to right, clockwise) to CSS's (0deg = upwards)", () => {
    expect(cssGradientAngle(0)).toBe(90); // to right
    expect(cssGradientAngle(90)).toBe(180); // to bottom (y down)
    expect(cssGradientAngle(180)).toBe(270); // to left
    expect(cssGradientAngle(270)).toBe(0); // to top
    expect(cssGradientAngle(-90)).toBe(0);
    expect(cssGradientAngle(45)).toBe(135);
    expect(cssGradientAngle(720)).toBe(90);
  });

  it("draws gradients as CSS gradients and textures as their base colour", () => {
    const w = { r: 255, g: 255, b: 255, a: 255 };
    const k = { r: 0, g: 0, b: 0, a: 255 };
    expect(fillCss({ type: "linear", from: w, to: k, angleDeg: 90 })).toBe(
      "linear-gradient(180deg, rgb(255, 255, 255), rgb(0, 0, 0))",
    );
    expect(fillCss({ type: "radial", inner: w, outer: k })).toBe(
      "radial-gradient(ellipse farthest-corner, rgb(255, 255, 255), rgb(0, 0, 0))",
    );
    expect(fillCss({ type: "paper", base: { r: 1, g: 2, b: 3, a: 255 }, seed: 1 })).toBe("rgb(1, 2, 3)");
    expect(fillCss({ type: "grain", base: { r: 1, g: 2, b: 3, a: 128 }, amount: 0.5, seed: 1 })).toBe(
      `rgba(1, 2, 3, ${128 / 255})`,
    );
  });

  it("renders a texture thumbnail from a small square fill layer of the preset", () => {
    const l = textureThumbLayer(TEXTURE_PRESETS[0]);
    expect(l.kind).toEqual({ type: "fill", fill: TEXTURE_PRESETS[0].fill });
    expect(l.transform).toMatchObject({ width: TEXTURE_THUMB_WORLD, height: TEXTURE_THUMB_WORLD, rotationDeg: 0 });
    expect(textureThumbLayer(TEXTURE_PRESETS[0]).id).toBe(l.id);
    expect(textureThumbLayer(TEXTURE_PRESETS[1]).id).not.toBe(l.id);
  });
});

describe("blur", () => {
  it("levels are 1, 2.5 and 5 % of the long edge, all within MAX_BLUR", () => {
    expect(BLUR_PRESETS.map((b) => [b.level, b.blur])).toEqual([
      ["soft", 0.01],
      ["medium", 0.025],
      ["strong", 0.05],
    ]);
    for (const b of BLUR_PRESETS) expect(b.blur).toBeLessThanOrEqual(MAX_BLUR);
    expect(blurOf(DEFAULT_BLUR_LEVEL)).toBe(0.025);
  });

  it("finds a preset level back from its blur; anything else is none", () => {
    for (const b of BLUR_PRESETS) expect(blurLevelOf(b.blur)).toBe(b.level);
    expect(blurLevelOf(0.03)).toBeNull();
    expect(blurLevelOf(0)).toBeNull();
  });

  it("a photo background is the whole photo, no filter, full amount, at the blur", () => {
    const kind = photoBackground({ asset: A, width: 4000, height: 3000 }, 0.05);
    expect(kind).toEqual({
      type: "image",
      asset: A,
      srcWidth: 4000,
      srcHeight: 3000,
      crop: CROP_FULL,
      adjust: { filter: null, amount: 1, blur: 0.05 },
    });
  });

  it("a new blur keeps the photo, its crop and any filter", () => {
    const kind: ImageKind = {
      ...image(A, 1200, 1600),
      crop: { x: 0.1, y: 0, w: 0.8, h: 1 },
      adjust: { filter: "mono", amount: 0.5, blur: 0.01 },
    };
    const out = withBlur(kind, 0.05);
    expect(out).toEqual({ ...kind, adjust: { filter: "mono", amount: 0.5, blur: 0.05 } });
    expect(kind.adjust?.blur).toBe(0.01);
    expect(withBlur(image(B), 0.025).adjust).toEqual({ filter: null, amount: 1, blur: 0.025 });
  });
});

describe("the current background", () => {
  const sunset = GRADIENT_PRESETS[0].fill;
  const paper = TEXTURE_PRESETS[0].fill;

  it("is the solid colour without a background layer", () => {
    const p = project(layer("img1", image(A)));
    const bg = currentBackground(p);
    expect(bg).toEqual({ type: "solid", color: p.background });
    expect(tabOf(bg)).toBe("color");
    expect(isCurrentColor(bg, { r: 255, g: 255, b: 255, a: 255 })).toBe(true);
    expect(isCurrentColor(bg, { r: 0, g: 0, b: 0, a: 255 })).toBe(false);
    expect(isCurrentFill(bg, sunset)).toBe(false);
  });

  it("is the bg- layer's fill, opening on its tab, and hides the solid colour", () => {
    const grad = currentBackground(project(layer("bg-1", fillKind(sunset)), layer("img1", image(A))));
    expect(tabOf(grad)).toBe("gradient");
    expect(isCurrentFill(grad, sunset)).toBe(true);
    expect(isCurrentFill(grad, GRADIENT_PRESETS[1].fill)).toBe(false);
    expect(isCurrentColor(grad, { r: 255, g: 255, b: 255, a: 255 })).toBe(false);
    expect(tabOf(currentBackground(project(layer("bg-1", fillKind(GRADIENT_PRESETS[7].fill)))))).toBe("gradient");

    const tex = currentBackground(project(layer("bg-1", fillKind(paper))));
    expect(tabOf(tex)).toBe("texture");
    expect(isCurrentFill(tex, paper)).toBe(true);
  });

  it("matches a fill read back from disk with its keys in another order", () => {
    if (sunset.type !== "linear") throw new Error("not linear");
    const disk = JSON.parse(
      `{"angleDeg":${sunset.angleDeg},"to":${JSON.stringify(sunset.to)},"from":${JSON.stringify(sunset.from)},"type":"linear"}`,
    ) as typeof sunset;
    expect(isCurrentFill(currentBackground(project(layer("bg-1", fillKind(disk)))), sunset)).toBe(true);
  });

  it("is a photo by its asset, whatever the blur", () => {
    const bg = currentBackground(project(layer("bg-1", photoBackground({ asset: A, width: 4000, height: 3000 }, 0.01))));
    expect(tabOf(bg)).toBe("photo");
    expect(isCurrentPhoto(bg, { asset: A, width: 4000, height: 3000 })).toBe(true);
    expect(isCurrentPhoto(bg, { asset: B, width: 4000, height: 3000 })).toBe(false);
    expect(isCurrentFill(bg, sunset)).toBe(false);
  });

  it("ignores image layers that are not the background", () => {
    const bg = currentBackground(project(layer("img1", image(A))));
    expect(isCurrentPhoto(bg, { asset: A, width: 4000, height: 3000 })).toBe(false);
  });
});

describe("canvas photos", () => {
  it("lists each photo once, the background's first, then the stack top first", () => {
    const p = project(
      layer("bg-1", image(B, 800, 600)),
      layer("img1", image(A)),
      layer("text", { type: "shape", shape: "rect", fill: { r: 0, g: 0, b: 0, a: 255 } }),
      layer("img2", image("c".repeat(64), 1000, 2000)),
      layer("img3", image(A)),
    );
    expect(canvasPhotos(p)).toEqual([
      { asset: B, width: 800, height: 600 },
      { asset: A, width: 4000, height: 3000 },
      { asset: "c".repeat(64), width: 1000, height: 2000 },
    ]);
  });

  it("is empty without photos", () => {
    expect(canvasPhotos(project(layer("bg-1", fillKind(GRADIENT_PRESETS[0].fill))))).toEqual([]);
  });
});
