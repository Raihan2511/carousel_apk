// The selection bar's config (plan B8, Slice D): which actions each kind of
// layer gets, never more than six.

import { describe, expect, it } from "vitest";

import type { Layer, LayerKind } from "../core/types";
import { SELECTION_ACTIONS, type SelectionContext } from "./SelectionBar";

const WHITE = { r: 255, g: 255, b: 255, a: 255 };

function layer(kind: LayerKind, extra: Partial<Layer> = {}): Layer {
  return {
    id: "l",
    kind,
    transform: { cx: 0, cy: 0, width: 10, height: 10, rotationDeg: 0, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
    ...extra,
  };
}

const PHOTO: LayerKind = { type: "image", asset: "a", srcWidth: 4, srcHeight: 3, crop: { x: 0, y: 0, w: 1, h: 1 }, adjust: null };
const STICKER: LayerKind = { type: "sticker", sticker: "star", tint: null };
const FILL: LayerKind = { type: "fill", fill: { type: "paper", base: WHITE, seed: 1 } };
const TEXT: LayerKind = {
  type: "text",
  text: "Hi",
  font: "Inter",
  fontSize: 96,
  lineHeight: 1.2,
  color: WHITE,
  align: "center",
  weight: 400,
  outline: null,
  shadow: null,
};

const NO_ISSUES: SelectionContext = { seamIssues: [] };
const shown = (l: Layer, ctx = NO_ISSUES) => SELECTION_ACTIONS.filter((a) => a.visible(l, ctx)).map((a) => a.id);

describe("SELECTION_ACTIONS", () => {
  it("a photo: crop and style first; locked, neither", () => {
    expect(shown(layer(PHOTO))).toEqual(["crop", "style", "duplicate", "delete", "lock", "deselect"]);
    expect(shown(layer(PHOTO, { locked: true }))).toEqual(["duplicate", "delete", "lock", "deselect"]);
  });

  it("a sticker: recolour, then the usual four", () => {
    expect(shown(layer(STICKER))).toEqual(["sticker", "duplicate", "delete", "lock", "deselect"]);
  });

  it("the background (a bg- layer of any kind, or a fill): background, no duplicate, even locked", () => {
    const expected = ["background", "delete", "lock", "deselect"];
    expect(shown(layer(FILL, { id: "bg-1", locked: true }))).toEqual(expected);
    expect(shown(layer(PHOTO, { id: "bg-2", locked: true }))).toEqual(expected);
    expect(shown(layer(PHOTO, { id: "bg-2" }))).toEqual(expected);
    expect(shown(layer(FILL))).toEqual(expected);
  });

  it("never more than six (Seam Safe issues are only ever texts')", () => {
    const cut: SelectionContext = {
      seamIssues: [{ layerId: "l", cuts: [{ kind: "seam", axis: "x", pos: 0 }], fix: { dx: 1, dy: 0 } }],
    };
    expect(shown(layer(TEXT), cut)).toEqual(["editText", "fixSeam", "duplicate", "delete", "lock", "deselect"]);
    for (const kind of [PHOTO, STICKER, FILL, TEXT]) {
      expect(shown(layer(kind)).length).toBeLessThanOrEqual(6);
    }
  });
});
