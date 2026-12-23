// Smoke test of the parity page itself (no core needed): a hand-built project
// whose marker positions are known analytically, rendered through the editor's
// draw code in Chromium. Catches a broken page, wasm load or view matrix before
// lane A1's fixtures exist.

import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";

import { type Layer, type Project, SCHEMA_VERSION, type Transform } from "../src/core/types";
import { findBlobs, MARKER_COLOURS } from "../src/parity-tests/compare";
import type { ParityInput } from "../src/parity-tests/protocol";

const tr = (cx: number, cy: number, width: number, height: number, rotationDeg = 0): Transform => ({
  cx,
  cy,
  width,
  height,
  rotationDeg,
  flipX: false,
  flipY: false,
});

function solidPng(w: number, h: number, rgb: readonly number[]): string {
  const png = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) png.data.set([rgb[0], rgb[1], rgb[2], 255], i * 4);
  return `data:image/png;base64,${PNG.sync.write(png).toString("base64")}`;
}

const base = { opacity: 1, blend: "normal" as const, mask: null, locked: false, hidden: false, frame: null };
const layers: Layer[] = [
  // Straddles the seam between slide 0 and 1.
  { id: "red", kind: { type: "shape", shape: "rect", fill: { r: 255, g: 0, b: 0, a: 255 } }, transform: tr(1080, 540, 200, 100), ...base },
  // A 90° turn of a symmetric ellipse leaves its centre where it was.
  { id: "green", kind: { type: "shape", shape: "ellipse", fill: { r: 0, g: 255, b: 0, a: 255 } }, transform: tr(300, 300, 120, 80, 90), ...base },
  // An image, cropped to its left half, in the middle of slide 1.
  {
    id: "blue",
    kind: { type: "image", asset: "blue", srcWidth: 64, srcHeight: 32, crop: { x: 0, y: 0, w: 0.5, h: 1 }, adjust: null },
    transform: tr(1620, 800, 160, 160),
    ...base,
  },
  // Rounded-rect mask on a magenta shape near slide 1's right edge.
  {
    id: "magenta",
    kind: { type: "shape", shape: "rect", fill: { r: 255, g: 0, b: 255, a: 255 } },
    transform: tr(2000, 200, 100, 60),
    ...base,
    mask: { type: "roundedRect", radius: 20 },
  },
];

const project: Project = {
  schemaVersion: SCHEMA_VERSION,
  id: "smoke",
  name: "smoke",
  aspect: "square",
  slideCount: 2,
  background: { r: 255, g: 255, b: 255, a: 255 },
  layers,
};

test("parity page renders slides with the core's geometry", async ({ page }) => {
  await page.goto("/parity.html");
  await page.waitForFunction(() => window.parityReady === true);
  const input: ParityInput = { project, images: { blue: solidPng(64, 32, MARKER_COLOURS.blue) }, texts: {} };
  const slides = await page.evaluate((arg) => window.parityRender!(arg), input);
  expect(slides).toHaveLength(2);

  const [s0, s1] = slides.map((u) => {
    const png = PNG.sync.read(Buffer.from(u.split(",")[1], "base64"));
    return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
  });
  expect([s0.width, s0.height]).toEqual([1080, 1080]);

  const blob = (img: typeof s0, c: keyof typeof MARKER_COLOURS) => findBlobs(img, MARKER_COLOURS[c], 60, 4);
  const near = (b: { x: number; y: number }[], x: number, y: number) => {
    expect(b).toHaveLength(1);
    expect(Math.abs(b[0].x - x)).toBeLessThanOrEqual(1);
    expect(Math.abs(b[0].y - y)).toBeLessThanOrEqual(1);
  };
  near(blob(s0, "red"), 1030, 540);
  near(blob(s1, "red"), 50, 540);
  near(blob(s0, "green"), 300, 300);
  expect(blob(s1, "green")).toHaveLength(0);
  near(blob(s1, "blue"), 540, 800);
  // The cropped image fills exactly its 160×160 box.
  expect(blob(s1, "blue")[0].pixels).toBeGreaterThan(160 * 160 - 2 * 160);
  expect(blob(s1, "blue")[0].pixels).toBeLessThanOrEqual(162 * 162);
  near(blob(s1, "magenta"), 920, 200);
});
