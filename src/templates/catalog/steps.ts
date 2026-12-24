import type { TemplateSpec } from "../types";

const INK = { r: 24, g: 24, b: 28, a: 255 };
const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const YELLOW = { r: 255, g: 205, b: 56, a: 255 };
const BLUE = { r: 40, g: 72, b: 220, a: 255 };
const CORAL = { r: 255, g: 122, b: 92, a: 255 };
const MINT = { r: 158, g: 226, b: 194, a: 255 };
const CREAM = { r: 252, g: 244, b: 232, a: 255 };
const COCOA = { r: 62, g: 42, b: 34, a: 255 };
const TERRACOTTA = { r: 184, g: 72, b: 42, a: 255 };
const NOTEPAD = { r: 250, g: 246, b: 234, a: 255 };
const RULE = { r: 168, g: 190, b: 214, a: 255 };
const PEN = { r: 34, g: 60, b: 122, a: 255 };
const RED = { r: 214, g: 62, b: 62, a: 255 };
const NIGHT = { r: 20, g: 22, b: 48, a: 255 };
const DUSK = { r: 74, g: 48, b: 104, a: 255 };
const PEACH = { r: 255, g: 190, b: 146, a: 255 };
const MIST = { r: 222, g: 218, b: 236, a: 255 };

// Some lines are centred in a snug box, not aligned to its edge, where the glyph would be cut off.
export const STEPS_TEMPLATES: readonly TemplateSpec[] = [
  // Type and colour do the work: one block of colour per slide.
  {
    id: "steps-bold",
    family: "steps",
    label: "Big numbers",
    slides: 6,
    background: { type: "solid", color: YELLOW },
    items: [
      { type: "text", text: "FOUR WAYS\nTO START\nSMALL", x: 0.07, y: 0.05, w: 0.86, size: 0.2, font: "Bebas Neue", color: INK, align: "left", lineHeight: 0.95 },
      { type: "photo", slot: 0, x: 0, y: 0.68, w: 1, h: 0.32 },

      { type: "shape", shape: "rect", x: 1, y: 0, w: 1, h: 1, fill: BLUE },
      { type: "text", text: "1", x: 1.05, y: 0.02, w: 0.5, size: 0.56, font: "Bebas Neue", color: YELLOW, align: "left", lineHeight: 1 },
      { type: "sticker", sticker: "star", cx: 1.77, cy: 0.24, size: 0.26, tint: WHITE, rot: 12 },
      { type: "text", text: "PICK ONE THING", x: 1.07, y: 0.58, w: 0.86, size: 0.14, font: "Bebas Neue", color: WHITE, align: "left" },
      { type: "text", text: "Not five. The rest can wait\nuntil this one feels easy.", x: 1.07, y: 0.78, w: 0.86, size: 0.05, font: "Inter", color: WHITE, align: "left", lineHeight: 1.35 },

      { type: "shape", shape: "rect", x: 2, y: 0, w: 1, h: 1, fill: CORAL },
      { type: "text", text: "2", x: 2.44, y: 0.02, w: 0.5, size: 0.56, font: "Bebas Neue", color: INK, align: "right", lineHeight: 1 },
      { type: "sticker", sticker: "sun", cx: 2.23, cy: 0.24, size: 0.28, tint: YELLOW },
      { type: "text", text: "GIVE IT TEN MINUTES", x: 2.07, y: 0.58, w: 0.86, size: 0.125, font: "Bebas Neue", color: INK, align: "right" },
      { type: "text", text: "Short enough to begin,\nlong enough to count.", x: 2.07, y: 0.78, w: 0.86, size: 0.05, font: "Inter", color: INK, align: "right", lineHeight: 1.35 },

      { type: "shape", shape: "rect", x: 3, y: 0, w: 1, h: 1, fill: MINT },
      { type: "text", text: "3", x: 3.05, y: 0.02, w: 0.5, size: 0.56, font: "Bebas Neue", color: INK, align: "left", lineHeight: 1 },
      { type: "sticker", sticker: "flower", cx: 3.77, cy: 0.24, size: 0.28, tint: BLUE },
      { type: "text", text: "SAME TIME DAILY", x: 3.07, y: 0.58, w: 0.86, size: 0.14, font: "Bebas Neue", color: INK, align: "left" },
      { type: "text", text: "Tie it to something you\nalready do, like coffee.", x: 3.07, y: 0.78, w: 0.86, size: 0.05, font: "Inter", color: INK, align: "left", lineHeight: 1.35 },

      { type: "shape", shape: "rect", x: 4, y: 0, w: 1, h: 1, fill: INK },
      { type: "text", text: "4", x: 4.44, y: 0.02, w: 0.5, size: 0.56, font: "Bebas Neue", color: MINT, align: "right", lineHeight: 1 },
      { type: "sticker", sticker: "smiley", cx: 4.23, cy: 0.24, size: 0.26, tint: CORAL, rot: -8 },
      { type: "text", text: "MISS A DAY? FINE", x: 4.07, y: 0.58, w: 0.86, size: 0.14, font: "Bebas Neue", color: WHITE, align: "right" },
      { type: "text", text: "Begin again tomorrow.\nThat is the whole trick.", x: 4.07, y: 0.78, w: 0.86, size: 0.05, font: "Inter", color: WHITE, align: "right", lineHeight: 1.35 },

      { type: "photo", slot: 1, x: 5, y: 0, w: 1, h: 0.48 },
      { type: "text", text: "NOW GO\nDO ONE", x: 5.07, y: 0.52, w: 0.86, size: 0.2, font: "Bebas Neue", color: INK, align: "left", lineHeight: 0.95 },
      { type: "sticker", sticker: "check", cx: 5.8, cy: 0.84, size: 0.2, tint: INK },
    ],
  },
  {
    id: "steps-recipe",
    family: "steps",
    label: "Recipe cards",
    slides: 6,
    background: { type: "solid", color: CREAM },
    items: [
      { type: "photo", slot: 0, x: 0.17, y: 0.07, w: 0.66, h: 0.55, mask: "arch" },
      { type: "text", text: "Sunday soup", x: 0.06, y: 0.65, w: 0.88, size: 0.13, font: "Playfair Display", weight: 700, color: TERRACOTTA },
      { type: "text", text: "Serves four, ready in 40 minutes", x: 0.06, y: 0.85, w: 0.88, size: 0.042, font: "Inter", color: COCOA },

      { type: "shape", shape: "rect", x: 1, y: 0, w: 1, h: 1, fill: TERRACOTTA },
      { type: "text", text: "You will need", x: 1.07, y: 0.07, w: 0.635, size: 0.1, font: "Playfair Display", weight: 700, color: CREAM },
      { type: "text", text: "2 onions\n3 carrots\n1 tin tomatoes\n1 cup lentils\nStock and salt\nLemon", x: 1.08, y: 0.29, w: 0.44, size: 0.048, font: "Inter", color: CREAM, align: "left", lineHeight: 1.85 },
      { type: "photo", slot: 1, x: 1.54, y: 0.3, w: 0.38, h: 0.54, mask: "ellipse" },

      { type: "photo", slot: 2, x: 2.08, y: 0.07, w: 0.84, h: 0.48, mask: "rounded" },
      { type: "text", text: "1", x: 2.08, y: 0.57, w: 0.2, size: 0.22, font: "Playfair Display", weight: 700, color: TERRACOTTA, align: "left" },
      { type: "text", text: "Soften", x: 2.29, y: 0.61, w: 0.63, size: 0.08, font: "Playfair Display", weight: 700, color: COCOA, align: "left" },
      { type: "text", text: "Cook the onions and carrots\nslowly in oil until sweet.", x: 2.29, y: 0.75, w: 0.65, size: 0.043, font: "Inter", color: COCOA, align: "left", lineHeight: 1.4 },

      { type: "text", text: "2", x: 3.08, y: 0.05, w: 0.2, size: 0.22, font: "Playfair Display", weight: 700, color: TERRACOTTA, align: "left" },
      { type: "text", text: "Simmer", x: 3.29, y: 0.09, w: 0.63, size: 0.08, font: "Playfair Display", weight: 700, color: COCOA, align: "left" },
      { type: "text", text: "Add everything else, cover,\nand leave it for 25 minutes.", x: 3.29, y: 0.23, w: 0.65, size: 0.043, font: "Inter", color: COCOA, align: "left", lineHeight: 1.4 },
      { type: "photo", slot: 3, x: 3.08, y: 0.45, w: 0.84, h: 0.48, mask: "rounded" },

      { type: "photo", slot: 4, x: 4.08, y: 0.07, w: 0.84, h: 0.48, mask: "rounded" },
      { type: "text", text: "3", x: 4.08, y: 0.57, w: 0.2, size: 0.22, font: "Playfair Display", weight: 700, color: TERRACOTTA, align: "left" },
      { type: "text", text: "Finish", x: 4.29, y: 0.61, w: 0.63, size: 0.08, font: "Playfair Display", weight: 700, color: COCOA, align: "left" },
      { type: "text", text: "Squeeze in the lemon, taste,\nand salt it once more.", x: 4.29, y: 0.75, w: 0.65, size: 0.043, font: "Inter", color: COCOA, align: "left", lineHeight: 1.4 },

      { type: "shape", shape: "rect", x: 5, y: 0, w: 1, h: 1, fill: TERRACOTTA },
      { type: "photo", slot: 5, x: 5.17, y: 0.07, w: 0.66, h: 0.5, mask: "ellipse" },
      { type: "text", text: "Eat it hot", x: 5.06, y: 0.61, w: 0.88, size: 0.13, font: "Playfair Display", weight: 700, color: CREAM },
      { type: "text", text: "Even better the next day", x: 5.06, y: 0.81, w: 0.88, size: 0.042, font: "Inter", color: CREAM },
      { type: "sticker", sticker: "heart-outline", cx: 5.5, cy: 0.925, size: 0.065, tint: CREAM },
    ],
  },
  // Ruled paper running through every slide.
  {
    id: "steps-checklist",
    family: "steps",
    label: "Notebook checklist",
    slides: 4,
    background: { type: "fill", fill: { type: "paper", base: NOTEPAD, seed: 11 } },
    items: [
      { type: "shape", shape: "rect", x: 0, y: 0.37, w: 4, h: 0.002, fill: RULE },
      { type: "shape", shape: "rect", x: 0, y: 0.53, w: 4, h: 0.002, fill: RULE },
      { type: "shape", shape: "rect", x: 0, y: 0.69, w: 4, h: 0.002, fill: RULE },
      { type: "shape", shape: "rect", x: 0, y: 0.85, w: 4, h: 0.002, fill: RULE },

      { type: "text", text: "Pack light", x: 0.06, y: 0.1, w: 0.88, size: 0.13, font: "Space Mono", weight: 700, color: PEN },
      { type: "sticker", sticker: "underline", cx: 0.5, cy: 0.315, size: 0.6, tint: RED },
      { type: "photo", slot: 0, x: 0.15, y: 0.42, w: 0.7, h: 0.5, rot: -3, frame: { style: "torn", color: WHITE, size: 0.05 } },
      { type: "sticker", sticker: "tape-striped", cx: 0.5, cy: 0.42, size: 0.26, rot: -5 },

      { type: "text", text: "The night before", x: 1.08, y: 0.07, w: 0.84, size: 0.08, font: "Space Mono", weight: 700, color: RED, align: "left" },
      { type: "text", text: "1. Lay it all out", x: 1.08, y: 0.285, w: 0.7, size: 0.054, font: "Space Mono", weight: 700, color: PEN, align: "left" },
      { type: "text", text: "2. Take half away", x: 1.08, y: 0.445, w: 0.7, size: 0.054, font: "Space Mono", weight: 700, color: PEN, align: "left" },
      { type: "text", text: "3. Roll, not fold", x: 1.08, y: 0.605, w: 0.7, size: 0.054, font: "Space Mono", weight: 700, color: PEN, align: "left" },
      { type: "text", text: "4. Charge things", x: 1.08, y: 0.765, w: 0.7, size: 0.054, font: "Space Mono", weight: 700, color: PEN, align: "left" },
      { type: "sticker", sticker: "check", cx: 1.86, cy: 0.315, size: 0.09, tint: RED },
      { type: "sticker", sticker: "check", cx: 1.86, cy: 0.475, size: 0.09, tint: RED },
      { type: "sticker", sticker: "check", cx: 1.86, cy: 0.635, size: 0.09, tint: RED },
      { type: "sticker", sticker: "check", cx: 1.86, cy: 0.795, size: 0.09, tint: RED },

      { type: "text", text: "On the way out", x: 2.08, y: 0.07, w: 0.84, size: 0.08, font: "Space Mono", weight: 700, color: RED, align: "left" },
      { type: "text", text: "5. Passport", x: 2.08, y: 0.285, w: 0.7, size: 0.054, font: "Space Mono", weight: 700, color: PEN, align: "left" },
      { type: "text", text: "6. Water bottle", x: 2.08, y: 0.445, w: 0.7, size: 0.054, font: "Space Mono", weight: 700, color: PEN, align: "left" },
      { type: "text", text: "7. Window shut", x: 2.08, y: 0.605, w: 0.7, size: 0.054, font: "Space Mono", weight: 700, color: PEN, align: "left" },
      { type: "text", text: "8. Keys. Really.", x: 2.08, y: 0.765, w: 0.7, size: 0.054, font: "Space Mono", weight: 700, color: PEN, align: "left" },
      { type: "sticker", sticker: "check", cx: 2.86, cy: 0.315, size: 0.09, tint: RED },
      { type: "sticker", sticker: "check", cx: 2.86, cy: 0.475, size: 0.09, tint: RED },
      { type: "sticker", sticker: "check", cx: 2.86, cy: 0.635, size: 0.09, tint: RED },
      { type: "sticker", sticker: "exclamation", cx: 2.86, cy: 0.79, size: 0.11, tint: RED },

      { type: "photo", slot: 1, x: 3.12, y: 0.09, w: 0.76, h: 0.54, rot: 2, frame: { style: "torn", color: WHITE, size: 0.05 } },
      { type: "sticker", sticker: "tape-plain", cx: 3.5, cy: 0.09, size: 0.26, rot: 4 },
      { type: "text", text: "Off you go", x: 3.06, y: 0.7, w: 0.88, size: 0.13, font: "Space Mono", weight: 700, color: PEN },
    ],
  },
  // One line joins every step, from the cover to the last slide.
  {
    id: "steps-timeline",
    family: "steps",
    label: "Follow the line",
    slides: 7,
    background: { type: "fill", fill: { type: "linear", from: NIGHT, to: DUSK, angleDeg: 0 } },
    items: [
      { type: "shape", shape: "rect", x: 0.08, y: 0.598, w: 6.42, h: 0.004, fill: PEACH },

      { type: "text", text: "Five steps\nto a slower\nmorning", x: 0.08, y: 0.08, w: 0.84, size: 0.125, font: "Inter", weight: 700, color: WHITE, align: "left", lineHeight: 1.15 },
      { type: "text", text: "Follow the line", x: 0.08, y: 0.65, w: 0.84, size: 0.045, font: "Space Mono", color: PEACH, align: "left" },

      { type: "photo", slot: 0, x: 1.08, y: 0.08, w: 0.84, h: 0.44, mask: "rounded" },
      { type: "sticker", sticker: "star", cx: 1.13, cy: 0.6, size: 0.1, tint: PEACH },
      { type: "text", text: "STEP 1", x: 1.08, y: 0.67, w: 0.84, size: 0.036, font: "Space Mono", weight: 700, color: PEACH, align: "left" },
      { type: "text", text: "Leave the phone", x: 1.08, y: 0.72, w: 0.84, size: 0.08, font: "Inter", weight: 700, color: WHITE, align: "left" },
      { type: "text", text: "It can wait in another room", x: 1.08, y: 0.85, w: 0.84, size: 0.044, font: "Inter", color: MIST, align: "left" },

      { type: "text", text: "02", x: 2.08, y: 0.06, w: 0.84, size: 0.38, font: "Space Mono", weight: 700, color: PEACH, align: "left", lineHeight: 1 },
      { type: "sticker", sticker: "star", cx: 2.13, cy: 0.6, size: 0.1, tint: PEACH },
      { type: "text", text: "STEP 2", x: 2.08, y: 0.67, w: 0.84, size: 0.036, font: "Space Mono", weight: 700, color: PEACH, align: "left" },
      { type: "text", text: "Open a window", x: 2.08, y: 0.72, w: 0.84, size: 0.08, font: "Inter", weight: 700, color: WHITE, align: "left" },
      { type: "text", text: "Cold air, one deep breath", x: 2.08, y: 0.85, w: 0.84, size: 0.044, font: "Inter", color: MIST, align: "left" },

      { type: "photo", slot: 1, x: 3.08, y: 0.08, w: 0.84, h: 0.44, mask: "rounded" },
      { type: "sticker", sticker: "star", cx: 3.13, cy: 0.6, size: 0.1, tint: PEACH },
      { type: "text", text: "STEP 3", x: 3.08, y: 0.67, w: 0.84, size: 0.036, font: "Space Mono", weight: 700, color: PEACH, align: "left" },
      { type: "text", text: "Make it warm", x: 3.08, y: 0.72, w: 0.84, size: 0.08, font: "Inter", weight: 700, color: WHITE, align: "left" },
      { type: "text", text: "Tea, coffee, or just water", x: 3.08, y: 0.85, w: 0.84, size: 0.044, font: "Inter", color: MIST, align: "left" },

      { type: "text", text: "04", x: 4.08, y: 0.06, w: 0.84, size: 0.38, font: "Space Mono", weight: 700, color: PEACH, align: "left", lineHeight: 1 },
      { type: "sticker", sticker: "star", cx: 4.13, cy: 0.6, size: 0.1, tint: PEACH },
      { type: "text", text: "STEP 4", x: 4.08, y: 0.67, w: 0.84, size: 0.036, font: "Space Mono", weight: 700, color: PEACH, align: "left" },
      { type: "text", text: "Write one line", x: 4.08, y: 0.72, w: 0.84, size: 0.08, font: "Inter", weight: 700, color: WHITE, align: "left" },
      { type: "text", text: "Whatever comes first is right", x: 4.08, y: 0.85, w: 0.84, size: 0.044, font: "Inter", color: MIST, align: "left" },

      { type: "photo", slot: 2, x: 5.08, y: 0.08, w: 0.84, h: 0.44, mask: "rounded" },
      { type: "sticker", sticker: "star", cx: 5.13, cy: 0.6, size: 0.1, tint: PEACH },
      { type: "text", text: "STEP 5", x: 5.08, y: 0.67, w: 0.84, size: 0.036, font: "Space Mono", weight: 700, color: PEACH, align: "left" },
      { type: "text", text: "Step outside", x: 5.08, y: 0.72, w: 0.84, size: 0.08, font: "Inter", weight: 700, color: WHITE, align: "left" },
      { type: "text", text: "Even just to the corner", x: 5.08, y: 0.85, w: 0.84, size: 0.044, font: "Inter", color: MIST, align: "left" },

      { type: "text", text: "Repeat\ntomorrow", x: 6.08, y: 0.12, w: 0.84, size: 0.14, font: "Inter", weight: 700, color: WHITE, lineHeight: 1.15 },
      { type: "sticker", sticker: "sun", cx: 6.5, cy: 0.6, size: 0.26, tint: PEACH },
      { type: "text", text: "Save this for later", x: 6.08, y: 0.8, w: 0.84, size: 0.045, font: "Space Mono", color: PEACH },
    ],
  },
  // Full-slide photos; the words sit on cards, so any photo works.
  {
    id: "steps-photo-guide",
    family: "steps",
    label: "Photo guide",
    slides: 5,
    background: { type: "solid", color: WHITE },
    items: [
      { type: "photo", slot: 0, x: 0, y: 0, w: 1, h: 1 },
      { type: "shape", shape: "rect", x: 0.1, y: 0.25, w: 0.8, h: 0.5, fill: WHITE },
      { type: "text", text: "Better photos,\nthree habits", x: 0.12, y: 0.31, w: 0.76, size: 0.095, font: "Inter", weight: 700, color: INK },
      { type: "text", text: "No new gear needed", x: 0.12, y: 0.63, w: 0.76, size: 0.04, font: "Space Mono", color: INK },

      { type: "photo", slot: 1, x: 1, y: 0, w: 1, h: 1 },
      { type: "shape", shape: "rect", x: 1.07, y: 0.62, w: 0.86, h: 0.31, fill: WHITE },
      { type: "shape", shape: "rect", x: 1.07, y: 0.5, w: 0.16, h: 0.12, fill: CORAL },
      { type: "text", text: "1", x: 1.07, y: 0.515, w: 0.16, size: 0.075, font: "Inter", weight: 700, color: INK },
      { type: "text", text: "Wait for the light", x: 1.12, y: 0.655, w: 0.78, size: 0.075, font: "Inter", weight: 700, color: INK, align: "left" },
      { type: "text", text: "Early and late are kindest", x: 1.12, y: 0.8, w: 0.78, size: 0.045, font: "Inter", color: INK, align: "left" },

      { type: "photo", slot: 2, x: 2, y: 0, w: 1, h: 1 },
      { type: "shape", shape: "rect", x: 2.07, y: 0.07, w: 0.86, h: 0.31, fill: WHITE },
      { type: "shape", shape: "rect", x: 2.07, y: 0.38, w: 0.16, h: 0.12, fill: YELLOW },
      { type: "text", text: "2", x: 2.07, y: 0.395, w: 0.16, size: 0.075, font: "Inter", weight: 700, color: INK },
      { type: "text", text: "Take a step closer", x: 2.12, y: 0.105, w: 0.78, size: 0.075, font: "Inter", weight: 700, color: INK, align: "left" },
      { type: "text", text: "Then take one more", x: 2.12, y: 0.25, w: 0.78, size: 0.045, font: "Inter", color: INK, align: "left" },

      { type: "photo", slot: 3, x: 3, y: 0, w: 1, h: 1 },
      { type: "shape", shape: "rect", x: 3.07, y: 0.62, w: 0.86, h: 0.31, fill: WHITE },
      { type: "shape", shape: "rect", x: 3.77, y: 0.5, w: 0.16, h: 0.12, fill: MINT },
      { type: "text", text: "3", x: 3.77, y: 0.515, w: 0.16, size: 0.075, font: "Inter", weight: 700, color: INK },
      { type: "text", text: "Check the edges", x: 3.12, y: 0.655, w: 0.78, size: 0.075, font: "Inter", weight: 700, color: INK, align: "left" },
      { type: "text", text: "Move until nothing distracts", x: 3.12, y: 0.8, w: 0.78, size: 0.045, font: "Inter", color: INK, align: "left" },

      { type: "photo", slot: 4, x: 4, y: 0, w: 1, h: 1 },
      { type: "shape", shape: "rect", x: 4.1, y: 0.25, w: 0.8, h: 0.5, fill: INK },
      { type: "text", text: "Your turn", x: 4.12, y: 0.35, w: 0.76, size: 0.13, font: "Inter", weight: 700, color: WHITE },
      { type: "text", text: "Which one will you try?", x: 4.12, y: 0.6, w: 0.76, size: 0.04, font: "Space Mono", color: YELLOW },
    ],
  },
];
