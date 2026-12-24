import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { coverCrop, initGeometrySync, layerWorldBounds } from "../core/geometry";
import { type Aspect, type Layer, MAX_SLIDES, MIN_SLIDES, type Project, type Rect } from "../core/types";
import { isBackgroundLayer, slideSize } from "../editor/layerOps";
import { DUMP_MAX_PHOTOS, DUMP_MIN_PHOTOS, dumpVariants } from "./dumpLayouts";
import type { ImageSource } from "./types";

const ASPECTS: readonly Aspect[] = ["portrait3x4", "portrait4x5", "square"];
const COUNTS = [DUMP_MIN_PHOTOS, 6, 7, 8, 9, 11, 13, 16, 19, DUMP_MAX_PHOTOS];
const SEEDS = [0, 1, 2, 3, 4, 5];
const CROSSING = ["Edge to edge", "Scrapbook", "Film", "Soft blur"];

/** Phone photos of mixed orientation, each its own asset. */
const SIZES = [
  [4032, 3024],
  [3024, 4032],
  [3024, 4032],
  [4032, 2268],
  [3000, 3000],
  [2268, 4032],
  [4000, 3000],
] as const;
const mixed = (n: number): ImageSource[] =>
  Array.from({ length: n }, (_, i) => {
    const [width, height] = SIZES[i % SIZES.length];
    return { asset: `photo${i}`, width, height };
  });
const same = (n: number, width: number, height: number): ImageSource[] =>
  Array.from({ length: n }, (_, i) => ({ asset: `photo${i}`, width, height }));

const photoLayers = (p: Project) => p.layers.filter((l) => l.kind.type === "image" && !isBackgroundLayer(l));
const assets = (p: Project) => photoLayers(p).map((l) => (l.kind.type === "image" ? l.kind.asset : ""));
/** The layer's box before it is turned. */
const box = ({ transform: t }: Layer): Rect => ({
  x: t.cx - t.width / 2,
  y: t.cy - t.height / 2,
  w: t.width,
  h: t.height,
});
const boxes = (p: Project) => photoLayers(p).map(box);
const crosses = (r: Rect, sw: number) => {
  const seam = (Math.floor(r.x / sw) + 1) * sw;
  return seam - r.x > 0.05 * sw && r.x + r.w - seam > 0.05 * sw;
};
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const kept = (src: ImageSource, r: Rect) => {
  const c = coverCrop(src.width, src.height, r.w, r.h);
  return c.w * c.h;
};
const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const variant = (label: string, photos: readonly ImageSource[], aspect: Aspect, seed: number) => {
  const v = dumpVariants(photos, aspect, seed).find((x) => x.label === label);
  if (!v) throw new Error(`no variant ${label}`);
  return v.project;
};

