import type { TemplateSpec } from "../types";

const INK = { r: 28, g: 28, b: 30, a: 255 };
const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const WALL = { r: 240, g: 235, b: 226, a: 255 };
const STONE = { r: 112, g: 104, b: 94, a: 255 };
const SAND = { r: 228, g: 220, b: 205, a: 255 };
const AMBER = { r: 176, g: 84, b: 30, a: 255 };
const BLACK = { r: 13, g: 13, b: 15, a: 255 };
const SILVER = { r: 226, g: 224, b: 220, a: 255 };
const ASH = { r: 156, g: 154, b: 150, a: 255 };
const KRAFT = { r: 226, g: 208, b: 178, a: 255 };
const SEPIA = { r: 84, g: 54, b: 34, a: 255 };
const OLD_PAPER = { r: 250, g: 243, b: 228, a: 255 };
const PEARL = { r: 250, g: 249, b: 246, a: 255 };

// Some lines are centred in a snug box, not aligned to its edge, where the glyph would be cut off.
export const MINIMAL_TEMPLATES: readonly TemplateSpec[] = [
  // White mats in dark frames, hung along one wall.
  {
    id: "minimal-gallery",
    family: "minimal",
    label: "Gallery wall",
    slides: 3,
    background: { type: "solid", color: WALL },
    items: [
      { type: "shape", shape: "rect", x: 0.15, y: 0.1, w: 0.7, h: 0.58, fill: INK },
      { type: "photo", slot: 0, x: 0.16, y: 0.108, w: 0.68, h: 0.564, frame: { style: "thin", color: WHITE, size: 0.09 } },
      { type: "text", text: "Quiet days", x: 0.08, y: 0.73, w: 0.84, size: 0.11, font: "Playfair Display", color: INK },
      { type: "text", text: "A small exhibition", x: 0.08, y: 0.88, w: 0.84, size: 0.036, font: "Inter", color: STONE },

      { type: "shape", shape: "rect", x: 1.12, y: 0.1, w: 1.2, h: 0.68, fill: INK },
      { type: "photo", slot: 1, x: 1.13, y: 0.108, w: 1.18, h: 0.664, frame: { style: "thin", color: WHITE, size: 0.09 } },
      { type: "text", text: "Room one", x: 1.12, y: 0.82, w: 0.7, size: 0.05, font: "Playfair Display", color: INK, align: "left" },

      { type: "shape", shape: "rect", x: 2.44, y: 0.1, w: 0.44, h: 0.32, fill: INK },
      { type: "photo", slot: 2, x: 2.45, y: 0.108, w: 0.42, h: 0.304, frame: { style: "thin", color: WHITE, size: 0.09 } },
      { type: "shape", shape: "rect", x: 2.44, y: 0.46, w: 0.44, h: 0.32, fill: INK },
      { type: "photo", slot: 3, x: 2.45, y: 0.468, w: 0.42, h: 0.304, frame: { style: "thin", color: WHITE, size: 0.09 } },
      { type: "text", text: "Room two", x: 2.38, y: 0.82, w: 0.5, size: 0.05, font: "Playfair Display", color: INK, align: "right" },
    ],
  },
  // One strip of five frames; the dark bars hide the joins. At a frame size just under 0.1 a whole number of
  // holes fits each frame at 3:4 and 1:1, so the rows run on evenly.
  {
    id: "minimal-film-strip",
    family: "minimal",
    label: "Film strip",
    slides: 4,
    background: { type: "solid", color: SAND },
    items: [
      { type: "photo", slot: 0, x: 0, y: 0.27, w: 0.8, h: 0.5, frame: { style: "film", color: BLACK, size: 0.0999 }, filter: "film" },
      { type: "photo", slot: 1, x: 0.8, y: 0.27, w: 0.8, h: 0.5, frame: { style: "film", color: BLACK, size: 0.0999 }, filter: "film" },
      { type: "photo", slot: 2, x: 1.6, y: 0.27, w: 0.8, h: 0.5, frame: { style: "film", color: BLACK, size: 0.0999 }, filter: "film" },
      { type: "photo", slot: 3, x: 2.4, y: 0.27, w: 0.8, h: 0.5, frame: { style: "film", color: BLACK, size: 0.0999 }, filter: "film" },
      { type: "photo", slot: 4, x: 3.2, y: 0.27, w: 0.8, h: 0.5, frame: { style: "film", color: BLACK, size: 0.0999 }, filter: "film" },
      { type: "shape", shape: "rect", x: 0.785, y: 0.319, w: 0.03, h: 0.402, fill: BLACK },
      { type: "shape", shape: "rect", x: 1.585, y: 0.319, w: 0.03, h: 0.402, fill: BLACK },
      { type: "shape", shape: "rect", x: 2.385, y: 0.319, w: 0.03, h: 0.402, fill: BLACK },
      { type: "shape", shape: "rect", x: 3.185, y: 0.319, w: 0.03, h: 0.402, fill: BLACK },
      { type: "text", text: "The first roll", x: 0.08, y: 0.06, w: 0.84, size: 0.12, font: "Playfair Display", color: INK, align: "left" },
      { type: "text", text: "Five frames, no retakes", x: 0.08, y: 0.83, w: 0.84, size: 0.04, font: "Space Mono", color: AMBER, align: "left" },
      { type: "text", text: "Slightly out of focus", x: 1.08, y: 0.83, w: 0.84, size: 0.04, font: "Space Mono", color: AMBER, align: "left" },
      { type: "text", text: "Exactly as it was", x: 2.08, y: 0.83, w: 0.84, size: 0.04, font: "Space Mono", color: AMBER, align: "left" },
      { type: "text", text: "End of roll", x: 3.08, y: 0.06, w: 0.84, size: 0.12, font: "Playfair Display", color: INK, align: "right" },
      { type: "text", text: "Wind on", x: 3.08, y: 0.83, w: 0.84, size: 0.04, font: "Space Mono", color: AMBER, align: "right" },
    ],
  },
  {
    id: "minimal-noir",
    family: "minimal",
    label: "After dark",
    slides: 4,
    background: { type: "solid", color: BLACK },
    items: [
      { type: "photo", slot: 0, x: 0, y: 0, w: 1, h: 0.7, filter: "noir" },
      { type: "text", text: "After dark", x: 0.065, y: 0.74, w: 0.715, size: 0.15, font: "Playfair Display", color: SILVER },

      { type: "photo", slot: 1, x: 1.1, y: 0.1, w: 0.39, h: 0.6, filter: "noir" },
      { type: "photo", slot: 2, x: 1.51, y: 0.3, w: 0.39, h: 0.6, filter: "noir" },
      { type: "text", text: "Late", x: 1.51, y: 0.12, w: 0.39, size: 0.085, font: "Playfair Display", color: SILVER, align: "right" },
      { type: "text", text: "and later", x: 1.1, y: 0.76, w: 0.39, size: 0.085, font: "Playfair Display", color: SILVER, align: "left" },

      { type: "photo", slot: 3, x: 2.1, y: 0.18, w: 1.8, h: 0.6, filter: "noir", frame: { style: "thin", color: SILVER, size: 0.008 } },
      { type: "text", text: "The city keeps talking", x: 2.1, y: 0.83, w: 0.8, size: 0.05, font: "Playfair Display", color: SILVER, align: "left" },
      { type: "text", text: "long after we stop", x: 3.1, y: 0.83, w: 0.8, size: 0.05, font: "Playfair Display", color: ASH, align: "right" },
    ],
  },
  // Loose prints in an album; one lies across the second cut.
  {
    id: "minimal-vintage",
    family: "minimal",
    label: "Old album",
    slides: 5,
    background: { type: "fill", fill: { type: "paper", base: KRAFT, seed: 7 } },
    items: [
      { type: "photo", slot: 0, x: 0.13, y: 0.09, w: 0.74, h: 0.52, rot: -2, frame: { style: "torn", color: OLD_PAPER, size: 0.06 }, filter: "vintage" },
      { type: "sticker", sticker: "tape-plain", cx: 0.5, cy: 0.09, size: 0.24, rot: -4 },
      { type: "text", text: "From the\nold album", x: 0.08, y: 0.65, w: 0.84, size: 0.115, font: "Playfair Display", color: SEPIA, lineHeight: 1.1 },

      { type: "photo", slot: 1, x: 1.1, y: 0.08, w: 0.6, h: 0.56, rot: -3, frame: { style: "polaroid", color: OLD_PAPER, size: 0.06 }, filter: "vintage" },
      { type: "photo", slot: 2, x: 1.6, y: 0.44, w: 0.84, h: 0.48, rot: 2, frame: { style: "torn", color: OLD_PAPER, size: 0.06 }, filter: "vintage" },
      { type: "text", text: "In July,\nI think", x: 1.1, y: 0.7, w: 0.46, size: 0.075, font: "Playfair Display", color: SEPIA, align: "left" },
      { type: "photo", slot: 3, x: 2.42, y: 0.08, w: 0.48, h: 0.5, rot: 3, frame: { style: "polaroid", color: OLD_PAPER, size: 0.06 }, filter: "vintage" },
      { type: "text", text: "Kept in\nevery move", x: 2.5, y: 0.7, w: 0.42, size: 0.055, font: "Playfair Display", color: SEPIA, align: "left" },

      { type: "photo", slot: 4, x: 3.08, y: 0.08, w: 0.84, h: 0.68, frame: { style: "thin", color: OLD_PAPER, size: 0.05 }, filter: "vintage" },
      { type: "text", text: "Nobody remembers who took this", x: 3.06, y: 0.82, w: 0.88, size: 0.05, font: "Playfair Display", color: SEPIA },

      { type: "photo", slot: 5, x: 4.22, y: 0.09, w: 0.56, h: 0.5, mask: "ellipse", frame: { style: "thin", color: OLD_PAPER, size: 0.05 }, filter: "vintage" },
      { type: "text", text: "Some days\nstay with you", x: 4.08, y: 0.64, w: 0.84, size: 0.1, font: "Playfair Display", color: SEPIA },
    ],
  },
  {
    id: "minimal-white-space",
    family: "minimal",
    label: "White space",
    slides: 6,
    background: { type: "solid", color: PEARL },
    items: [
      { type: "text", text: "Soft light", x: 0.1, y: 0.1, w: 0.8, size: 0.14, font: "Playfair Display", color: INK, align: "left" },
      { type: "text", text: "Notes from a slow week", x: 0.1, y: 0.3, w: 0.8, size: 0.04, font: "Inter", color: STONE, align: "left" },
      { type: "photo", slot: 0, x: 0.4, y: 0.46, w: 1.1, h: 0.44, filter: "matte" },

      { type: "text", text: "No plans\nat all", x: 1.1, y: 0.1, w: 0.8, size: 0.09, font: "Playfair Display", color: INK, align: "right" },

      { type: "photo", slot: 1, x: 2.22, y: 0.1, w: 0.56, h: 0.64, mask: "arch", filter: "matte" },
      { type: "text", text: "Morning, facing east", x: 2.1, y: 0.8, w: 0.8, size: 0.05, font: "Playfair Display", color: INK },

      { type: "photo", slot: 2, x: 3, y: 0, w: 1, h: 1, filter: "matte" },

      { type: "photo", slot: 3, x: 4.1, y: 0.1, w: 0.48, h: 0.46, filter: "matte" },
      { type: "photo", slot: 4, x: 4.54, y: 0.62, w: 0.36, h: 0.28, filter: "matte" },
      { type: "text", text: "Little\nmarvels", x: 4.1, y: 0.64, w: 0.4, size: 0.085, font: "Playfair Display", color: INK, align: "left" },

      { type: "text", text: "Take your time", x: 5.1, y: 0.16, w: 0.8, size: 0.11, font: "Playfair Display", color: INK },
      { type: "photo", slot: 5, x: 5.3, y: 0.42, w: 0.4, h: 0.42, mask: "ellipse", filter: "matte" },
    ],
  },
];
