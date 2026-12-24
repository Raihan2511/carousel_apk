// Photo dump: 5–20 photos -> several ready carousels (pure). Lane E2.
//
// Each style has a list of blocks: a block covers 1–3 slides and splits them
// into cells for the next few photos. `arrange` picks the row of blocks that
// crops the photos least (dynamic programming over the pick order), so
// landscape photos end up in wide cells and portraits in tall ones; the seed
// nudges the choice. All randomness comes from the seed.

import { coverCrop } from "../core/geometry";
import type { Aspect, Frame, Layer, Mask, Project, Rect, Rgba8 } from "../core/types";
import { blurOf, photoBackground, TEXTURE_PRESETS } from "../editor/background/backgroundOps";
import { ROUNDED_RADIUS_FRACTION } from "../editor/collage/collageOps";
import { newImageLayer, slideSize, upsertBackgroundLayer } from "../editor/layerOps";
import { draftProject, itemLayer, withStableIds } from "./build";
import type { DumpVariant, ImageSource } from "./types";

export const DUMP_MIN_PHOTOS = 5;
export const DUMP_MAX_PHOTOS = 20;

const PROJECT_NAME = "Photo dump";

// ---- seeded randomness -----------------------------------------------------------

/** FNV-1a, 32 bits. */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

type Random = () => number;

