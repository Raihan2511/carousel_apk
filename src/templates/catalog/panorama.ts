import type { PhotoItem, TemplateSpec } from "../types";

const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const INK = { r: 30, g: 32, b: 36, a: 255 };
const NIGHT = { r: 14, g: 15, b: 18, a: 255 };
const IVORY = { r: 246, g: 241, b: 230, a: 255 };
const AMBER = { r: 240, g: 178, b: 74, a: 255 };
const CLAY = { r: 190, g: 92, b: 62, a: 255 };
const MOSS = { r: 62, g: 82, b: 58, a: 255 };
const BLUSH = { r: 242, g: 214, b: 200, a: 255 };

const POLAROID: PhotoItem["frame"] = { style: "polaroid", color: WHITE, size: 0.05 };
const INSET: PhotoItem["frame"] = { style: "thin", color: IVORY, size: 0.035 };

export const PANORAMA_TEMPLATES: readonly TemplateSpec[] = [
  {
    id: "panorama-horizon",
    family: "panorama",
    label: "Horizon",
    slides: 3,
    background: { type: "solid", color: IVORY },
    items: [
      { type: "photo", slot: 0, x: 0, y: 0, w: 3, h: 1 },
      { type: "shape", shape: "rect", x: 0.08, y: 0.6, w: 0.7, h: 0.32, fill: IVORY },
      { type: "text", text: "Nothing but\nhorizon", x: 0.13, y: 0.635, w: 0.62, size: 0.095, font: "Playfair Display", color: INK, align: "left", lineHeight: 1.12 },
      { type: "sticker", sticker: "arrow-straight", cx: 0.67, cy: 0.87, size: 0.13, tint: CLAY },
      { type: "shape", shape: "rect", x: 2.42, y: 0.08, w: 0.5, h: 0.1, fill: IVORY },
      { type: "text", text: "stay a while", x: 2.43, y: 0.1, w: 0.48, size: 0.045, font: "Space Mono", color: INK },
    ],
  },
  {
    id: "panorama-widescreen",
    family: "panorama",
    label: "Widescreen",
    slides: 3,
    background: { type: "solid", color: NIGHT },
    items: [
      { type: "photo", slot: 0, x: 0, y: 0.18, w: 3, h: 0.64, filter: "film", amount: 0.6 },
      { type: "text", text: "SCENE ONE", x: 0.07, y: 0.055, w: 0.86, size: 0.1, font: "Bebas Neue", color: AMBER, align: "left", lineHeight: 1 },
      { type: "text", text: "It started with the light.", x: 0.06, y: 0.86, w: 0.88, size: 0.05, font: "Playfair Display", color: IVORY },
      { type: "text", text: "Nobody said a word.", x: 1.06, y: 0.86, w: 0.88, size: 0.05, font: "Playfair Display", color: IVORY },
      { type: "text", text: "THE END", x: 2.07, y: 0.055, w: 0.86, size: 0.1, font: "Bebas Neue", color: AMBER, align: "right", lineHeight: 1 },
      { type: "text", text: "(for now)", x: 2.06, y: 0.86, w: 0.88, size: 0.05, font: "Playfair Display", color: IVORY },
    ],
  },
  {
    id: "panorama-pinned",
    family: "panorama",
    label: "Pinned prints",
    slides: 4,
    background: { type: "solid", color: IVORY },
    items: [
      { type: "photo", slot: 0, x: 0, y: 0, w: 4, h: 1 },
      { type: "photo", slot: 1, x: 0.7, y: 0.44, w: 0.6, h: 0.46, rot: -4, frame: POLAROID },
      { type: "sticker", sticker: "tape-plain", cx: 0.98, cy: 0.44, size: 0.22, rot: -8 },
      { type: "shape", shape: "rect", x: 0.08, y: 0.07, w: 0.6, h: 0.3, fill: WHITE, rot: -2 },
      { type: "text", text: "the view &\nthe crew", x: 0.1, y: 0.1, w: 0.56, size: 0.085, font: "Pacifico", color: CLAY, lineHeight: 1.25, rot: -2 },
      { type: "photo", slot: 2, x: 1.74, y: 0.08, w: 0.54, h: 0.42, rot: 4, frame: POLAROID },
      { type: "sticker", sticker: "tape-striped", cx: 2.02, cy: 0.08, size: 0.22, rot: 6 },
      { type: "photo", slot: 3, x: 2.68, y: 0.46, w: 0.6, h: 0.44, rot: -3, frame: POLAROID },
      { type: "sticker", sticker: "tape-plain", cx: 2.97, cy: 0.46, size: 0.22, rot: 4 },
      { type: "photo", slot: 4, x: 3.42, y: 0.1, w: 0.48, h: 0.4, rot: 3, frame: POLAROID },
    ],
  },
  {
    id: "panorama-journal",
    family: "panorama",
    label: "Panorama journal",
    slides: 6,
    background: { type: "fill", fill: { type: "paper", base: BLUSH, seed: 17 } },
    items: [
      // Two panoramas, not one: six slides would leave a thin strip of an ordinary photo.
      { type: "photo", slot: 0, x: 0, y: 0, w: 3, h: 0.52 },
      { type: "photo", slot: 5, x: 3, y: 0, w: 3, h: 0.52 },
      { type: "text", text: "One long\nafternoon", x: 0.07, y: 0.57, w: 0.86, size: 0.14, font: "Playfair Display", weight: 700, color: MOSS, align: "left", lineHeight: 1.05 },

      { type: "photo", slot: 1, x: 1.08, y: 0.42, w: 0.38, h: 0.5, frame: INSET },
      { type: "text", text: "Road closed.\nKept going\non foot.", x: 1.53, y: 0.6, w: 0.42, size: 0.05, font: "Playfair Display", color: INK, align: "left", lineHeight: 1.4 },

      { type: "photo", slot: 2, x: 2.08, y: 0.6, w: 1.4, h: 0.32, frame: INSET },
      { type: "text", text: "Lunch was\nmostly wind.", x: 3.54, y: 0.64, w: 0.4, size: 0.05, font: "Playfair Display", color: INK, align: "left", lineHeight: 1.4 },

      { type: "photo", slot: 3, x: 4.08, y: 0.6, w: 0.4, h: 0.32, frame: INSET },
      { type: "photo", slot: 4, x: 4.54, y: 0.42, w: 0.38, h: 0.5, frame: INSET },

      { type: "text", text: "Down\nby seven", x: 5.07, y: 0.57, w: 0.86, size: 0.14, font: "Playfair Display", weight: 700, color: MOSS, align: "right", lineHeight: 1.05 },
    ],
  },
  {
    id: "panorama-big-type",
    family: "panorama",
    label: "Big type",
    slides: 4,
    background: { type: "fill", fill: { type: "linear", from: AMBER, to: CLAY, angleDeg: 0 } },
    items: [
      { type: "text", text: "WIDE", x: 0.05, y: 0.05, w: 0.9, size: 0.4, font: "Bebas Neue", color: NIGHT, lineHeight: 0.9 },
      { type: "text", text: "OPEN", x: 1.05, y: 0.05, w: 0.9, size: 0.4, font: "Bebas Neue", color: NIGHT, lineHeight: 0.9 },
      { type: "text", text: "ALL", x: 2.05, y: 0.05, w: 0.9, size: 0.4, font: "Bebas Neue", color: NIGHT, lineHeight: 0.9 },
      { type: "text", text: "DAY", x: 3.05, y: 0.05, w: 0.9, size: 0.4, font: "Bebas Neue", color: NIGHT, lineHeight: 0.9 },
      { type: "photo", slot: 0, x: 0.08, y: 0.42, w: 1.89, h: 0.5, mask: "rounded" },
      { type: "photo", slot: 1, x: 2.03, y: 0.42, w: 1.89, h: 0.5, mask: "rounded" },
      { type: "photo", slot: 2, x: 3.56, y: 0.62, w: 0.28, h: 0.24, mask: "ellipse", frame: { style: "thin", color: IVORY, size: 0.04 } },
    ],
  },
];
