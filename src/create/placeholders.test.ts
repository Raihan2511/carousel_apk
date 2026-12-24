import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { initGeometrySync } from "../core/geometry";
import type { Bitmap, DrawSources } from "../editor/draw";
import { isBackgroundLayer } from "../editor/layerOps";
import { buildTemplate, photoSlots } from "../templates/build";
import { TEMPLATES } from "../templates/catalog";
import { testPhotos } from "../templates/testPhotos";
import type { TemplateSpec } from "../templates/types";
import { isPlaceholder, placeholderPhotos, shapeFor, withPlaceholders } from "./placeholders";

const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const SPEC: TemplateSpec = {
  id: "t",
  family: "dump",
  label: "T",
  slides: 3,
  background: { type: "photo", slot: 2, blur: 0.05 },
  items: [
    { type: "photo", slot: 0, x: 0, y: 0, w: 3, h: 0.5 },
    { type: "photo", slot: 1, x: 0.1, y: 0.5, w: 0.3, h: 0.5, filter: "mono" },
    { type: "text", text: "Hi", x: 0, y: 0, w: 1, size: 0.1, font: "Inter", color: WHITE },
  ],
};

beforeAll(() => {
  initGeometrySync(readFileSync(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url)));
});

const bitmap = {} as Bitmap;
const fakeBase = () => ({
  image: vi.fn<DrawSources["image"]>(() => null),
  adjusted: vi.fn<DrawSources["adjusted"]>(() => null),
  raster: vi.fn<DrawSources["raster"]>(() => null),
});

describe("withPlaceholders", () => {
  it("never asks the core for a stand-in photo, blurred background included", () => {
    const base = fakeBase();
    const make = vi.fn(() => bitmap);
    const s = withPlaceholders(base, make);
    const p = buildTemplate(SPEC, "portrait3x4", placeholderPhotos(SPEC, "portrait3x4"));
    const images = p.layers.filter((l) => l.kind.type === "image");
    expect(images.some(isBackgroundLayer)).toBe(true);
    for (const l of images) {
      expect(s.image(l)).toBe(bitmap);
      const plain = l.kind.type === "image" && l.kind.adjust === null;
      expect(s.adjusted(l)).toBe(plain ? null : bitmap);
    }
    expect(base.image).not.toHaveBeenCalled();
    expect(base.adjusted).not.toHaveBeenCalled();
  });

  it("passes text and real photos through", () => {
    const base = fakeBase();
    const make = vi.fn(() => bitmap);
    const s = withPlaceholders(base, make);
    const p = buildTemplate(SPEC, "square", testPhotos(3));
    for (const l of p.layers) {
      s.image(l);
      s.adjusted(l);
      s.raster(l);
    }
    expect(make).not.toHaveBeenCalled();
    expect(base.image).toHaveBeenCalledTimes(p.layers.length);
    expect(base.raster).toHaveBeenCalledTimes(p.layers.length);
  });
});

describe("placeholderPhotos", () => {
  it("shapes each stand-in like its slot", () => {
    const shapes = placeholderPhotos(SPEC, "portrait3x4").map((p) => p.width / p.height);
    expect(shapes[0]).toBe(3);
    expect(shapes[1]).toBeLessThan(1);
    expect(shapes[2]).toBe(3);
    expect(shapeFor(1)).toBe("square");
    expect(shapeFor(1.5)).toBe("wide");
  });

  it("fills every slot of every template with a stand-in", () => {
    for (const t of TEMPLATES) {
      const photos = placeholderPhotos(t, "square");
      expect(photos).toHaveLength(photoSlots(t));
      expect(photos.every((p) => isPlaceholder(p.asset))).toBe(true);
    }
  });
});
