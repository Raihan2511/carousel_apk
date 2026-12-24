import { describe, expect, it } from "vitest";

import { newImageLayer } from "../editor/layerOps";
import { draftProject } from "../templates/build";
import { DUMP_MIN_PHOTOS } from "../templates/dumpLayouts";
import { testPhotos } from "../templates/testPhotos";
import type { TemplateSpec } from "../templates/types";
import { afterPick, chooseLabel, dumpMeta, previewScale, repeatHint, rowsIn, templateMeta, templatesIn } from "./createOps";

const WHITE = { r: 255, g: 255, b: 255, a: 255 };
const spec = (id: string, family: TemplateSpec["family"], slots: number): TemplateSpec => ({
  id,
  family,
  label: id,
  slides: 5,
  background: { type: "solid", color: WHITE },
  items: Array.from({ length: slots }, (_, slot) => ({ type: "photo" as const, slot, x: 0, y: 0, w: 1, h: 1 })),
});

describe("templates", () => {
  it("filters by family, in catalogue order", () => {
    const all = [spec("a", "dump", 1), spec("b", "travel", 1), spec("c", "dump", 1)];
    expect(templatesIn(all, "all")).toEqual(all);
    expect(templatesIn(all, "dump").map((t) => t.id)).toEqual(["a", "c"]);
    expect(templatesIn(all, "steps")).toEqual([]);
  });

  it("counts slides and photos in words", () => {
    expect(templateMeta(spec("a", "dump", 8))).toBe("5 slides · 8 photos");
    expect(templateMeta(spec("a", "dump", 1))).toBe("5 slides · 1 photo");
  });

  it("says how many photos fit, and that fewer repeat", () => {
    expect(chooseLabel(8)).toBe("Choose photos (up to 8)");
    expect(repeatHint(8)).toContain("repeat");
    expect(chooseLabel(1)).toBe("Choose a photo");
    expect(repeatHint(1)).toBeNull();
  });
});

describe("photo dump", () => {
  it("does not count a blurred background as a photo", () => {
    const [photo] = testPhotos(1);
    const rect = { x: 0, y: 0, w: 10, h: 10 };
    const full = { x: 0, y: 0, w: 1, h: 1 };
    const layers = Array.from({ length: 3 }, () => newImageLayer(photo, rect, full));
    layers[0] = { ...layers[0], id: `bg-${layers[0].id}` };
    expect(dumpMeta({ ...draftProject("p", "square", 4), layers })).toBe("2 photos · 4 slides");
  });

  it("takes a pick of enough photos", () => {
    const picked = testPhotos(DUMP_MIN_PHOTOS);
    expect(afterPick([], picked)).toEqual({ photos: picked, changed: true, message: null });
  });

  it("keeps the photos there were when the pick is cancelled or too small", () => {
    const current = testPhotos(6);
    expect(afterPick(current, [])).toEqual({ photos: current, changed: false, message: null });
    const few = afterPick(current, testPhotos(DUMP_MIN_PHOTOS - 1));
    expect(few.photos).toBe(current);
    expect(few.changed).toBe(false);
    expect(few.message).toContain("at least 5 photos, and only 4 were added");
    expect(afterPick(current, testPhotos(1)).message).toContain("only 1 was added");
  });
});

describe("rowsIn", () => {
  it("picks the row length that draws the slides largest", () => {
    // Phone page: three and two beat two, two and one.
    const r = rowsIn({ width: 336, height: 400 }, 5, 3 / 4, 8);
    expect(r.perRow).toBe(3);
    expect(r.slideWidth).toBe(112);
    expect(r.rows).toEqual([
      { first: 0, count: 3 },
      { first: 3, count: 2 },
    ]);
  });

  it.each([
    [2, 3 / 4],
    [7, 4 / 5],
    [10, 1],
    [20, 3 / 4],
  ])("shows all %i slides inside the box", (count, ratio) => {
    const box = { width: 336, height: 380 };
    const { perRow, slideWidth, rows } = rowsIn(box, count, ratio, 8);
    expect(rows.flatMap((r) => Array.from({ length: r.count }, (_, i) => r.first + i))).toEqual(
      Array.from({ length: count }, (_, i) => i),
    );
    expect(slideWidth * perRow).toBeLessThanOrEqual(box.width + 1e-6);
    expect((slideWidth / ratio) * rows.length + 8 * (rows.length - 1)).toBeLessThanOrEqual(box.height + 1e-6);
  });

  it("draws nothing before the box has a size", () => {
    expect(rowsIn({ width: 0, height: 0 }, 5, 1, 8).slideWidth).toBe(0);
  });
});

it("caps the canvas scale at two device px and at the export size", () => {
  expect(previewScale(108, 1080, 3)).toBeCloseTo(0.2);
  expect(previewScale(108, 1080, 1)).toBeCloseTo(0.1);
  expect(previewScale(2000, 1080, 2)).toBe(1);
});
