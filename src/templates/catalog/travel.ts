import type { PhotoItem, TemplateSpec } from "../types";

const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const INK = { r: 42, g: 38, b: 34, a: 255 };
const KRAFT = { r: 208, g: 178, b: 138, a: 255 };
const PAPER = { r: 247, g: 242, b: 230, a: 255 };
const BRICK = { r: 168, g: 58, b: 40, a: 255 };
const NAVY = { r: 24, g: 44, b: 82, a: 255 };
const SKY = { r: 176, g: 208, b: 230, a: 255 };
const RULE = { r: 176, g: 196, b: 212, a: 255 };
const TEAL = { r: 16, g: 92, b: 96, a: 255 };
const SAND = { r: 244, g: 226, b: 196, a: 255 };
const ASPHALT = { r: 46, g: 46, b: 52, a: 255 };
const SUNNY = { r: 252, g: 198, b: 58, a: 255 };

const PRINT: PhotoItem["frame"] = { style: "thin", color: WHITE, size: 0.04 };
const POLAROID: PhotoItem["frame"] = { style: "polaroid", color: WHITE, size: 0.05 };
const TORN: PhotoItem["frame"] = { style: "torn", color: PAPER, size: 0.05 };

export const TRAVEL_TEMPLATES: readonly TemplateSpec[] = [
  {
    id: "travel-48-hours",
    family: "travel",
    label: "48 hours",
    slides: 6,
    background: { type: "fill", fill: { type: "paper", base: KRAFT, seed: 21 } },
    items: [
      { type: "text", text: "48 hours in\nLisbon", x: 0.07, y: 0.06, w: 0.86, size: 0.14, font: "Playfair Display", weight: 700, color: INK, align: "left", lineHeight: 1.05 },
      { type: "photo", slot: 0, x: 0.08, y: 0.43, w: 0.84, h: 0.49, frame: PRINT },
      { type: "sticker", sticker: "tape-plain", cx: 0.5, cy: 0.43, size: 0.26, rot: -3 },

      { type: "shape", shape: "rect", x: 1.08, y: 0.08, w: 0.3, h: 0.1, fill: BRICK },
      { type: "text", text: "DAY 1", x: 1.09, y: 0.104, w: 0.28, size: 0.05, font: "Space Mono", weight: 700, color: PAPER },
      { type: "text", text: "Hills first,\ncoffee second", x: 1.07, y: 0.22, w: 0.86, size: 0.075, font: "Playfair Display", color: INK, align: "left", lineHeight: 1.2 },
      { type: "photo", slot: 1, x: 1.08, y: 0.47, w: 0.42, h: 0.45, frame: PRINT },
      { type: "photo", slot: 2, x: 1.58, y: 0.47, w: 0.84, h: 0.45, frame: PRINT },

      { type: "text", text: "09:00  viewpoint\n11:30  old town\n13:00  long lunch", x: 2.07, y: 0.1, w: 0.86, size: 0.05, font: "Space Mono", color: INK, align: "left", lineHeight: 1.6 },
      { type: "photo", slot: 3, x: 2.5, y: 0.47, w: 0.42, h: 0.45, frame: PRINT },

      { type: "shape", shape: "rect", x: 3.08, y: 0.08, w: 0.3, h: 0.1, fill: BRICK },
      { type: "text", text: "DAY 2", x: 3.09, y: 0.104, w: 0.28, size: 0.05, font: "Space Mono", weight: 700, color: PAPER },
      { type: "photo", slot: 4, x: 3.08, y: 0.24, w: 0.84, h: 0.46, frame: TORN },
      { type: "text", text: "The tram, the tiles,\nsome wrong turns", x: 3.07, y: 0.74, w: 0.86, size: 0.075, font: "Playfair Display", color: INK, align: "left", lineHeight: 1.2 },

      { type: "photo", slot: 5, x: 4.1, y: 0.08, w: 0.5, h: 0.44, rot: -3, frame: POLAROID },
      { type: "photo", slot: 6, x: 4.42, y: 0.46, w: 0.5, h: 0.44, rot: 3, frame: POLAROID },
      { type: "text", text: "sunset\nspot", x: 4.64, y: 0.18, w: 0.3, size: 0.055, font: "Pacifico", color: BRICK, lineHeight: 1.35 },
      { type: "sticker", sticker: "arrow-curved", cx: 4.25, cy: 0.68, size: 0.18, tint: BRICK, rot: -8 },

      { type: "shape", shape: "rect", x: 5.08, y: 0.08, w: 0.84, h: 0.84, fill: PAPER },
      { type: "text", text: "Next time", x: 5.14, y: 0.13, w: 0.72, size: 0.11, font: "Playfair Display", weight: 700, color: BRICK, align: "left" },
      { type: "text", text: "stay a third night\npack better shoes\nleave room for cake", x: 5.24, y: 0.36, w: 0.64, size: 0.045, font: "Space Mono", color: INK, align: "left", lineHeight: 2 },
      { type: "sticker", sticker: "heart-outline", cx: 5.5, cy: 0.79, size: 0.12, tint: BRICK },
    ],
  },
  {
    id: "travel-boarding-pass",
    family: "travel",
    label: "Boarding pass",
    slides: 5,
    background: { type: "solid", color: NAVY },
    items: [
      { type: "shape", shape: "rect", x: 0.07, y: 0.07, w: 0.86, h: 0.86, fill: PAPER },
      { type: "photo", slot: 0, x: 0.07, y: 0.07, w: 0.86, h: 0.42 },
      { type: "text", text: "HOME", x: 0.12, y: 0.525, w: 0.32, size: 0.15, font: "Bebas Neue", color: NAVY, align: "left", lineHeight: 1 },
      { type: "sticker", sticker: "arrow-straight", cx: 0.5, cy: 0.59, size: 0.14, tint: BRICK },
      { type: "text", text: "AWAY", x: 0.56, y: 0.525, w: 0.32, size: 0.15, font: "Bebas Neue", color: NAVY, align: "right", lineHeight: 1 },
      { type: "shape", shape: "ellipse", x: 0.03, y: 0.68, w: 0.08, h: 0.07, fill: NAVY },
      { type: "shape", shape: "ellipse", x: 0.89, y: 0.68, w: 0.08, h: 0.07, fill: NAVY },
      { type: "shape", shape: "rect", x: 0.14, y: 0.713, w: 0.72, h: 0.004, fill: RULE },
      { type: "text", text: "DATE\n12 MAY", x: 0.12, y: 0.77, w: 0.3, size: 0.042, font: "Space Mono", color: INK, align: "left", lineHeight: 1.4 },
      { type: "text", text: "GATE\n07", x: 0.42, y: 0.77, w: 0.18, size: 0.042, font: "Space Mono", color: INK, align: "left", lineHeight: 1.4 },
      { type: "text", text: "SEAT\n21F", x: 0.64, y: 0.77, w: 0.24, size: 0.042, font: "Space Mono", color: INK, align: "right", lineHeight: 1.4 },

      { type: "photo", slot: 1, x: 1.07, y: 0.07, w: 0.86, h: 0.62, mask: "rounded" },
      { type: "text", text: "Cloud nine", x: 1.06, y: 0.73, w: 0.88, size: 0.13, font: "Playfair Display", color: PAPER, align: "left", lineHeight: 1.1 },
      { type: "text", text: "06:40, wide awake", x: 1.06, y: 0.89, w: 0.86, size: 0.04, font: "Space Mono", color: SKY, align: "left" },

      { type: "photo", slot: 2, x: 2.07, y: 0.07, w: 1.86, h: 0.5, mask: "rounded" },
      { type: "photo", slot: 3, x: 2.07, y: 0.61, w: 0.4, h: 0.32, mask: "rounded" },
      { type: "photo", slot: 4, x: 2.53, y: 0.61, w: 0.4, h: 0.32, mask: "rounded" },
      { type: "text", text: "First look", x: 3.06, y: 0.64, w: 0.88, size: 0.13, font: "Playfair Display", color: PAPER, align: "left", lineHeight: 1.1 },
      { type: "text", text: "bags down, straight out", x: 3.06, y: 0.82, w: 0.86, size: 0.04, font: "Space Mono", color: SKY, align: "left" },

      { type: "shape", shape: "rect", x: 4.07, y: 0.07, w: 0.86, h: 0.86, fill: PAPER },
      { type: "photo", slot: 5, x: 4.12, y: 0.11, w: 0.76, h: 0.4 },
      { type: "shape", shape: "ellipse", x: 4.03, y: 0.53, w: 0.08, h: 0.07, fill: NAVY },
      { type: "shape", shape: "ellipse", x: 4.89, y: 0.53, w: 0.08, h: 0.07, fill: NAVY },
      { type: "shape", shape: "rect", x: 4.14, y: 0.563, w: 0.72, h: 0.004, fill: RULE },
      { type: "text", text: "RETURN\nTO BE DECIDED", x: 4.11, y: 0.63, w: 0.78, size: 0.13, font: "Bebas Neue", color: NAVY, align: "left", lineHeight: 1 },
    ],
  },
  {
    id: "travel-field-notes",
    family: "travel",
    label: "Field notes",
    slides: 5,
    background: { type: "fill", fill: { type: "paper", base: PAPER, seed: 33 } },
    items: [
      ...[0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((y) => ({ type: "shape" as const, shape: "rect" as const, x: 0, y, w: 5, h: 0.002, fill: RULE })),

      { type: "text", text: "Notes from\nsea level", x: 0.07, y: 0.07, w: 0.86, size: 0.13, font: "Playfair Display", weight: 700, color: NAVY, align: "left", lineHeight: 1.1 },
      { type: "photo", slot: 0, x: 0.3, y: 0.44, w: 0.6, h: 0.47, rot: 3, frame: PRINT },
      { type: "sticker", sticker: "tape-striped", cx: 0.6, cy: 0.44, size: 0.24, tint: SKY, rot: -2 },
      { type: "text", text: "June,\nday 12", x: 0.05, y: 0.6, w: 0.24, size: 0.042, font: "Space Mono", color: BRICK, align: "left", lineHeight: 1.4 },

      { type: "photo", slot: 1, x: 1.08, y: 0.09, w: 0.72, h: 0.46, rot: -2, frame: PRINT },
      { type: "sticker", sticker: "underline", cx: 0.14, cy: 0.75, size: 0.17, tint: BRICK },
      { type: "shape", shape: "rect", x: 1.08, y: 0.66, w: 0.56, h: 0.24, fill: SUNNY, rot: -2 },
      { type: "text", text: "we slept here!\n(very windy)", x: 1.1, y: 0.715, w: 0.52, size: 0.046, font: "Space Mono", weight: 700, color: INK, lineHeight: 1.4, rot: -2 },
      { type: "photo", slot: 2, x: 1.74, y: 0.5, w: 0.66, h: 0.42, rot: 3, frame: PRINT },

      { type: "text", text: "Beach finds", x: 2.26, y: 0.08, w: 0.67, size: 0.095, font: "Playfair Display", weight: 700, color: NAVY, align: "right" },
      { type: "text", text: "3 shells\n1 lost glove\n0 phone signal", x: 2.46, y: 0.26, w: 0.47, size: 0.048, font: "Space Mono", color: INK, align: "right", lineHeight: 1.6 },
      { type: "photo", slot: 3, x: 2.52, y: 0.56, w: 0.38, h: 0.35, rot: -3, frame: PRINT },
      { type: "sticker", sticker: "sun", cx: 2.17, cy: 0.18, size: 0.18 },

      { type: "photo", slot: 4, x: 3.08, y: 0.08, w: 1.3, h: 0.5, rot: 1, frame: { style: "torn", color: WHITE, size: 0.05 } },
      { type: "sticker", sticker: "tape-plain", cx: 3.2, cy: 0.09, size: 0.22, rot: -30 },
      { type: "sticker", sticker: "arrow-curved", cx: 3.2, cy: 0.7, size: 0.16, tint: BRICK, rot: -20 },
      { type: "text", text: "tide out at 4.\nout to the rocks\nand back.", x: 3.34, y: 0.66, w: 0.59, size: 0.045, font: "Space Mono", color: INK, align: "left", lineHeight: 1.5 },

      { type: "photo", slot: 5, x: 4.44, y: 0.36, w: 0.46, h: 0.42, rot: 3, frame: PRINT },
      { type: "text", text: "Go in June.", x: 4.07, y: 0.82, w: 0.86, size: 0.095, font: "Playfair Display", weight: 700, color: NAVY, align: "left" },
    ],
  },
  {
    id: "travel-postcards",
    family: "travel",
    label: "Postcards",
    slides: 4,
    background: { type: "fill", fill: { type: "paper", base: TEAL, seed: 8 } },
    items: [
      { type: "photo", slot: 0, x: 0.07, y: 0.07, w: 0.86, h: 0.86, frame: { style: "thin", color: SAND, size: 0.045 }, filter: "warm", amount: 0.5 },
      { type: "shape", shape: "rect", x: 0.16, y: 0.55, w: 0.68, h: 0.3, fill: SAND },
      { type: "text", text: "Greetings\nfrom far away", x: 0.18, y: 0.555, w: 0.64, size: 0.08, font: "Pacifico", color: BRICK, lineHeight: 1.3 },

      { type: "shape", shape: "rect", x: 1.07, y: 0.17, w: 0.86, h: 0.66, fill: SAND, rot: -2 },
      { type: "shape", shape: "rect", x: 1.55, y: 0.25, w: 0.004, h: 0.5, fill: KRAFT, rot: -2 },
      { type: "photo", slot: 1, x: 1.69, y: 0.2, w: 0.18, h: 0.2, rot: -2, frame: { style: "torn", color: WHITE, size: 0.1 } },
      { type: "text", text: "Dear you,\nthe sea is loud\nand the bread\nis perfect.", x: 1.11, y: 0.3, w: 0.42, size: 0.046, font: "Pacifico", color: NAVY, align: "left", lineHeight: 1.7, rot: -2 },
      ...[0.52, 0.6, 0.68].map((y) => ({ type: "shape" as const, shape: "rect" as const, x: 1.6, y, w: 0.27, h: 0.003, fill: INK, rot: -2 })),

      { type: "photo", slot: 2, x: 2.09, y: 0.08, w: 0.7, h: 0.4, rot: -3, frame: { style: "thin", color: SAND, size: 0.05 } },
      { type: "photo", slot: 3, x: 2.24, y: 0.5, w: 1.06, h: 0.42, rot: 2, frame: { style: "thin", color: SAND, size: 0.05 } },

      { type: "photo", slot: 4, x: 3.12, y: 0.1, w: 0.76, h: 0.36, rot: 2, frame: { style: "thin", color: SAND, size: 0.05 } },
      { type: "text", text: "wish you\nwere here", x: 3.36, y: 0.54, w: 0.58, size: 0.105, font: "Pacifico", color: SAND, lineHeight: 1.45 },
    ],
  },
  {
    id: "travel-road-trip",
    family: "travel",
    label: "Road trip",
    slides: 7,
    background: { type: "solid", color: SAND },
    items: [
      { type: "shape", shape: "rect", x: 0, y: 0.84, w: 7, h: 0.16, fill: ASPHALT },
      ...Array.from({ length: 14 }, (_, i) => ({ type: "shape" as const, shape: "rect" as const, x: i / 2 + 0.12, y: 0.913, w: 0.26, h: 0.014, fill: SUNNY })),

      { type: "text", text: "THE LONG\nWAY ROUND", x: 0.07, y: 0.05, w: 0.86, size: 0.22, font: "Bebas Neue", color: BRICK, align: "left", lineHeight: 0.95 },
      { type: "photo", slot: 0, x: 0.08, y: 0.5, w: 1.2, h: 0.28 },
      { type: "sticker", sticker: "sun", cx: 0.84, cy: 0.12, size: 0.18, tint: SUNNY },

      { type: "text", text: "KM 0", x: 1.07, y: 0.06, w: 0.5, size: 0.17, font: "Bebas Neue", color: ASPHALT, align: "left", lineHeight: 1 },
      { type: "text", text: "full tank, no map", x: 1.07, y: 0.26, w: 0.6, size: 0.042, font: "Space Mono", color: ASPHALT, align: "left" },
      { type: "photo", slot: 1, x: 1.36, y: 0.36, w: 0.56, h: 0.42 },

      { type: "photo", slot: 2, x: 2.08, y: 0.08, w: 0.84, h: 0.46 },
      { type: "text", text: "KM 212", x: 2.07, y: 0.59, w: 0.5, size: 0.17, font: "Bebas Neue", color: ASPHALT, align: "left", lineHeight: 1 },
      { type: "text", text: "snack stop\nno. 4", x: 2.55, y: 0.63, w: 0.37, size: 0.042, font: "Space Mono", color: ASPHALT, align: "right", lineHeight: 1.35 },

      { type: "photo", slot: 3, x: 3.08, y: 0.08, w: 1.4, h: 0.7 },
      { type: "shape", shape: "rect", x: 3.14, y: 0.12, w: 0.5, h: 0.2, fill: SUNNY },
      { type: "text", text: "KM 389", x: 3.16, y: 0.152, w: 0.46, size: 0.15, font: "Bebas Neue", color: ASPHALT, lineHeight: 1 },

      { type: "photo", slot: 4, x: 4.56, y: 0.08, w: 0.36, h: 0.33 },
      { type: "photo", slot: 5, x: 4.56, y: 0.45, w: 0.36, h: 0.33 },

      { type: "text", text: "KM 540", x: 5.07, y: 0.06, w: 0.5, size: 0.17, font: "Bebas Neue", color: ASPHALT, align: "left", lineHeight: 1 },
      { type: "text", text: "got lost,\nworth it", x: 5.55, y: 0.1, w: 0.37, size: 0.042, font: "Space Mono", color: ASPHALT, align: "right", lineHeight: 1.35 },
      { type: "photo", slot: 6, x: 5.08, y: 0.3, w: 0.84, h: 0.48 },

      { type: "photo", slot: 7, x: 6.08, y: 0.08, w: 0.84, h: 0.4 },
      { type: "text", text: "ARE WE\nTHERE YET", x: 6.07, y: 0.52, w: 0.86, size: 0.145, font: "Bebas Neue", color: BRICK, align: "left", lineHeight: 0.95 },
    ],
  },
];