beforeAll(() => {
  initGeometrySync(readFileSync(new URL("../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url)));
});

describe.each(ASPECTS)("at %s", (aspect) => {
  const sets: [string, (n: number) => ImageSource[]][] = [
    ["mixed", mixed],
    ["landscape", (n) => same(n, 4032, 3024)],
    ["portrait", (n) => same(n, 3024, 4032)],
  ];
  it.each(sets)("keeps the rules for %s photos", (_name, make) => {
    for (const n of COUNTS) {
      const photos = make(n);
      for (const seed of SEEDS) {
        const variants = dumpVariants(photos, aspect, seed);
        expect(variants).toHaveLength(6);
        for (const { id, label, project: p } of variants) {
          const at = `${label}, ${n} photos, seed ${seed}`;
          const [sw, sh] = slideSize(p);
          expect(p.aspect).toBe(aspect);
          // Every photo once, in pick order.
          expect(assets(p), at).toEqual(photos.map((x) => x.asset));
          expect(p.layers.some((l) => l.kind.type === "text")).toBe(false);
          expect(p.slideCount, at).toBeGreaterThanOrEqual(MIN_SLIDES);
          expect(p.slideCount, at).toBeLessThanOrEqual(MAX_SLIDES);
          const perSlide = n / p.slideCount;
          expect(perSlide, at).toBeGreaterThanOrEqual(1);
          expect(perSlide, at).toBeLessThanOrEqual(4);
          // Ids: unique, and stable for the preview cache.
          expect(new Set(p.layers.map((l) => l.id)).size).toBe(p.layers.length);
          for (const l of p.layers) expect(l.id.replace(/^bg-/, "").startsWith(`${id}-`)).toBe(true);
          // Everything is on the canvas (a tilted corner may stick out a little), and no slide is empty.
          const covered = new Set<number>();
          for (const l of p.layers) {
            if (isBackgroundLayer(l)) continue;
            const b = layerWorldBounds(l.transform);
            const slack = l.transform.rotationDeg === 0 ? 1e-6 : 0.04 * sw;
            const inside =
              b.x >= -slack && b.y >= -slack && b.x + b.w <= p.slideCount * sw + slack && b.y + b.h <= sh + slack;
            expect(inside, `${at}: ${JSON.stringify(b)}`).toBe(true);
            if (l.kind.type !== "image") continue;
            for (let s = 0; s < p.slideCount; s++) if (b.x < (s + 1) * sw - 1 && b.x + b.w > s * sw + 1) covered.add(s);
          }
          expect(covered.size, at).toBe(p.slideCount);
          // Reading order: slide by slide, then to the right or down.
          const rects = boxes(p);
          for (let i = 1; i < n; i++) {
            const [a, b] = [rects[i - 1], rects[i]];
            const [sa, sb] = [Math.floor(a.x / sw), Math.floor(b.x / sw)];
            expect(sb, at).toBeGreaterThanOrEqual(sa);
            expect(sb > sa || b.x > a.x + 1 || b.y > a.y, at).toBe(true);
          }
          if (CROSSING.includes(label)) expect(rects.some((r) => crosses(r, sw)), at).toBe(true);
          if (label !== "Scrapbook") {
            for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) expect(overlap(rects[i], rects[j]), at).toBe(false);
          }
        }
      }
    }
  });

  it("tiles without gaps", () => {
    for (const n of COUNTS) {
      for (const seed of SEEDS) {
        const edge = variant("Edge to edge", mixed(n), aspect, seed);
        const [sw, sh] = slideSize(edge);
        const area = (r: Rect) => r.w * r.h;
        const total = (rects: readonly Rect[]) => rects.reduce((s, r) => s + area(r), 0);
        // No overlaps (above), inside the canvas and all of its area: shared edges are exact.
        expect(total(boxes(edge))).toBe(edge.slideCount * sw * sh);
        for (const r of boxes(edge)) for (const v of [r.x, r.y, r.w, r.h]) expect(Number.isInteger(v)).toBe(true);

        // Both strips of film are unbroken (a tall frame is part of both).
        const film = variant("Film", mixed(n), aspect, seed);
        const frames = boxes(film);
        const [top, bottom] = [Math.min(...frames.map((r) => r.y)), Math.max(...frames.map((r) => r.y + r.h))];
        for (const strip of [frames.filter((r) => r.y === top), frames.filter((r) => r.y + r.h === bottom)]) {
          strip.sort((a, b) => a.x - b.x);
          expect(strip[0].x).toBe(0);
          strip.slice(1).forEach((r, i) => expect(r.x).toBe(strip[i].x + strip[i].w));
          expect(strip[strip.length - 1].x + strip[strip.length - 1].w).toBe(film.slideCount * sw);
        }

        // Cards grown by half the gap touch, but for the margins.
        const gap = 36;
        const blur = variant("Soft blur", mixed(n), aspect, seed);
        const grown = boxes(blur).map((r) => ({ x: r.x - gap / 2, y: r.y - gap / 2, w: r.w + gap, h: r.h + gap }));
        const [x0, x1] = [Math.min(...grown.map((r) => r.x)), Math.max(...grown.map((r) => r.x + r.w))];
        const [y0, y1] = [Math.min(...grown.map((r) => r.y)), Math.max(...grown.map((r) => r.y + r.h))];
        expect(total(grown)).toBe((x1 - x0) * (y1 - y0));
      }
    }
  });

  it("crops little, and clearly less than cells given out without looking", () => {
    const ours: Record<string, number[]> = {};
    const naive: Record<string, number[]> = {};
    for (const n of [5, 9, 14, 20]) {
      const photos = mixed(n);
      for (const seed of SEEDS) {
        for (const { label, project } of dumpVariants(photos, aspect, seed)) {
          boxes(project).forEach((r, i) => {
            (ours[label] ??= []).push(kept(photos[i], r));
            // The same cells, with the photos moved on by one.
            (naive[label] ??= []).push(kept(photos[(i + 1) % n], r));
          });
        }
      }
    }
    for (const label of Object.keys(ours)) {
      expect(mean(ours[label]), label).toBeGreaterThan(label === "Clean grid" ? 0.7 : 0.8);
      expect(mean(ours[label]), label).toBeGreaterThan(mean(naive[label]) + 0.08);
    }
  });

  it("is the same for the same seed and another arrangement for the next", () => {
    for (const n of [5, 9, 20]) {
      const photos = mixed(n);
      for (const seed of SEEDS) {
        const [a, b, next] = [seed, seed, seed + 1].map((s) => dumpVariants(photos, aspect, s));
        expect(a).toEqual(b);
        a.forEach((v, i) => {
          expect(next[i].id).not.toBe(v.id);
          expect(boxes(next[i].project), `${v.label}, ${n} photos, seed ${seed}`).not.toEqual(boxes(v.project));
        });
      }
    }
  });
});

it("gives six different arrangements", () => {
  const variants = dumpVariants(mixed(9), "portrait3x4", 1);
  expect(new Set(variants.map((v) => v.label)).size).toBe(6);
  expect(new Set(variants.map((v) => JSON.stringify(boxes(v.project)))).size).toBe(6);
});

it("takes too few and too many photos, and odd sizes", () => {
  expect(dumpVariants([], "square", 1)).toEqual([]);
  for (const aspect of ASPECTS) {
    for (const n of [1, 2, 3, 4, 25]) {
      for (const seed of [...SEEDS, -3, 1.5]) {
        for (const { project: p } of dumpVariants(mixed(n), aspect, seed)) {
          expect(assets(p)).toEqual(mixed(Math.min(n, DUMP_MAX_PHOTOS)).map((x) => x.asset));
          expect(p.slideCount).toBeGreaterThanOrEqual(MIN_SLIDES);
          expect(p.slideCount).toBeLessThanOrEqual(MAX_SLIDES);
        }
      }
    }
    for (const photos of [same(20, 12000, 1000), same(20, 500, 9000), same(7, 0, 0)]) {
      for (const { project: p } of dumpVariants(photos, aspect, 2)) {
        expect(assets(p)).toHaveLength(photos.length);
        expect(p.slideCount).toBeLessThanOrEqual(MAX_SLIDES);
      }
    }
  }
});

it("is fast", () => {
  dumpVariants(mixed(20), "portrait3x4", 0);
  const times = SEEDS.map((seed) => {
    const start = performance.now();
    dumpVariants(mixed(20), "portrait3x4", seed);
    return performance.now() - start;
  });
  expect(Math.min(...times)).toBeLessThan(50);
});
