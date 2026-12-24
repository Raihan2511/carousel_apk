import type { PhotoItem, TemplateSpec } from "../types";

const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const INK = { r: 38, g: 34, b: 32, a: 255 };
const CREAM = { r: 246, g: 239, b: 226, a: 255 };
const RUST = { r: 188, g: 84, b: 52, a: 255 };
const PINK = { r: 238, g: 172, b: 178, a: 255 };
const BUTTER = { r: 250, g: 208, b: 98, a: 255 };
const COBALT = { r: 42, g: 76, b: 178, a: 255 };
const MINT = { r: 172, g: 214, b: 190, a: 255 };
const FOREST = { r: 32, g: 78, b: 62, a: 255 };
const TOMATO = { r: 224, g: 82, b: 58, a: 255 };
const PLUM = { r: 92, g: 60, b: 88, a: 255 };
const LILAC = { r: 206, g: 190, b: 230, a: 255 };
const LIME = { r: 214, g: 246, b: 92, a: 255 };

const POLAROID: PhotoItem["frame"] = { style: "polaroid", color: WHITE, size: 0.05 };
const TORN: PhotoItem["frame"] = { style: "torn", color: WHITE, size: 0.05 };
const FLASH: PhotoItem["frame"] = { style: "thin", color: WHITE, size: 0.03 };