/** mulberry32: numbers in 0..1. */
function random(seed: number): Random {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `list[seed]`, wrapping round, so the next seed gives another one. */
const pick = <T>(list: readonly T[], seed: number): T => {
  const i = Number.isFinite(seed) ? Math.trunc(seed) % list.length : 0;
  return list[i < 0 ? i + list.length : i];
};

// ---- blocks ------------------------------------------------------------------------

/** A cell (which of the block's photos it holds), or cells side by side or stacked. */
type Tree = number | { dir: "row" | "col"; of: readonly Tree[] };

const row = (...of: Tree[]): Tree => ({ dir: "row", of });
const col = (...of: Tree[]): Tree => ({ dir: "col", of });

interface Block {
  slides: number;
  photos: number;
  tree: Tree;
}

const count = (t: Tree): number => (typeof t === "number" ? 1 : t.of.reduce<number>((n, c) => n + count(c), 0));
const block = (slides: number, tree: Tree): Block => ({ slides, photos: count(tree), tree });

/** One photo over two slides: for panoramas, and what makes a dump of one photo possible. */
const PANORAMA = block(2, 0);
/** Only a photo at least this wide gets two slides to itself. */
const PANORAMA_ASPECT = 1.9;

const GRID_BLOCKS: readonly Block[] = [
  PANORAMA,
  block(1, 0),
  block(1, col(0, 1)),
  block(1, row(0, 1)),
  block(1, col(0, 1, 2)),
  block(1, col(0, row(1, 2))),
  block(1, col(row(0, 1), 2)),
  block(1, col(row(0, 1), row(2, 3))),
];

const TILED_BLOCKS: readonly Block[] = [
  PANORAMA,
  block(1, 0),
  block(1, col(0, 1)),
  block(1, row(0, 1)),
  block(1, col(0, row(1, 2))),
  block(1, col(row(0, 1), 2)),
  block(1, row(0, col(1, 2))),
  block(1, row(col(0, 1), 2)),
  block(2, row(0, 1, 2)),
  block(2, row(col(0, 1), 2)),
  block(2, row(0, col(1, 2))),
  block(2, row(col(0, 1), col(2, 3))),
  block(2, row(0, col(1, 2), 3)),
  block(2, row(col(0, 1), 2, col(3, 4))),
  block(2, col(0, row(1, 2))),
  block(2, col(0, row(1, 2, 3))),
  block(2, col(row(0, 2), 1)),
  block(2, col(row(0, 2), row(1, 3))),
  block(2, col(row(0, 2), row(1, 3, 4))),
  block(3, row(0, 1, 2, 3)),
  block(3, row(0, col(1, 2), 3)),
  block(3, row(0, col(1, 2), col(3, 4))),
  block(3, row(col(0, 1), 2, col(3, 4))),
  block(3, row(col(0, 1), col(2, 3), 4)),
  block(3, row(col(0, 1), col(2, 3), col(4, 5))),
];

const SCRAP_BLOCKS: readonly Block[] = [
  PANORAMA,
  block(1, 0),
  block(1, col(0, 1)),
  block(1, col(0, row(1, 2))),
  block(1, col(row(0, 1), 2)),
  block(2, row(0, 1, 2)),
  block(2, row(col(0, 1), 2)),
  block(2, row(0, col(1, 2))),
  block(2, row(0, col(1, 2), 3)),
  block(2, row(col(0, 1), 2, col(3, 4))),
  block(2, col(row(0, 2), row(1, 3))),
  block(2, col(row(0, 2), row(1, 3, 4))),
  block(3, row(0, col(1, 2), col(3, 4))),
  block(3, row(col(0, 1), col(2, 3), 4)),
  block(3, row(col(0, 1), 2, col(3, 4))),
];

const AIRY_BLOCKS: readonly Block[] = [
  PANORAMA,
  block(1, 0),
  block(1, col(0, 1)),
  block(1, row(0, 1)),
  block(2, row(0, 1, 2)),
];

/** Two film strips of `top` and `bottom` photos, numbered in every order that runs about left to right. */
function filmBlocks(slides: number, top: number, bottom: number): Block[] {
  const out: Block[] = [];
  const walk = (a: number[], b: number[]) => {
    const n = a.length + b.length;
    if (n === top + bottom) {
      out.push(block(slides, col(row(...a), row(...b))));
      return;
    }
    const [atA, atB] = [a.length / top, b.length / bottom];
    if (a.length < top && (b.length === bottom || atA <= atB + 0.2)) walk([...a, n], b);
    if (b.length < bottom && (a.length === top || atB <= atA + 0.2)) walk(a, [...b, n]);
  };
  walk([], []);
  return out;
}

/** Two strips, or one tall frame in the place of both. */
const FILM_BLOCKS: readonly Block[] = [
  PANORAMA,
  block(1, 0),
  block(1, row(0, 1)),
  block(2, row(0, 1)),
  block(2, row(0, 1, 2)),
  block(3, row(0, 1, 2, 3)),
  block(2, row(0, col(1, 2))),
  block(2, row(col(0, 1), 2)),
  block(2, row(0, col(1, 2), 3)),
  ...filmBlocks(1, 1, 1),
  ...filmBlocks(1, 1, 2),
  ...filmBlocks(1, 2, 1),
  ...filmBlocks(2, 1, 2),
  ...filmBlocks(2, 2, 1),
  ...filmBlocks(2, 2, 2),
  ...filmBlocks(2, 2, 3),
  ...filmBlocks(2, 3, 2),
  ...filmBlocks(2, 3, 3),
  ...filmBlocks(3, 3, 3),
  ...filmBlocks(3, 3, 4),
  ...filmBlocks(3, 4, 3),
];

// ---- cells ---------------------------------------------------------------------------

/** How a style lays its blocks out; lengths in world px. */
interface Grid {
  blocks: readonly Block[];
  /** Between neighbouring cells. Even, so cells stay on whole px. */
  gap: number;
  /** Top and bottom of the canvas. */
  marginY: number;
  /** Left and right end of the canvas. */
  marginX: number;
  /** Between a block and the next one's slide. */
  side: number;
  /** Cells of equal size, not sized after their photos. */
  equal?: boolean;
  /** Fixed rows (top, bottom) for cells that are stacked. */
  strips?: readonly (readonly [number, number])[];
  /** Vertical edges sit on multiples of this. */
  step: number;
  /** Wanted photos per slide. */
  density: number;
  /** At least one photo must cross a seam. */
  crossing: boolean;
  /** Photos sit whole inside their cells instead of filling them. */
  whole?: boolean;
}

interface Edges {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** An edge this close to a seam (in slides) moves onto it: no slivers. */
const SEAM_SNAP = 0.14;
/** Smallest cell, in slide widths and slide heights. */
const MIN_CELL = 0.24;
/** Smallest longer side of a photo that sits whole in its cell, in slide widths. */
const MIN_WHOLE = 0.42;
/** Photos longer than this are cropped when their cell's shape is chosen. */
const LONGEST = 2.6;

/** Width / height, kept to a sane range. */
function photoAspect(p: ImageSource): number {
  const a = p.width / p.height;
  return Number.isFinite(a) && a > 0 ? Math.min(LONGEST, Math.max(1 / LONGEST, a)) : 1;
}

/** Share of a photo of aspect `a` that a cover crop to `w × h` keeps. */
const keptShare = (a: number, w: number, h: number) => Math.min((a * h) / w, w / (a * h));

/** Aspect at which `t` crops nothing. */
function naturalAspect(t: Tree, aspects: readonly number[]): number {
  if (typeof t === "number") return aspects[t];
  const of = t.of.map((c) => naturalAspect(c, aspects));
  return t.dir === "row" ? of.reduce((s, a) => s + a, 0) : 1 / of.reduce((s, a) => s + 1 / a, 0);
}

/** The cells of `t` in `box`, by photo; neighbours share exact edges. */
function split(t: Tree, box: Edges, aspects: readonly number[], g: Grid, sw: number, out: Edges[]) {
  if (typeof t === "number") {
    out[t] = box;
    return;
  }
  const strips = g.strips;
  if (t.dir === "col" && strips) {
    t.of.forEach((c, i) => split(c, { ...box, y0: strips[i][0], y1: strips[i][1] }, aspects, g, sw, out));
    return;
  }
  const isRow = t.dir === "row";
  const [lo, hi] = isRow ? [box.x0, box.x1] : [box.y0, box.y1];
  const shares = t.of.map((c) => {
    const a = g.equal ? 1 : naturalAspect(c, aspects);
    return isRow ? a : 1 / a;
  });
  const total = shares.reduce((s, v) => s + v, 0);
  let sum = 0;
  let from = lo;
  t.of.forEach((c, i) => {
    sum += shares[i];
    let to = hi;
    if (i < t.of.length - 1) {
      to = lo + (sum / total) * (hi - lo);
      if (isRow) {
        const seam = Math.round(to / sw) * sw;
        const snaps = Math.abs(to - seam) < SEAM_SNAP * sw && seam > lo && seam < hi;
        to = snaps ? seam : Math.round(to / g.step) * g.step;
      } else to = Math.round(to);
    }
    split(c, isRow ? { ...box, x0: from, x1: to } : { ...box, y0: from, y1: to }, aspects, g, sw, out);
    from = to;
  });
}

/**
 * The largest box of aspect `a` inside `cell`, `scale` times as large, with
 * `atX`, `atY` (0..1, 0.5 = middle) of the room left over before it.
 */
function fitIn(cell: Rect, a: number, scale = 1, atX = 0.5, atY = 0.5): Rect {
  const w = Math.min(cell.w, cell.h * a) * scale;
  const h = w / a;
  return { x: cell.x + (cell.w - w) * atX, y: cell.y + (cell.h - h) * atY, w, h };
}

/** Does `r` have a real part on both sides of a seam? */
function crossesSeam(r: Rect, sw: number): boolean {
  const seam = (Math.floor(r.x / sw) + 1) * sw;
  return seam - r.x > 0.08 * sw && r.x + r.w - seam > 0.08 * sw;
}

/**
 * The cells of a block that starts at x = 0. Null if one is too small, if they
 * do not read in photo order, or if nothing crosses one of the block's seams
 * (smaller blocks give the same).
 */
function blockCells(
  b: Block,
  aspects: readonly number[],
  g: Grid,
  sw: number,
  sh: number,
  first: boolean,
  last: boolean,
): Rect[] | null {
  const half = g.gap / 2;
  const box = {
    x0: (first ? g.marginX : g.side) - half,
    x1: b.slides * sw - (last ? g.marginX : g.side) + half,
    y0: g.marginY - half,
    y1: sh - g.marginY + half,
  };
  const edges: Edges[] = [];
  split(b.tree, box, aspects, g, sw, edges);
  const cells: Rect[] = edges.map((e) => ({
    x: e.x0 + half,
    y: e.y0 + half,
    w: e.x1 - e.x0 - g.gap,
    h: e.y1 - e.y0 - g.gap,
  }));
  const slideOf = (r: Rect) => Math.floor(r.x / sw);
  const ok = cells.every(
    (c, i) =>
      c.w >= MIN_CELL * sw &&
      c.h >= MIN_CELL * 0.8 * sh &&
      (i === 0 ||
        (slideOf(c) >= slideOf(cells[i - 1]) && (!g.strips || c.x > cells[i - 1].x + 1 || c.y > cells[i - 1].y))),
  );
  if (!ok) return null;
  for (let seam = sw; seam < b.slides * sw; seam += sw) {
    if (!cells.some((c) => c.x < seam && c.x + c.w > seam)) return null;
  }
  return cells;
}

// ---- choosing the blocks ---------------------------------------------------------------

/** What the seed can add to a block's cost: enough to change the choice, not to accept a bad crop. */
const JITTER = 1.1;
/** The same where photos are not cropped, only more or less large. */
const WHOLE_JITTER = 2.2;
const REPEAT_COST = 0.8;
/** Added to every other opening block, which ones alternating with the seed: the next seed opens differently. */
const OPENING_COST = 5;

/** One cell per photo, in order, and the slides they take. */
function arrange(aspects: readonly number[], g: Grid, sw: number, sh: number, seed: number, rnd: Random) {
  const n = aspects.length;
  const nb = g.blocks.length;
  interface Placed {
    cells: Rect[];
    cost: number;
    crosses: boolean;
  }
  /** Cheapest way to have placed the first `i` photos, ending with block `b`. */
  interface Step {
    cost: number;
    b: number;
    placed: Placed;
    from: Step | null;
  }
  // Two lists per count of photos: no seam crossed yet, and at least one.
  const steps: Step[][][] = Array.from({ length: n + 1 }, () => [[], []]);
  for (let i = 0; i < n; i++) {
    for (let b = 0; b < nb; b++) {
      const bl = g.blocks[b];
      const jitter = (g.whole ? WHOLE_JITTER : JITTER) * rnd() * bl.slides;
      const end = i + bl.photos;
      if (end > n || (i > 0 && steps[i][0].length + steps[i][1].length === 0)) continue;
      // Few and wide only, so there are never more than 20 slides; a single photo has no other choice.
      if (bl.slides > bl.photos && n > 1 && (n * 2 > DUMP_MAX_PHOTOS || aspects[i] < PANORAMA_ASPECT)) continue;
      if (bl.slides === 1 && bl.photos === n) continue; // a carousel has at least 2
      const own = aspects.slice(i, end);
      const cells = blockCells(bl, own, g, sw, sh, i === 0, end === n);
      if (!cells) continue;
      let cost = jitter + 0.9 * Math.abs(bl.photos - g.density * bl.slides);
      cells.forEach((c, k) => {
        const lost = -Math.log(keptShare(own[k], c.w, c.h));
        cost += 3 * lost + 6 * Math.max(0, lost - 0.3);
      });
      const shown = g.whole ? cells.map((c, k) => fitIn(c, own[k])) : cells;
      if (g.whole && bl.photos > 1 && shown.some((c) => Math.max(c.w, c.h) < MIN_WHOLE * sw)) continue;
      const placed = { cells, cost, crosses: shown.some((c) => crossesSeam(c, sw)) };
      if (i === 0) {
        if (pick([0, 1], seed) === b % 2) cost += OPENING_COST;
        steps[end][placed.crosses ? 1 : 0].push({ cost, b, placed, from: null });
        continue;
      }
      for (const crossed of [0, 1]) {
        let best: Step | null = null;
        for (const s of steps[i][crossed]) {
          const total = s.cost + cost + (s.b === b ? REPEAT_COST : 0);
          if (!best || total < best.cost) best = { cost: total, b, placed, from: s };
        }
        if (best) steps[end][crossed || placed.crosses ? 1 : 0].push(best);
      }
    }
  }
  const cheapest = (list: readonly Step[]) =>
    list.reduce<Step | null>((m, s) => (m && m.cost <= s.cost ? m : s), null);
  const [plain, crossing] = steps[n].map(cheapest);
  let last = g.crossing && crossing ? crossing : !plain || (crossing && crossing.cost < plain.cost) ? crossing : plain;
  const chain: Step[] = [];
  for (; last; last = last.from) chain.unshift(last);
  let slides = 0;
  const cells: Rect[] = [];
  for (const s of chain) {
    for (const c of s.placed.cells) cells.push({ ...c, x: c.x + slides * sw });
    slides += g.blocks[s.b].slides;
  }
  return { cells, slides };
}

// ---- styles ----------------------------------------------------------------------------

const rgb = (r: number, g: number, b: number): Rgba8 => ({ r, g, b, a: 255 });

interface Ctx {
  photos: readonly ImageSource[];
  aspects: readonly number[];
  sw: number;
  sh: number;
  seed: number;
  rnd: Random;
}

interface Style {
  id: string;
  label: string;
  grid: (c: Ctx) => Grid;
  /** The finished project: `p` is empty and has its slide count, `cells` hold the photos in order. */
  draw: (p: Project, cells: readonly Rect[], c: Ctx) => Project;
}

/** Photo `src` filling `rect`. */
const photoLayer = (src: ImageSource, rect: Rect, opts: { mask?: Mask; frame?: Frame } = {}, rot = 0): Layer => {
  const l = newImageLayer(src, rect, coverCrop(src.width, src.height, rect.w, rect.h), opts);
  return { ...l, transform: { ...l.transform, rotationDeg: rot } };
};

const texture = (p: Project, id: string): Project => {
  const preset = TEXTURE_PRESETS.find((t) => t.id === id);
  return preset ? upsertBackgroundLayer(p, { type: "fill", fill: preset.fill }) : p;
};

const GRID_COLORS = [rgb(255, 255, 255), rgb(245, 241, 234), rgb(28, 28, 30)];
const GRID_GAPS = [24, 16, 32];
const AIRY_COLORS = [rgb(250, 249, 246), rgb(255, 255, 255), rgb(240, 236, 228), rgb(232, 236, 233)];
const TAPES = [rgb(244, 232, 196), rgb(226, 172, 160), rgb(176, 198, 184)];

/** Width of a polaroid's white edge. */
const SCRAP_EDGE = 30;
const SCRAP_PAPER = rgb(253, 251, 246);

const FILM_BASE = rgb(12, 12, 13);
const FILM_LIGHT = rgb(226, 218, 200);
/** Width of the film's edge: the sprocket holes are this far apart, so a whole number of them fits a slide. */
const FILM_EDGE = 54;
const FILM_BAR = 12;

const STYLES: readonly Style[] = [
  {
    id: "grid",
    label: "Clean grid",
    grid: ({ seed }) => {
      const gap = pick(GRID_GAPS, seed);
      return {
        blocks: GRID_BLOCKS,
        gap,
        marginY: gap,
        marginX: gap,
        side: gap,
        equal: true,
        step: 1,
        density: 1.8,
        crossing: false,
      };
    },
    draw: (p, cells, { photos, seed }) => ({
      ...p,
      background: pick(GRID_COLORS, seed),
      layers: cells.map((r, i) => photoLayer(photos[i], r)),
    }),
  },
  {
    id: "edge",
    label: "Edge to edge",
    grid: () => ({
      blocks: TILED_BLOCKS,
      gap: 0,
      marginY: 0,
      marginX: 0,
      side: 0,
      step: 1,
      density: 1.9,
      crossing: true,
    }),
    draw: (p, cells, { photos }) => ({ ...p, layers: cells.map((r, i) => photoLayer(photos[i], r)) }),
  },
  {
    id: "scrapbook",
    label: "Scrapbook",
    grid: () => ({
      blocks: SCRAP_BLOCKS,
      gap: 36,
      marginY: 84,
      marginX: 64,
      side: 18,
      step: 1,
      density: 1.9,
      crossing: true,
      whole: true,
    }),
    draw: (p, cells, { photos, aspects, sw, sh, seed, rnd }) => {
      const tint = pick(TAPES, seed);
      let side = rnd() < 0.5 ? -1 : 1;
      const layers = cells.flatMap((cell, i) => {
        side = -side;
        const rot = side * (1.5 + 3.5 * rnd());
        const r = fitIn(cell, aspects[i], 0.96 + 0.07 * rnd(), 0.35 + 0.3 * rnd(), 0.35 + 0.3 * rnd());
        const frame: Frame = { style: "polaroid", color: SCRAP_PAPER, size: SCRAP_EDGE / Math.min(r.w, r.h) };
        const photo = photoLayer(photos[i], r, { frame }, rot);
        // The tape holds the middle of the photo's top edge.
        const a = (rot * Math.PI) / 180;
        const [cx, cy] = [r.x + r.w / 2 + (Math.sin(a) * r.h) / 2, r.y + r.h / 2 - (Math.cos(a) * r.h) / 2];
        const tape = { type: "sticker" as const, sticker: "tape-plain", cx: cx / sw, cy: cy / sh, size: 0.17, tint };
        return [photo, itemLayer({ ...tape, rot: rot + 8 * (rnd() - 0.5) }, photos, sw, sh)];
      });
      return texture({ ...p, layers }, "paper-kraft");
    },
  },
  {
    id: "film",
    label: "Film",
    grid: ({ sh, seed }) => {
      const margin = Math.round(0.05 * sh);
      const between = Math.round(0.04 * sh);
      const top = margin + Math.round(pick([0.5, 0.56, 0.44], seed) * (sh - 2 * margin - between));
      const strips = [[margin, top], [top + between, sh - margin]] as const;
      return {
        blocks: FILM_BLOCKS,
        gap: 0,
        marginY: margin,
        marginX: 0,
        side: 0,
        strips,
        step: FILM_EDGE,
        density: 2.5,
        crossing: true,
      };
    },
    draw: (p, cells, { photos, sw, sh }) => {
      const rect = (x: number, y: number, w: number, h: number, fill: Rgba8) =>
        itemLayer({ type: "shape", shape: "rect", x: x / sw, y: y / sh, w: w / sw, h: h / sh, fill }, photos, sw, sh);
      // Light behind the sprocket holes, a hair inside the frames.
      const lights = cells.map((r) => rect(r.x, r.y + 2, r.w, r.h - 4, FILM_LIGHT));
      const frames = cells.map((r, i) =>
        // A hair less than the edge, so rounding never drops a hole.
        photoLayer(photos[i], r, {
          frame: { style: "film", color: FILM_BASE, size: (0.99999 * FILM_EDGE) / Math.min(r.w, r.h) },
        }),
      );
      const bars = cells
        .filter((r) => r.x > 0)
        .map((r) => rect(r.x - FILM_BAR / 2, r.y + FILM_EDGE - 1, FILM_BAR, r.h - 2 * FILM_EDGE + 2, FILM_BASE));
      return texture({ ...p, layers: [...lights, ...frames, ...bars] }, "grain-charcoal");
    },
  },
  {
    id: "blur",
    label: "Soft blur",
    grid: () => ({
      blocks: TILED_BLOCKS,
      gap: 36,
      marginY: 96,
      marginX: 54,
      side: 18,
      step: 1,
      density: 1.9,
      crossing: true,
    }),
    draw: (p, cells, { photos, seed }) => {
      const layers = cells.map((r, i) => {
        const radius = 1.5 * ROUNDED_RADIUS_FRACTION * Math.min(r.w, r.h);
        return photoLayer(photos[i], r, { mask: { type: "roundedRect", radius } });
      });
      return upsertBackgroundLayer({ ...p, layers }, photoBackground(pick(photos, seed), blurOf("strong")));
    },
  },
  {
    id: "airy",
    label: "Airy",
    grid: ({ sh }) => ({
      blocks: AIRY_BLOCKS,
      gap: 80,
      marginY: Math.round(0.11 * sh),
      marginX: 130,
      side: 130,
      step: 1,
      density: 2,
      crossing: false,
      whole: true,
    }),
    draw: (p, cells, { photos, aspects, seed }) => {
      // Centred, or from side to side; and three sizes.
      const at = pick([[0.5, 0.5], [0, 1], [1, 0]], seed);
      const scale = pick([1, 0.92, 0.96], seed);
      return {
        ...p,
        background: pick(AIRY_COLORS, seed),
        layers: cells.map((r, i) => photoLayer(photos[i], fitIn(r, aspects[i], scale, at[i % 2]))),
      };
    },
  },
];

/** The arrangements of `photos` (kept in pick order) at `aspect`; another `seed` arranges them differently. */
export function dumpVariants(photos: readonly ImageSource[], aspect: Aspect, seed: number): DumpVariant[] {
  const used = photos.slice(0, DUMP_MAX_PHOTOS);
  if (used.length === 0) return [];
  const photosHash = hash32(used.map((p) => `${p.asset}:${p.width}x${p.height}`).join("|")).toString(16);
  const aspects = used.map(photoAspect);
  return STYLES.map((style) => {
    const id = `dump-${style.id}-${aspect}-${seed}-${photosHash}`;
    const draft = draftProject(id, aspect, 2, PROJECT_NAME);
    const [sw, sh] = slideSize(draft);
    const ctx: Ctx = { photos: used, aspects, sw, sh, seed, rnd: random(hash32(`${style.id}:${seed}`)) };
    const { cells, slides } = arrange(aspects, style.grid(ctx), sw, sh, seed, ctx.rnd);
    const project = style.draw({ ...draft, slideCount: slides }, cells, ctx);
    return { id, label: style.label, project: withStableIds(project, `${id}-`) };
  });
}
