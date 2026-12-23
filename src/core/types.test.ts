// The chain this closes: types.ts ⊇ SAMPLE (checked by tsc) == sample-project.json
// (checked here) == carousel-core's `Project` (checked by `cargo test -p
// carousel-wasm`, which parses the same JSON file with model.rs).

import { describe, expect, it } from "vitest";

import sampleJson from "./sample-project.json";
import type { Layer, Project } from "./types";

const SAMPLE: Project = {
  schemaVersion: 3,
  id: "sample-project",
  name: "Sample",
  aspect: "portrait4x5",
  slideCount: 3,
  background: { r: 250, g: 248, b: 240, a: 255 },
  layers: [
    {
      id: "img-seam",
      kind: {
        type: "image",
        asset: "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262",
        srcWidth: 4000,
        srcHeight: 3000,
        crop: { x: 0.125, y: 0, w: 0.75, h: 1 },
        adjust: { filter: "film", amount: 0.75, blur: 0.03125 },
      },
      transform: { cx: 1080, cy: 675, width: 1200, height: 1200, rotationDeg: 12.5, flipX: true, flipY: false },
      opacity: 1,
      blend: "normal",
      mask: { type: "roundedRect", radius: 48 },
      locked: false,
      hidden: false,
      frame: { style: "polaroid", color: { r: 255, g: 255, b: 255, a: 255 }, size: 0.125 },
    },
    {
      id: "img-plain",
      kind: {
        type: "image",
        asset: "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0",
        srcWidth: 3024,
        srcHeight: 4032,
        crop: { x: 0, y: 0, w: 1, h: 1 },
        adjust: null,
      },
      transform: { cx: 2700, cy: 600, width: 900, height: 1200, rotationDeg: 0, flipX: false, flipY: true },
      opacity: 0.75,
      blend: "multiply",
      mask: null,
      locked: false,
      hidden: false,
      frame: null,
    },
    {
      id: "txt-1",
      kind: {
        type: "text",
        text: "Seamless\nacross slides",
        font: "Inter",
        fontSize: 96,
        lineHeight: 1.25,
        color: { r: 20, g: 20, b: 20, a: 255 },
        align: "center",
        weight: 700,
        outline: { width: 6, color: { r: 255, g: 255, b: 255, a: 255 } },
        shadow: { dx: 4, dy: 6, color: { r: 0, g: 0, b: 0, a: 128 } },
      },
      transform: { cx: 1620, cy: 1150, width: 1400, height: 260, rotationDeg: -4, flipX: false, flipY: false },
      opacity: 1,
      blend: "screen",
      mask: { type: "rect" },
      locked: false,
      hidden: false,
      frame: null,
    },
    {
      id: "shape-ellipse",
      kind: { type: "shape", shape: "ellipse", fill: { r: 255, g: 0, b: 0, a: 255 } },
      transform: { cx: 300, cy: 300, width: 200, height: 120, rotationDeg: 30, flipX: false, flipY: false },
      opacity: 0.5,
      blend: "overlay",
      mask: { type: "ellipse" },
      locked: true,
      hidden: false,
      frame: null,
    },
    {
      id: "shape-rect",
      kind: { type: "shape", shape: "rect", fill: { r: 0, g: 0, b: 255, a: 128 } },
      transform: { cx: 3000, cy: 1200, width: 160, height: 160, rotationDeg: 0, flipX: false, flipY: false },
      opacity: 1,
      blend: "normal",
      mask: {
        type: "path",
        commands: [
          { op: "moveTo", x: 0, y: 0 },
          { op: "lineTo", x: 160, y: 0 },
          { op: "cubicTo", x1: 160, y1: 80, x2: 80, y2: 160, x: 0, y: 160 },
          { op: "close" },
        ],
      },
      locked: false,
      hidden: false,
      frame: null,
    },
    {
      id: "sticker-heart",
      kind: { type: "sticker", sticker: "heart", tint: { r: 230, g: 40, b: 90, a: 255 } },
      transform: { cx: 2400, cy: 300, width: 240, height: 200, rotationDeg: 10, flipX: false, flipY: false },
      opacity: 1,
      blend: "normal",
      mask: { type: "blob", variant: 1 },
      locked: false,
      hidden: false,
      frame: { style: "thin", color: { r: 20, g: 20, b: 20, a: 255 }, size: 0.0625 },
    },
    {
      id: "fill-gradient",
      kind: {
        type: "fill",
        fill: {
          type: "linear",
          from: { r: 255, g: 200, b: 120, a: 255 },
          to: { r: 120, g: 60, b: 200, a: 255 },
          angleDeg: 90,
        },
      },
      transform: { cx: 540, cy: 1100, width: 600, height: 400, rotationDeg: 0, flipX: false, flipY: false },
      opacity: 1,
      blend: "normal",
      mask: { type: "arch" },
      locked: true,
      hidden: false,
      frame: null,
    },
  ],
};

describe("types.ts mirrors model.rs", () => {
  it("the typed sample is exactly the JSON the Rust test parses", () => {
    expect(JSON.parse(JSON.stringify(SAMPLE))).toEqual(sampleJson);
  });

  it("round-trips through JSON without losing or renaming keys", () => {
    const back = JSON.parse(JSON.stringify(sampleJson)) as Project;
    expect(back).toEqual(SAMPLE);
    const kinds = back.layers.map((l: Layer) => l.kind.type);
    expect(kinds).toEqual(["image", "image", "text", "shape", "shape", "sticker", "fill"]);
    expect(back.layers.map((l) => l.mask?.type ?? null)).toEqual([
      "roundedRect",
      null,
      "rect",
      "ellipse",
      "path",
      "blob",
      "arch",
    ]);
    expect(back.layers.map((l) => l.frame?.style ?? null)).toEqual([
      "polaroid",
      null,
      null,
      null,
      null,
      "thin",
      null,
    ]);
  });
});