export const DUMP_TEMPLATES: readonly TemplateSpec[] = [
  {
    id: "dump-scrapbook",
    family: "dump",
    label: "Scrapbook",
    slides: 5,
    background: { type: "fill", fill: { type: "paper", base: CREAM, seed: 11 } },
    items: [
      { type: "text", text: "little\nmoments", x: 0.07, y: 0.06, w: 0.66, size: 0.14, font: "Pacifico", color: RUST, align: "left", lineHeight: 1.25 },
      { type: "photo", slot: 1, x: 0.76, y: 0.1, w: 0.58, h: 0.42, rot: 4, frame: POLAROID },
      { type: "photo", slot: 0, x: 0.1, y: 0.49, w: 0.64, h: 0.43, rot: -3, frame: POLAROID },
      { type: "sticker", sticker: "tape-striped", cx: 0.42, cy: 0.49, size: 0.24, rot: -6 },
      { type: "sticker", sticker: "tape-plain", cx: 1.08, cy: 0.1, size: 0.22, rot: 8 },
      { type: "sticker", sticker: "heart-filled", cx: 0.86, cy: 0.72, size: 0.1, tint: RUST, rot: 10 },

      { type: "photo", slot: 2, x: 1.12, y: 0.57, w: 0.44, h: 0.34, rot: -4, frame: TORN },
      { type: "photo", slot: 3, x: 1.52, y: 0.16, w: 0.74, h: 0.5, rot: 3, frame: POLAROID },
      { type: "sticker", sticker: "tape-plain", cx: 1.9, cy: 0.16, size: 0.24, rot: -3 },
      { type: "text", text: "keep this one", x: 1.56, y: 0.76, w: 0.4, size: 0.055, font: "Pacifico", color: INK },

      { type: "text", text: "no plans,\njust good company", x: 2.32, y: 0.1, w: 0.6, size: 0.056, font: "Pacifico", color: INK, lineHeight: 1.4 },
      { type: "photo", slot: 4, x: 2.38, y: 0.32, w: 0.52, h: 0.58, rot: 2, frame: TORN },
      { type: "sticker", sticker: "flower", cx: 2.2, cy: 0.8, size: 0.18, rot: -12 },

      { type: "photo", slot: 5, x: 3.08, y: 0.08, w: 0.56, h: 0.42, rot: -3, frame: POLAROID },
      { type: "photo", slot: 6, x: 3.5, y: 0.46, w: 0.8, h: 0.46, rot: 3, frame: POLAROID },
      { type: "sticker", sticker: "tape-striped", cx: 3.9, cy: 0.46, size: 0.24, rot: 5 },
      { type: "sticker", sticker: "smiley", cx: 3.25, cy: 0.72, size: 0.16, tint: RUST, rot: -8 },
      { type: "sticker", sticker: "star", cx: 3.8, cy: 0.24, size: 0.12, rot: 12 },

      { type: "photo", slot: 7, x: 4.42, y: 0.09, w: 0.48, h: 0.4, rot: 3, frame: TORN },
      { type: "sticker", sticker: "tape-plain", cx: 4.66, cy: 0.09, size: 0.2, rot: -4 },
      { type: "text", text: "more\nsoon", x: 4.42, y: 0.58, w: 0.5, size: 0.11, font: "Pacifico", color: RUST, lineHeight: 1.25 },
    ],
  },
  {
    id: "dump-week",
    family: "dump",
    label: "Seven days",
    slides: 8,
    background: { type: "solid", color: CREAM },
    items: [
      { type: "text", text: "THE WEEK", x: 0.07, y: 0.05, w: 0.86, size: 0.27, font: "Bebas Neue", color: TOMATO, align: "left", lineHeight: 1 },
      { type: "photo", slot: 0, x: 0.08, y: 0.34, w: 0.84, h: 0.52 },
      { type: "text", text: "in no particular order", x: 0.07, y: 0.89, w: 0.86, size: 0.042, font: "Space Mono", color: INK, align: "left" },

      { type: "shape", shape: "rect", x: 1, y: 0, w: 1, h: 1, fill: COBALT },
      { type: "photo", slot: 1, x: 1, y: 0, w: 1, h: 0.66 },
      { type: "text", text: "MON", x: 1.07, y: 0.7, w: 0.42, size: 0.24, font: "Bebas Neue", color: CREAM, align: "left", lineHeight: 1 },
      { type: "text", text: "slow start,\nstrong coffee", x: 1.5, y: 0.77, w: 0.42, size: 0.042, font: "Space Mono", color: CREAM, align: "right", lineHeight: 1.35 },

      { type: "shape", shape: "rect", x: 2, y: 0, w: 1, h: 1, fill: PINK },
      { type: "text", text: "TUE", x: 2.07, y: 0.05, w: 0.42, size: 0.24, font: "Bebas Neue", color: TOMATO, align: "left", lineHeight: 1 },
      { type: "photo", slot: 2, x: 2.08, y: 0.33, w: 0.4, h: 0.59 },
      { type: "photo", slot: 3, x: 2.52, y: 0.08, w: 0.4, h: 0.59 },
      { type: "text", text: "errands,\nmostly", x: 2.52, y: 0.72, w: 0.4, size: 0.042, font: "Space Mono", color: INK, align: "left", lineHeight: 1.35 },

      { type: "shape", shape: "rect", x: 3, y: 0, w: 1, h: 1, fill: FOREST },
      { type: "shape", shape: "rect", x: 4, y: 0, w: 1, h: 1, fill: BUTTER },
      { type: "text", text: "WED", x: 3.07, y: 0.05, w: 0.42, size: 0.24, font: "Bebas Neue", color: MINT, align: "left", lineHeight: 1 },
      { type: "photo", slot: 4, x: 3.08, y: 0.32, w: 1.84, h: 0.4 },
      { type: "text", text: "halfway there", x: 3.07, y: 0.77, w: 0.6, size: 0.042, font: "Space Mono", color: MINT, align: "left" },
      { type: "text", text: "THU", x: 4.51, y: 0.74, w: 0.42, size: 0.24, font: "Bebas Neue", color: FOREST, align: "right", lineHeight: 1 },
      { type: "text", text: "still going", x: 4.33, y: 0.22, w: 0.6, size: 0.042, font: "Space Mono", color: FOREST, align: "right" },

      { type: "photo", slot: 5, x: 5, y: 0, w: 1, h: 1 },
      { type: "shape", shape: "rect", x: 5.08, y: 0.62, w: 0.52, h: 0.3, fill: TOMATO },
      { type: "text", text: "FRI", x: 5.13, y: 0.635, w: 0.42, size: 0.2, font: "Bebas Neue", color: CREAM, align: "left", lineHeight: 1 },
      { type: "text", text: "finally", x: 5.13, y: 0.835, w: 0.42, size: 0.042, font: "Space Mono", color: CREAM, align: "left" },

      { type: "shape", shape: "rect", x: 6, y: 0, w: 1, h: 1, fill: LILAC },
      { type: "photo", slot: 6, x: 6.08, y: 0.08, w: 0.84, h: 0.4 },
      { type: "photo", slot: 7, x: 6.08, y: 0.51, w: 0.4, h: 0.41 },
      { type: "photo", slot: 8, x: 6.52, y: 0.51, w: 0.4, h: 0.17 },
      { type: "text", text: "SAT", x: 6.51, y: 0.7, w: 0.42, size: 0.24, font: "Bebas Neue", color: COBALT, align: "left", lineHeight: 1 },

      { type: "shape", shape: "rect", x: 7, y: 0, w: 1, h: 1, fill: MINT },
      { type: "photo", slot: 9, x: 7.2, y: 0.08, w: 0.6, h: 0.58, mask: "arch" },
      { type: "text", text: "SUN", x: 7.07, y: 0.7, w: 0.42, size: 0.24, font: "Bebas Neue", color: FOREST, align: "left", lineHeight: 1 },
      { type: "text", text: "nothing.\nperfect.", x: 7.5, y: 0.77, w: 0.42, size: 0.042, font: "Space Mono", color: FOREST, align: "right", lineHeight: 1.35 },
    ],
  },
  {
    id: "dump-after-dark",
    family: "dump",
    label: "After dark",
    slides: 5,
    background: { type: "fill", fill: { type: "grain", base: { r: 20, g: 18, b: 24, a: 255 }, amount: 0.35, seed: 5 } },
    items: [
      { type: "photo", slot: 0, x: 0.22, y: 0.07, w: 0.7, h: 0.55, rot: 2, frame: FLASH, filter: "vivid", amount: 0.7 },
      { type: "shape", shape: "rect", x: 0.08, y: 0.5, w: 0.44, h: 0.42, fill: LIME },
      { type: "text", text: "OUT\nLATE", x: 0.13, y: 0.535, w: 0.46, size: 0.2, font: "Bebas Neue", color: INK, align: "left", lineHeight: 0.92 },
      { type: "sticker", sticker: "sparkle", cx: 0.8, cy: 0.79, size: 0.18, tint: LIME },

      { type: "photo", slot: 1, x: 1.08, y: 0.08, w: 0.42, h: 0.4, rot: -3, frame: FLASH, filter: "noir" },
      { type: "photo", slot: 2, x: 1.4, y: 0.4, w: 0.92, h: 0.5, rot: 2, frame: FLASH, filter: "vivid", amount: 0.7 },
      { type: "sticker", sticker: "sparkle", cx: 1.74, cy: 0.22, size: 0.22, tint: LIME },
      { type: "text", text: "11:48 PM", x: 1.07, y: 0.84, w: 0.3, size: 0.042, font: "Space Mono", weight: 700, color: LIME, align: "left" },

      { type: "photo", slot: 3, x: 2.46, y: 0.08, w: 0.46, h: 0.44, rot: 3, frame: FLASH, filter: "noir" },
      { type: "text", text: "one more\nsong", x: 2.4, y: 0.64, w: 0.54, size: 0.15, font: "Bebas Neue", color: WHITE, lineHeight: 1 },
      { type: "sticker", sticker: "star", cx: 2.2, cy: 0.2, size: 0.13, tint: LIME, rot: -12 },

      { type: "photo", slot: 4, x: 3.08, y: 0.08, w: 0.84, h: 0.5, rot: -1.5, frame: FLASH, filter: "vivid", amount: 0.7 },
      { type: "photo", slot: 5, x: 3.12, y: 0.52, w: 0.38, h: 0.4, rot: 3, frame: FLASH, filter: "noir" },
      { type: "photo", slot: 6, x: 3.62, y: 0.5, w: 0.76, h: 0.42, rot: -2, frame: FLASH },

      { type: "photo", slot: 7, x: 4.44, y: 0.08, w: 0.48, h: 0.36, rot: 2, frame: FLASH, filter: "noir" },
      { type: "text", text: "2:16 AM", x: 4.08, y: 0.12, w: 0.32, size: 0.042, font: "Space Mono", weight: 700, color: LIME, align: "left" },
      { type: "text", text: "HOME\nBY SUNRISE", x: 4.46, y: 0.66, w: 0.47, size: 0.115, font: "Bebas Neue", color: LIME, align: "right", lineHeight: 1 },
    ],
  },
  {
    id: "dump-mosaic",
    family: "dump",
    label: "Mosaic",
    slides: 6,
    background: { type: "solid", color: CREAM },
    items: [
      { type: "photo", slot: 0, x: 0, y: 0, w: 1, h: 0.56 },
      { type: "shape", shape: "rect", x: 0, y: 0.575, w: 0.68, h: 0.425, fill: RUST },
      { type: "text", text: "the good\nbits", x: 0.04, y: 0.62, w: 0.6, size: 0.13, font: "Playfair Display", weight: 700, color: CREAM, lineHeight: 1.05 },
      { type: "photo", slot: 1, x: 0.7, y: 0.575, w: 0.72, h: 0.425 },

      { type: "photo", slot: 2, x: 1.02, y: 0, w: 0.4, h: 0.56 },
      { type: "photo", slot: 3, x: 1.44, y: 0, w: 1.06, h: 0.7 },
      { type: "shape", shape: "rect", x: 1.44, y: 0.715, w: 0.54, h: 0.285, fill: PINK },
      { type: "sticker", sticker: "smiley", cx: 1.71, cy: 0.858, size: 0.18, tint: RUST },

      { type: "photo", slot: 4, x: 2, y: 0.715, w: 0.5, h: 0.285 },
      { type: "photo", slot: 5, x: 2.52, y: 0, w: 0.46, h: 0.42 },
      { type: "photo", slot: 6, x: 2.52, y: 0.435, w: 0.86, h: 0.565 },

      { type: "photo", slot: 7, x: 3, y: 0, w: 1, h: 0.42 },
      { type: "shape", shape: "rect", x: 3.4, y: 0.435, w: 0.6, h: 0.265, fill: PLUM },
      { type: "text", text: "and then\nsome", x: 3.45, y: 0.46, w: 0.5, size: 0.085, font: "Playfair Display", color: CREAM, align: "left", lineHeight: 1.1 },
      { type: "photo", slot: 8, x: 3.4, y: 0.715, w: 0.6, h: 0.285 },

      { type: "photo", slot: 9, x: 4.02, y: 0, w: 0.44, h: 0.5 },
      { type: "photo", slot: 10, x: 4.02, y: 0.515, w: 0.44, h: 0.485 },
      { type: "photo", slot: 11, x: 4.48, y: 0, w: 1.02, h: 0.64 },
      { type: "photo", slot: 12, x: 4.48, y: 0.655, w: 0.5, h: 0.345 },

      { type: "shape", shape: "rect", x: 5.52, y: 0, w: 0.48, h: 0.64, fill: BUTTER },
      { type: "text", text: "that's\nall", x: 5.55, y: 0.17, w: 0.42, size: 0.11, font: "Playfair Display", weight: 700, color: RUST, lineHeight: 1.05 },
      { type: "photo", slot: 13, x: 5, y: 0.655, w: 1, h: 0.345 },
    ],
  },
  {
    id: "dump-slow-sunday",
    family: "dump",
    label: "Slow Sunday",
    slides: 4,
    background: {
      type: "fill",
      fill: { type: "linear", from: { r: 252, g: 226, b: 214, a: 255 }, to: { r: 214, g: 214, b: 240, a: 255 }, angleDeg: 0 },
    },
    items: [
      { type: "photo", slot: 0, x: 0.2, y: 0.08, w: 0.6, h: 0.56, mask: "arch" },
      { type: "text", text: "slow Sunday", x: 0.06, y: 0.69, w: 0.88, size: 0.14, font: "Playfair Display", color: PLUM, lineHeight: 1.1 },
      { type: "text", text: "late breakfast, open windows", x: 0.08, y: 0.88, w: 0.84, size: 0.04, font: "Inter", color: PLUM },

      { type: "photo", slot: 1, x: 1.08, y: 0.1, w: 0.52, h: 0.44, mask: { type: "blob", variant: 0 } },
      { type: "photo", slot: 2, x: 1.5, y: 0.46, w: 0.98, h: 0.44, mask: { type: "blob", variant: 1 } },
      { type: "sticker", sticker: "sun", cx: 1.8, cy: 0.23, size: 0.22, tint: BUTTER },
      { type: "text", text: "page 42,\nsecond cup", x: 1.08, y: 0.68, w: 0.38, size: 0.055, font: "Playfair Display", color: PLUM, align: "left", lineHeight: 1.3 },

      { type: "photo", slot: 3, x: 2.14, y: 0.08, w: 0.34, h: 0.32, mask: "ellipse" },
      { type: "photo", slot: 4, x: 2.56, y: 0.08, w: 0.36, h: 0.62, mask: "arch" },
      { type: "sticker", sticker: "flower", cx: 2.74, cy: 0.83, size: 0.18 },

      { type: "photo", slot: 5, x: 3.08, y: 0.08, w: 0.84, h: 0.5, mask: "rounded" },
      { type: "text", text: "do less,\nslowly", x: 3.08, y: 0.63, w: 0.84, size: 0.1, font: "Playfair Display", color: PLUM, align: "left", lineHeight: 1.15 },
      { type: "sticker", sticker: "squiggle", cx: 3.22, cy: 0.92, size: 0.26, tint: PINK },
    ],
  },
];
