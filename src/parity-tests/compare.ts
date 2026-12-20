// T3 preview/export parity limits (plan §8):
//  - every marker (pure red / green / blue / magenta blob) in the core render
//    has a counterpart in the preview whose centroid is within ±1 px per axis;
//  - over "flat" pixels (3×3 neighbourhood in the core render varies by ≤ 4 in
//    every channel) the mean absolute error is ≤ 2/255 in each of R, G, B.
// Pure functions over straight RGBA8 buffers, so they run in Node and are unit
// tested with synthetic images.

export interface RgbaImage {
  width: number;
  height: number;
  /** Straight RGBA8, row-major, `width * height * 4` bytes. */
  data: Uint8Array;
}

export interface ParityLimits {
  markerTolerancePx: number;
  /** Euclidean RGB distance from the pure marker colour that still counts. */
  markerColourDistance: number;
  /** Blobs smaller than this many pixels are anti-aliasing debris, not markers. */
  markerMinPixels: number;
  flatMaxDeviation: number;
  maxMeanAbsError: number;
  /** Worst 32 px tile mean (any channel). Catches local faults the slide mean dilutes. */
  maxWorstTileError: number;
}

export const T3_LIMITS: ParityLimits = {
  markerTolerancePx: 1,
  // Wide enough for markers drawn at 0.8 opacity over a light background
  // (≈ 70 from pure), still far from every other fixture colour (≥ 140).
  markerColourDistance: 96,
  markerMinPixels: 4,
  flatMaxDeviation: 4,
  maxMeanAbsError: 2,
  // Real fixtures ≤ 0.56; a missing layer ≈ 30, a 2 px shift ≈ 3.6 (negative controls).
  maxWorstTileError: 2,
};

export const MARKER_COLOURS = {
  red: [255, 0, 0],
  green: [0, 255, 0],
  blue: [0, 0, 255],
  magenta: [255, 0, 255],
} as const;

export type MarkerColour = keyof typeof MARKER_COLOURS;

export interface Blob {
  x: number;
  y: number;
  pixels: number;
}

export interface MarkerMatch {
  colour: MarkerColour;
  core: Blob;
  preview: Blob | null;
  dx: number;
  dy: number;
}

export interface ParityReport {
  pass: boolean;
  reasons: string[];
  markers: MarkerMatch[];
  /** Preview blobs with no core counterpart, per colour. */
  extraPreviewMarkers: Partial<Record<MarkerColour, number>>;
  flatPixels: number;
  /** Mean |core − preview| over flat pixels, per channel R, G, B. */
  meanAbsError: [number, number, number];
  /**
   * Worst per-tile mean (any channel) over flat pixels; a pass criterion
   * (`maxWorstTileError`). A whole-slide mean alone dilutes local faults (a
   * missing text layer or a 2 px shift still passes it).
   */
  worstTile: { x: number; y: number; meanAbsError: number };
}

export const TILE_SIZE = 32;
/** Tiles with fewer flat pixels than this are too edgy to judge. */
const TILE_MIN_FLAT = 64;

/**
 * Connected blobs (4-connectivity) of pixels within `maxDistance` of `rgb`,
 * with their centroids in pixel-centre coordinates.
 */
export function findBlobs(img: RgbaImage, rgb: readonly number[], maxDistance: number, minPixels: number): Blob[] {
  const { width: w, height: h, data } = img;
  const max2 = maxDistance * maxDistance;
  const hit = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const dr = data[i * 4] - rgb[0];
    const dg = data[i * 4 + 1] - rgb[1];
    const db = data[i * 4 + 2] - rgb[2];
    if (data[i * 4 + 3] >= 128 && dr * dr + dg * dg + db * db <= max2) hit[i] = 1;
  }
  const blobs: Blob[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (hit[start] !== 1) continue;
    hit[start] = 2;
    stack.push(start);
    let n = 0;
    let sx = 0;
    let sy = 0;
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i - x) / w;
      n++;
      sx += x + 0.5;
      sy += y + 0.5;
      const visit = (j: number) => {
        if (hit[j] === 1) {
          hit[j] = 2;
          stack.push(j);
        }
      };
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y < h - 1) visit(i + w);
    }
    if (n >= minPixels) blobs.push({ x: sx / n, y: sy / n, pixels: n });
  }
  return blobs;
}

