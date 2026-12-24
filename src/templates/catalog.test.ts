// Every template builds at every aspect and keeps the catalogue's rules. Text
// on cuts and wrapping need fonts: `pnpm check:templates`.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { initGeometrySync, layerWorldBounds, worldSize } from "../core/geometry";
import { type Aspect, MAX_SLIDES, MIN_SLIDES } from "../core/types";
import { isBackgroundLayer } from "../editor/layerOps";
import { buildTemplate, photoSlots } from "./build";
import { TEMPLATES } from "./catalog";
import { testPhotos } from "./testPhotos";

const ASPECTS: readonly Aspect[] = ["portrait3x4", "portrait4x5", "square"];
const FONTS: Record<string, number[]> = {
  Inter: [400, 700],
  "Playfair Display": [400, 700],
  "Space Mono": [400, 700],
  "Bebas Neue": [400],
  Pacifico: [400],
};

beforeAll(() => {
  initGeometrySync(readFileSync(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url)));
});

it("has unique ids", () => {
  expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
});

describe.each(TEMPLATES.map((t) => [t.id, t] as const))("%s", (_id, spec) => {
  it("keeps the rules", () => {
    expect(spec.id).toMatch(/^[a-z0-9-]+$/);
    expect(spec.slides).toBeGreaterThanOrEqual(MIN_SLIDES);
    expect(spec.slides).toBeLessThanOrEqual(MAX_SLIDES);
    // Slots 0..n-1 are all used: a photo the user picks is never dropped.
    const used = new Set(spec.items.flatMap((i) => (i.type === "photo" ? [i.slot] : [])));
    if (spec.background.type === "photo") used.add(spec.background.slot);
    expect(used.size).toBe(photoSlots(spec));
    expect(used.size).toBeGreaterThan(0);
    for (const i of spec.items) if (i.type === "text") expect(FONTS[i.font]).toContain(i.weight ?? 400);
  });

  it.each(ASPECTS)("builds at %s", (aspect) => {
    const p = buildTemplate(spec, aspect, testPhotos(photoSlots(spec)));
    const [w, h] = worldSize(p);
    expect(new Set(p.layers.map((l) => l.id)).size).toBe(p.layers.length);
    const covered = new Set<number>();
    for (const l of p.layers) {
      const b = layerWorldBounds(l.transform);
      // Everything shows on the canvas.
      expect(b.x < w && b.y < h && b.x + b.w > 0 && b.y + b.h > 0).toBe(true);
      if (isBackgroundLayer(l)) continue;
      for (let s = 0; s < spec.slides; s++) if (b.x < ((s + 1) * w) / spec.slides && b.x + b.w > (s * w) / spec.slides) covered.add(s);
    }
    // No empty slide.
    expect(covered.size).toBe(spec.slides);
    // One photo is enough.
    expect(buildTemplate(spec, aspect, testPhotos(1)).layers).toHaveLength(p.layers.length);
  });
});
