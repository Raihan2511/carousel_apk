// Text layers as data (plan B4): a new text's defaults, baking a scale
// gesture into the text's own sizes, and the text sheet's style edits. Pure;
// no wasm needed.

import { describe, expect, it } from "vitest";

import type { Layer, TextKind } from "../core/types";
import {
  contrastColor,
  DEFAULT_FONT,
  DEFAULT_FONT_SIZE,
  defaultTextLayer,
  nearestWeight,
  OUTLINE_FRACTION,
  SHADOW_COLOR,
  SHADOW_FRACTION,
  scaleTextLayer,
  TEXT_WRAP_FRACTION,
  textEffect,
  withColor,
  withEffect,
  withFont,
  withFontSize,
  fittedTransform,
} from "./textOps";

describe("defaultTextLayer", () => {
  it("is an empty, visible, unlocked text centred where asked, wrapping at a fraction of the slide", () => {
    const l = defaultTextLayer(540, 675, 1080);
    expect(l.kind).toMatchObject({
      type: "text",
      text: "",
      font: DEFAULT_FONT,
      fontSize: DEFAULT_FONT_SIZE,
      weight: 400,
      outline: null,
      shadow: null,
    });
    expect(l.transform).toMatchObject({ cx: 540, cy: 675, width: 1080 * TEXT_WRAP_FRACTION, rotationDeg: 0 });
    expect(l.transform.height).toBeGreaterThan(0);
    expect(l).toMatchObject({ opacity: 1, blend: "normal", mask: null, locked: false, hidden: false });
    expect(defaultTextLayer(0, 0, 1080).id).not.toBe(l.id);
  });
});

describe("scaleTextLayer", () => {
  const styled = (): Layer => {
    const l = defaultTextLayer(100, 100, 1000);
    if (l.kind.type !== "text") throw new Error("not text");
    return {
      ...l,
      kind: {
        ...l.kind,
        outline: { width: 4, color: { r: 255, g: 255, b: 255, a: 255 } },
        shadow: { dx: 3, dy: -6, color: { r: 0, g: 0, b: 0, a: 255 } },
      },
    };
  };

  it("multiplies font size, outline width and shadow offset, and leaves the box alone", () => {
    const l = styled();
    const q = scaleTextLayer(l, 2);
    expect(q.kind).toMatchObject({
      fontSize: DEFAULT_FONT_SIZE * 2,
      outline: { width: 8 },
      shadow: { dx: 6, dy: -12 },
    });
    expect(q.transform).toBe(l.transform);
    expect(l.kind).toMatchObject({ fontSize: DEFAULT_FONT_SIZE }); // not mutated
    expect(scaleTextLayer(defaultTextLayer(0, 0, 1000), 0.5).kind).toMatchObject({ outline: null, shadow: null });
  });

  it("returns the same layer for a non-text layer, k = 1 or a bad k", () => {
    const l = styled();
    for (const k of [1, 0, -2, Number.NaN, Number.POSITIVE_INFINITY]) expect(scaleTextLayer(l, k)).toBe(l);
    const shape: Layer = { ...l, kind: { type: "shape", shape: "rect", fill: { r: 0, g: 0, b: 0, a: 255 } } };
    expect(scaleTextLayer(shape, 2)).toBe(shape);
  });
});

const textKind = (): TextKind => {
  const k = defaultTextLayer(0, 0, 1000).kind;
  if (k.type !== "text") throw new Error("not text");
  return k;
};

describe("weight snapping", () => {
  it("picks the nearest weight the family ships, the lighter one on a tie", () => {
    expect(nearestWeight([400, 700], 700)).toBe(700);
    expect(nearestWeight([400, 700], 600)).toBe(700);
    expect(nearestWeight([400, 700], 500)).toBe(400);
    expect(nearestWeight([300, 500], 400)).toBe(300);
    expect(nearestWeight([400], 900)).toBe(400);
    expect(nearestWeight([], 650)).toBe(650);
  });

  it("snaps when the family changes and keeps the rest of the style", () => {
    const bold = { ...textKind(), weight: 700, text: "Hi" };
    expect(withFont(bold, { family: "Pacifico", weights: [400] })).toMatchObject({ font: "Pacifico", weight: 400, text: "Hi" });
    expect(withFont(bold, { family: "Playfair Display", weights: [400, 700] })).toMatchObject({ weight: 700 });
  });
});

describe("text sheet edits", () => {
  it("a new size keeps the effects in proportion", () => {
    const t = withEffect(textKind(), "both");
    const big = withFontSize(t, DEFAULT_FONT_SIZE * 2);
    expect(big.fontSize).toBe(DEFAULT_FONT_SIZE * 2);
    expect(big.outline!.width).toBeCloseTo(t.outline!.width * 2);
    expect(big.shadow!.dx).toBeCloseTo(t.shadow!.dx * 2);
  });

  it("new effects get defaults sized to the font; ones already on keep their values", () => {
    const t = textKind();
    expect(textEffect(t)).toBe("none");
    const both = withEffect(t, "both");
    expect(textEffect(both)).toBe("both");
    expect(both.outline).toEqual({ width: OUTLINE_FRACTION * t.fontSize, color: contrastColor(t.color) });
    expect(both.shadow).toEqual({ dx: SHADOW_FRACTION * t.fontSize, dy: SHADOW_FRACTION * t.fontSize, color: SHADOW_COLOR });
    const custom = { ...both, outline: { width: 3, color: { r: 1, g: 2, b: 3, a: 255 } } };
    expect(withEffect(custom, "outline")).toMatchObject({ outline: custom.outline, shadow: null });
    expect(withEffect(custom, "none")).toMatchObject({ outline: null, shadow: null });
  });

  it("the outline contrasts with the text colour, and follows it", () => {
    const white = { r: 255, g: 255, b: 255, a: 255 };
    const black = { r: 0, g: 0, b: 0, a: 255 };
    expect(contrastColor(white)).toEqual(black);
    expect(contrastColor({ r: 20, g: 20, b: 20, a: 255 })).toEqual(white);
    const outlined = withEffect(textKind(), "outline");
    expect(withColor(outlined, white)).toMatchObject({ color: white, outline: { color: black } });
    expect(withColor(textKind(), white).outline).toBeNull();
  });
});

describe("fittedTransform", () => {
  const box = { cx: 500, cy: 300, width: 400, height: 100, rotationDeg: 0, flipX: false, flipY: false };
  const fit = { width: 200, height: 80 };

  it("keeps the edge the text is aligned to", () => {
    expect(fittedTransform(box, fit, "left")).toEqual({ ...box, cx: 400, width: 200, height: 80 });
    expect(fittedTransform(box, fit, "right").cx).toBe(600);
    expect(fittedTransform(box, fit, "center")).toMatchObject({ cx: 500, cy: 300, width: 200 });
  });

  it("also when turned or mirrored", () => {
    const turned = fittedTransform({ ...box, rotationDeg: 90 }, fit, "left");
    expect(turned.cx).toBeCloseTo(500);
    expect(turned.cy).toBeCloseTo(200);
    expect(fittedTransform({ ...box, flipX: true }, fit, "left").cx).toBe(600);
  });

  it("does not drift over many edits", () => {
    let t = box;
    for (const width of [260, 90, 700, 400]) t = fittedTransform(t, { width, height: 100 }, "left");
    expect(t).toEqual(box);
  });
});
