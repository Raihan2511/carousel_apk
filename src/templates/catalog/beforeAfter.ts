import type { TemplateSpec } from "../types";

const INK = { r: 30, g: 29, b: 32, a: 255 };
const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const CREAM = { r: 246, g: 240, b: 228, a: 255 };
const RUST = { r: 188, g: 74, b: 44, a: 255 };
const FOREST = { r: 24, g: 56, b: 47, a: 255 };
const LIME = { r: 212, g: 236, b: 120, a: 255 };
const MUSTARD = { r: 246, g: 196, b: 83, a: 255 };
const BLUSH = { r: 246, g: 216, b: 208, a: 255 };
const BERRY = { r: 158, g: 42, b: 78, a: 255 };
const SAGE = { r: 214, g: 222, b: 204, a: 255 };
const MOSS = { r: 52, g: 72, b: 54, a: 255 };

// Some lines are centred in a snug box, not aligned to its edge, where the glyph would be cut off.
export const BEFORE_AFTER_TEMPLATES: readonly TemplateSpec[] = [
  // The middle slide holds the end of one photo and the start of the other.
  {
    id: "before-after-reveal",
    family: "beforeAfter",
    label: "Swipe reveal",
    slides: 3,
    background: { type: "solid", color: CREAM },
    items: [
      { type: "photo", slot: 0, x: 0, y: 0, w: 1.49, h: 0.76 },
      { type: "photo", slot: 1, x: 1.51, y: 0, w: 1.49, h: 0.76 },
      { type: "text", text: "Before", x: 0.07, y: 0.8, w: 0.55, size: 0.1, font: "Playfair Display", weight: 700, color: INK, align: "left" },
      { type: "sticker", sticker: "arrow-straight", cx: 0.83, cy: 0.88, size: 0.18, tint: RUST },
      { type: "text", text: "Same place,\nnew story", x: 1.15, y: 0.81, w: 0.7, size: 0.048, font: "Space Mono", color: INK },
      { type: "sticker", sticker: "sparkle", cx: 2.14, cy: 0.88, size: 0.11, tint: RUST },
      { type: "text", text: "After", x: 2.68, y: 0.8, w: 0.26, size: 0.1, font: "Playfair Display", weight: 700, color: INK },
    ],
  },
  {
    id: "before-after-side",
    family: "beforeAfter",
    label: "Side by side",
    slides: 2,
    background: { type: "solid", color: FOREST },
    items: [
      { type: "text", text: "THE BIG CHANGE", x: 0.07, y: 0.05, w: 0.86, size: 0.15, font: "Bebas Neue", color: LIME },
      { type: "photo", slot: 0, x: 0.07, y: 0.26, w: 0.42, h: 0.57, filter: "matte" },
      { type: "photo", slot: 1, x: 0.51, y: 0.26, w: 0.42, h: 0.57 },
      { type: "text", text: "BEFORE", x: 0.07, y: 0.86, w: 0.42, size: 0.048, font: "Space Mono", weight: 700, color: CREAM },
      { type: "text", text: "AFTER", x: 0.51, y: 0.86, w: 0.42, size: 0.048, font: "Space Mono", weight: 700, color: LIME },
      { type: "photo", slot: 1, x: 1, y: 0, w: 1, h: 0.7 },
      { type: "text", text: "WORTH THE WAIT", x: 1.07, y: 0.73, w: 0.86, size: 0.13, font: "Bebas Neue", color: LIME, align: "left" },
      { type: "text", text: "One weekend, start to finish", x: 1.07, y: 0.89, w: 0.86, size: 0.038, font: "Space Mono", color: CREAM, align: "left" },
    ],
  },
  // Three pairs, one per slide; the label column swaps sides.
  {
    id: "before-after-stacked",
    family: "beforeAfter",
    label: "Stacked pairs",
    slides: 3,
    background: { type: "solid", color: MUSTARD },
    items: [
      { type: "shape", shape: "rect", x: 1, y: 0, w: 1, h: 1, fill: INK },
      { type: "photo", slot: 0, x: 0.19, y: 0.06, w: 0.75, h: 0.43 },
      { type: "photo", slot: 1, x: 0.19, y: 0.51, w: 0.75, h: 0.43 },
      { type: "text", text: "BEFORE", x: -0.11, y: 0.205, w: 0.42, size: 0.11, font: "Bebas Neue", color: INK, rot: -90 },
      { type: "text", text: "AFTER", x: -0.11, y: 0.655, w: 0.42, size: 0.11, font: "Bebas Neue", color: INK, rot: -90 },
      { type: "photo", slot: 2, x: 1.06, y: 0.06, w: 0.75, h: 0.43 },
      { type: "photo", slot: 3, x: 1.06, y: 0.51, w: 0.75, h: 0.43 },
      { type: "text", text: "BEFORE", x: 1.69, y: 0.205, w: 0.42, size: 0.11, font: "Bebas Neue", color: MUSTARD, rot: 90 },
      { type: "text", text: "AFTER", x: 1.69, y: 0.655, w: 0.42, size: 0.11, font: "Bebas Neue", color: MUSTARD, rot: 90 },
      { type: "photo", slot: 4, x: 2.19, y: 0.06, w: 0.75, h: 0.43 },
      { type: "photo", slot: 5, x: 2.19, y: 0.51, w: 0.75, h: 0.43 },
      { type: "text", text: "BEFORE", x: 1.89, y: 0.205, w: 0.42, size: 0.11, font: "Bebas Neue", color: INK, rot: -90 },
      { type: "text", text: "AFTER", x: 1.89, y: 0.655, w: 0.42, size: 0.11, font: "Bebas Neue", color: INK, rot: -90 },
    ],
  },
  {
    id: "before-after-snapshots",
    family: "beforeAfter",
    label: "Taped snapshots",
    slides: 2,
    background: { type: "fill", fill: { type: "paper", base: BLUSH, seed: 4 } },
    items: [
      { type: "text", text: "Day one", x: 0.07, y: 0.04, w: 0.6, size: 0.11, font: "Playfair Display", weight: 700, color: BERRY, align: "left" },
      { type: "photo", slot: 0, x: 0.13, y: 0.24, w: 0.74, h: 0.68, rot: -3, frame: { style: "polaroid", color: WHITE, size: 0.06 }, filter: "faded" },
      { type: "sticker", sticker: "tape-plain", cx: 0.48, cy: 0.24, size: 0.26, rot: -6 },
      { type: "text", text: "Before", x: 0.27, y: 0.838, w: 0.5, size: 0.05, font: "Space Mono", weight: 700, color: INK, rot: -3 },
      { type: "sticker", sticker: "arrow-curved", cx: 1, cy: 0.14, size: 0.26, tint: BERRY },
      { type: "text", text: "Day ninety", x: 1.375, y: 0.04, w: 0.57, size: 0.11, font: "Playfair Display", weight: 700, color: BERRY },
      { type: "photo", slot: 1, x: 1.13, y: 0.24, w: 0.74, h: 0.68, rot: 3, frame: { style: "polaroid", color: WHITE, size: 0.06 } },
      { type: "sticker", sticker: "tape-striped", cx: 1.52, cy: 0.24, size: 0.26, rot: 5 },
      { type: "text", text: "After", x: 1.23, y: 0.838, w: 0.5, size: 0.05, font: "Space Mono", weight: 700, color: INK, rot: 3 },
      { type: "sticker", sticker: "heart-filled", cx: 1.86, cy: 0.88, size: 0.13, tint: BERRY, rot: 12 },
    ],
  },
  {
    id: "before-after-story",
    family: "beforeAfter",
    label: "The whole story",
    slides: 4,
    background: { type: "solid", color: SAGE },
    items: [
      { type: "text", text: "Before\n& after", x: 0.08, y: 0.06, w: 0.84, size: 0.17, font: "Playfair Display", color: MOSS, align: "left", lineHeight: 1.1 },
      { type: "text", text: "A change in four slides", x: 0.08, y: 0.5, w: 0.84, size: 0.042, font: "Inter", color: MOSS, align: "left" },
      { type: "photo", slot: 1, x: 0, y: 0.62, w: 1, h: 0.38 },
      { type: "photo", slot: 0, x: 1.18, y: 0.08, w: 0.64, h: 0.62, mask: "arch" },
      { type: "text", text: "Before", x: 1.08, y: 0.72, w: 0.84, size: 0.1, font: "Playfair Display", color: MOSS },
      { type: "text", text: "Where it all started", x: 1.08, y: 0.87, w: 0.84, size: 0.042, font: "Inter", color: MOSS },
      { type: "shape", shape: "rect", x: 2, y: 0, w: 1, h: 1, fill: MOSS },
      { type: "text", text: "After", x: 2.08, y: 0.06, w: 0.84, size: 0.1, font: "Playfair Display", color: SAGE },
      { type: "text", text: "Where we are now", x: 2.08, y: 0.21, w: 0.84, size: 0.042, font: "Inter", color: SAGE },
      { type: "photo", slot: 1, x: 2.14, y: 0.32, w: 0.72, h: 0.68, mask: "arch" },
      { type: "text", text: "What changed", x: 3.07, y: 0.06, w: 0.66, size: 0.1, font: "Playfair Display", color: MOSS },
      { type: "sticker", sticker: "check", cx: 3.12, cy: 0.293, size: 0.065, tint: MOSS },
      { type: "text", text: "More light", x: 3.2, y: 0.26, w: 0.72, size: 0.05, font: "Inter", color: MOSS, align: "left" },
      { type: "sticker", sticker: "check", cx: 3.12, cy: 0.393, size: 0.065, tint: MOSS },
      { type: "text", text: "Fewer things", x: 3.2, y: 0.36, w: 0.72, size: 0.05, font: "Inter", color: MOSS, align: "left" },
      { type: "sticker", sticker: "check", cx: 3.12, cy: 0.493, size: 0.065, tint: MOSS },
      { type: "text", text: "Room to breathe", x: 3.2, y: 0.46, w: 0.72, size: 0.05, font: "Inter", color: MOSS, align: "left" },
      { type: "photo", slot: 0, x: 3.08, y: 0.6, w: 0.41, h: 0.32 },
      { type: "photo", slot: 1, x: 3.51, y: 0.6, w: 0.41, h: 0.32 },
    ],
  },
];