/** True where the core render's 3×3 neighbourhood varies by ≤ `maxDev` in every channel. */
export function flatMask(img: RgbaImage, maxDev: number): Uint8Array {
  const { width: w, height: h, data } = img;
  const mask = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let flat = true;
      for (let c = 0; c < 3 && flat; c++) {
        let lo = 255;
        let hi = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const v = data[((y + dy) * w + (x + dx)) * 4 + c];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
        flat = hi - lo <= maxDev;
      }
      if (flat) mask[y * w + x] = 1;
    }
  }
  return mask;
}

export function compareRenders(core: RgbaImage, preview: RgbaImage, limits: ParityLimits = T3_LIMITS): ParityReport {
  const reasons: string[] = [];
  const report: ParityReport = {
    pass: false,
    reasons,
    markers: [],
    extraPreviewMarkers: {},
    flatPixels: 0,
    meanAbsError: [0, 0, 0],
    worstTile: { x: 0, y: 0, meanAbsError: 0 },
  };
  if (core.width !== preview.width || core.height !== preview.height) {
    reasons.push(`size differs: core ${core.width}×${core.height}, preview ${preview.width}×${preview.height}`);
    return report;
  }

  for (const colour of Object.keys(MARKER_COLOURS) as MarkerColour[]) {
    const rgb = MARKER_COLOURS[colour];
    const want = findBlobs(core, rgb, limits.markerColourDistance, limits.markerMinPixels);
    const pool = findBlobs(preview, rgb, limits.markerColourDistance, limits.markerMinPixels);
    for (const c of want) {
      let best = -1;
      let bestD = Infinity;
      pool.forEach((p, i) => {
        const d = Math.hypot(p.x - c.x, p.y - c.y);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      const p = best >= 0 ? pool.splice(best, 1)[0] : null;
      const m: MarkerMatch = { colour, core: c, preview: p, dx: p ? p.x - c.x : NaN, dy: p ? p.y - c.y : NaN };
      report.markers.push(m);
      const at = `${colour} marker at (${c.x.toFixed(1)}, ${c.y.toFixed(1)})`;
      if (!p) reasons.push(`${at}: missing in preview`);
      else if (Math.abs(m.dx) > limits.markerTolerancePx || Math.abs(m.dy) > limits.markerTolerancePx) {
        reasons.push(`${at}: preview off by (${m.dx.toFixed(2)}, ${m.dy.toFixed(2)}) px`);
      }
    }
    if (pool.length) {
      report.extraPreviewMarkers[colour] = pool.length;
      reasons.push(`${pool.length} ${colour} marker(s) in preview not in core`);
    }
  }

  const flat = flatMask(core, limits.flatMaxDeviation);
  const sum = [0, 0, 0];
  let n = 0;
  const tilesX = Math.ceil(core.width / TILE_SIZE);
  const tileSum = new Float64Array(tilesX * Math.ceil(core.height / TILE_SIZE) * 3);
  const tileN = new Uint32Array(tileSum.length / 3);
  for (let i = 0; i < flat.length; i++) {
    if (!flat[i]) continue;
    n++;
    const x = i % core.width;
    const tile = Math.floor((i - x) / core.width / TILE_SIZE) * tilesX + Math.floor(x / TILE_SIZE);
    tileN[tile]++;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(core.data[i * 4 + c] - preview.data[i * 4 + c]);
      sum[c] += d;
      tileSum[tile * 3 + c] += d;
    }
  }
  for (let t = 0; t < tileN.length; t++) {
    if (tileN[t] < TILE_MIN_FLAT) continue;
    const e = Math.max(tileSum[t * 3], tileSum[t * 3 + 1], tileSum[t * 3 + 2]) / tileN[t];
    if (e > report.worstTile.meanAbsError) {
      report.worstTile = { x: (t % tilesX) * TILE_SIZE, y: Math.floor(t / tilesX) * TILE_SIZE, meanAbsError: e };
    }
  }
  report.flatPixels = n;
  report.meanAbsError = n ? [sum[0] / n, sum[1] / n, sum[2] / n] : [0, 0, 0];
  if (n === 0) reasons.push("no flat pixels to compare");
  report.meanAbsError.forEach((e, c) => {
    if (e > limits.maxMeanAbsError) {
      reasons.push(`mean abs error ${"RGB"[c]} = ${e.toFixed(3)} > ${limits.maxMeanAbsError}`);
    }
  });

  if (report.worstTile.meanAbsError > limits.maxWorstTileError) {
    const t = report.worstTile;
    reasons.push(`worst tile at (${t.x}, ${t.y}) mean abs error ${t.meanAbsError.toFixed(3)} > ${limits.maxWorstTileError}`);
  }

  report.pass = reasons.length === 0;
  return report;
}
