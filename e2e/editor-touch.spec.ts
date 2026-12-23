// Touch on the real editor (editor.html) in Chromium's touch emulation: what
// the unit tests of `./gestures` cannot see because it happens between the
// browser, @use-gesture and the canvas.

import { expect, type Page, test } from "@playwright/test";

import type { CropRect, Layer, Project, Transform } from "../src/core/types";
import type { EditorProbe } from "../src/editor-tests/protocol";

// A 360 px phone, touch only.
test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

const tr = (cx: number, cy: number, width: number, height: number): Transform => ({
  cx,
  cy,
  width,
  height,
  rotationDeg: 0,
  flipX: false,
  flipY: false,
});

function text(id: string, words: string, transform: Transform): Layer {
  return {
    id,
    kind: {
      type: "text",
      text: words,
      font: "Inter",
      fontSize: 96,
      lineHeight: 1.2,
      color: { r: 20, g: 20, b: 20, a: 255 },
      align: "center",
      weight: 700,
      outline: null,
      shadow: null,
    },
    transform,
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
  };
}

/** Square × 3: slides are 1080 wide, seams at 1080 and 2160. */
const project = (layers: Layer[]): Project => ({
  schemaVersion: 2,
  id: "touch",
  name: "touch",
  aspect: "square",
  slideCount: 3,
  background: { r: 250, g: 250, b: 250, a: 255 },
  layers,
});

/** A photo of `srcW × srcH` (asset "photo-<srcW>x<srcH>", see `open`), filling its box from the middle. */
function photo(id: string, transform: Transform, srcW: number, srcH: number, crop: CropRect): Layer {
  return {
    id,
    kind: { type: "image", asset: `photo-${srcW}x${srcH}`, srcWidth: srcW, srcHeight: srcH, crop, adjust: null },
    transform,
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
  };
}

async function open(page: Page, layers: Layer[], aspect: Project["aspect"] = "square") {
  await page.goto("/editor.html");
  await page.waitForFunction(() => window.editorReady === true);
  // Every photo's asset becomes a drawable gradient of its size.
  for (const l of layers) {
    if (l.kind.type === "image") {
      const { asset, srcWidth, srcHeight } = l.kind;
      await page.evaluate(([a, w, h]) => window.editorAddPhoto!(a, w, h), [asset, srcWidth, srcHeight] as const);
    }
  }
  await page.evaluate((p) => window.editorLoad!(p), { ...project(layers), aspect });
  // The canvas has measured itself and fitted slide 0.
  await page.waitForFunction(() => Object.keys(window.editorProbe!().layerCentres).length > 0);
}

const probe = (page: Page): Promise<EditorProbe> => page.evaluate(() => window.editorProbe!());

test.describe("double tap on text", () => {
  for (const selectedFirst of [false, true]) {
    test(`opens the text sheet (${selectedFirst ? "already selected" : "not selected"})`, async ({ page }) => {
      await open(page, [text("hello", "Hello", tr(540, 540, 600, 200))]);
      const at = (await probe(page)).layerCentres.hello;
      if (selectedFirst) {
        await page.touchscreen.tap(...at);
        await expect.poll(async () => (await probe(page)).selectedId).toBe("hello");
        // Long enough apart not to be a double tap.
        await page.waitForTimeout(600);
      }
      await page.touchscreen.tap(...at);
      await page.waitForTimeout(80);
      await page.touchscreen.tap(...at);
      await expect.poll(async () => (await probe(page)).textSheetOpen).toBe(true);
      const p = await probe(page);
      expect(p.textSheetLayerId).toBe("hello");
      expect(p.selectedId).toBe("hello");
    });
  }

  test("on a tiny selected text, at its centre inside the handles' reach, opens the text sheet", async ({ page }) => {
    // 60 × 30 world px at about 0.29 px per world px: a 17 × 9 px box, every
    // corner handle within reach of its centre.
    await open(page, [text("tiny", "Hi", tr(540, 540, 60, 30))]);
    const at = (await probe(page)).layerCentres.tiny;
    await page.touchscreen.tap(...at);
    await expect.poll(async () => (await probe(page)).selectedId).toBe("tiny");
    await page.waitForTimeout(600);
    await page.touchscreen.tap(...at);
    await page.waitForTimeout(80);
    await page.touchscreen.tap(...at);
    await expect.poll(async () => (await probe(page)).textSheetOpen).toBe(true);
    expect((await probe(page)).textSheetLayerId).toBe("tiny");
  });

  test("two taps far apart in time only select", async ({ page }) => {
    await open(page, [text("hello", "Hello", tr(540, 540, 600, 200))]);
    const at = (await probe(page)).layerCentres.hello;
    await page.touchscreen.tap(...at);
    await page.waitForTimeout(600);
    await page.touchscreen.tap(...at);
    await page.waitForTimeout(400);
    const p = await probe(page);
    expect(p.selectedId).toBe("hello");
    expect(p.textSheetOpen).toBe(false);
  });
});

test.describe("text sheet", () => {
  test("is compact: the slide and the text stay in view, undimmed", async ({ page }) => {
    await open(page, [text("hello", "Hello", tr(540, 540, 600, 200))]);
    const at = (await probe(page)).layerCentres.hello;
    await page.touchscreen.tap(...at);
    await page.waitForTimeout(80);
    await page.touchscreen.tap(...at);
    await expect.poll(async () => (await probe(page)).textSheetOpen).toBe(true);

    const sheet = page.locator(".sheet.text-sheet");
    // The slide-up animation has finished.
    const bottom = async () => {
      const b = (await sheet.boundingBox())!;
      return b.y + b.height;
    };
    await expect.poll(bottom).toBeCloseTo(740, 0);
    const box = (await sheet.boundingBox())!;
    expect(box.width).toBe(360);
    expect(box.height).toBeLessThanOrEqual(0.45 * 740);
    // The text being styled is above the sheet.
    const p = await probe(page);
    expect(p.layerCentres.hello[1]).toBeLessThan(box.y);

    // The backdrop still takes the touch (no canvas gesture) but dims nothing.
    const hit = await page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x, y)!;
      return { cls: el.className, bg: getComputedStyle(el).backgroundColor };
    }, p.layerCentres.hello);
    expect(hit.cls).toContain("sheet-backdrop");
    expect(hit.bg).toBe("rgba(0, 0, 0, 0)");

    // Every group fits without the sheet scrolling up and down; each is one row.
    const body = page.locator(".text-sheet .sheet-body");
    await expect(page.locator(".text-sheet-input")).toBeVisible();
    for (const tab of ["Font", "Weight", "Size", "Colour", "Style"]) {
      await page.getByRole("tab", { name: tab }).tap();
      await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
      const row = (await page.locator(".text-row").boundingBox())!;
      expect(row.height).toBeLessThanOrEqual(48);
      expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    }
    // The colours do not fit across 360 px: they scroll sideways instead of wrapping.
    await page.getByRole("tab", { name: "Colour" }).tap();
    const chips = page.locator(".text-row .text-chips");
    expect(await chips.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await page.getByRole("radio", { name: "#ff3b30" }).tap();
    await expect(page.getByRole("radio", { name: "#ff3b30" })).toHaveAttribute("aria-checked", "true");
    expect((await probe(page)).textSheetOpen).toBe(true);

    // A tap outside the sheet is Done.
    await page.touchscreen.tap(at[0], 120);
    await expect.poll(async () => (await probe(page)).textSheetOpen).toBe(false);
    expect((await probe(page)).undoLabel).toBe("Edit text");
  });
});

test.describe("text sheet over the text", () => {
  test("pans the text up above the sheet, and back on Done", async ({ page }) => {
    // Near the bottom of a tall (3:4) slide 0: the open sheet would cover it.
    await open(page, [text("low", "Low", tr(540, 1300, 600, 120))], "portrait3x4");
    const before = (await probe(page)).layerCentres.low;
    await page.touchscreen.tap(...before);
    await page.waitForTimeout(80);
    await page.touchscreen.tap(...before);
    await expect.poll(async () => (await probe(page)).textSheetOpen).toBe(true);

    const sheet = page.locator(".sheet.text-sheet");
    // The slide-up animation has finished.
    const bottom = async () => {
      const b = (await sheet.boundingBox())!;
      return b.y + b.height;
    };
    await expect.poll(bottom).toBeCloseTo(740, 0);
    const top = (await sheet.boundingBox())!.y;
    expect(before[1]).toBeGreaterThan(top - 20);
    // Panned, not zoomed: the text is above the sheet, its box clear of it.
    await expect.poll(async () => (await probe(page)).layerCentres.low[1]).toBeLessThan(top - 20);
    const shown = (await probe(page)).layerCentres.low;
    expect(shown[0]).toBeCloseTo(before[0], 0);

    // Done: the view goes back.
    await page.getByRole("button", { name: "Done" }).tap();
    await expect.poll(async () => (await probe(page)).textSheetOpen).toBe(false);
    await expect.poll(async () => (await probe(page)).layerCentres.low[1]).toBeCloseTo(before[1], 0);
  });
});

test.describe("slides", () => {
  test("+ adds a slide at the end and goes to it; − removes the last one, keeping its layers", async ({ page }) => {
    // A text on slide 2, the last of 3.
    await open(page, [text("last", "Last", tr(2700, 540, 400, 120))]);
    const indicator = page.locator(".slide-indicator");
    await expect(indicator).toHaveText("1 / 3");

    await page.getByRole("button", { name: "Add slide" }).tap();
    await expect(indicator).toHaveText("4 / 4");
    expect((await probe(page)).undoLabel).toBe("Add slide");

    const remove = page.getByRole("button", { name: "Remove last slide" });
    // The new, empty slide: nothing left off the canvas, nothing to say.
    await remove.tap();
    await expect(indicator).toHaveText(/ \/ 3$/);
    await expect(page.locator(".snackbar")).toHaveCount(0);
    // Slide 3 held the text: it stays in the project, past the end, and the banner says so.
    await remove.tap();
    await expect(indicator).toHaveText(/ \/ 2$/);
    await expect(page.locator(".snackbar")).toContainText("1 layer is past the last slide");
    expect((await probe(page)).undoLabel).toBe("Remove slide");
    expect(Object.keys((await probe(page)).layerCentres)).toEqual(["last"]);
    // At two slides, − is off.
    await expect(remove).toBeDisabled();

    // Undo brings the slide back with its text on it.
    await page.getByRole("button", { name: /^Undo/ }).tap();
    await expect(indicator).toHaveText(/ \/ 3$/);
  });
});

test.describe("Seam Safe", () => {
  test("a badge tap moves the text off the seam and the view follows it", async ({ page }) => {
    // 1000..1200 across seam 1080, centre on slide 1: the fix moves it onto slide 1.
    await open(page, [text("cut", "Cut", tr(1100, 540, 200, 100))]);
    const before = await probe(page);
    expect(before.currentSlide).toBe(0);
    await page.touchscreen.tap(...before.badges.cut);
    await expect.poll(async () => (await probe(page)).undoLabel).toBe("Move text off seam");
    const after = await probe(page);
    expect(after.selectedId).toBe("cut");
    expect(after.currentSlide).toBe(1);
    expect(after.badges.cut).toBeUndefined();
    // The text is on screen once the view has settled.
    await page.waitForTimeout(400);
    const [x, y] = (await probe(page)).layerCentres.cut;
    expect(x).toBeGreaterThan(after.canvas.x);
    expect(x).toBeLessThan(after.canvas.x + after.canvas.width);
    expect(y).toBeGreaterThan(after.canvas.y);
    expect(y).toBeLessThan(after.canvas.y + after.canvas.height);
  });
});

/** Raw touches through the DevTools protocol (Playwright's touchscreen only taps). */
async function touch(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", points: [number, number][]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const STEPS = 10;
  return {
    /** One finger from `a` to `b`. */
    async drag(a: [number, number], b: [number, number]) {
      await send("touchStart", [a]);
      for (let i = 1; i <= STEPS; i++) {
        await send("touchMove", [[a[0] + ((b[0] - a[0]) * i) / STEPS, a[1] + ((b[1] - a[1]) * i) / STEPS]]);
      }
      await send("touchEnd", []);
    },
    /** Two fingers either side of `c`, `d0` apart across, spreading to `d1`. */
    async pinch(c: [number, number], d0: number, d1: number) {
      const at = (d: number): [number, number][] => [
        [c[0] - d / 2, c[1]],
        [c[0] + d / 2, c[1]],
      ];
      await send("touchStart", at(d0));
      for (let i = 1; i <= STEPS; i++) await send("touchMove", at(d0 + ((d1 - d0) * i) / STEPS));
      await send("touchEnd", []);
    },
  };
}

/** The canvas pixel (RGBA) at page point `at`. */
const canvasPixel = (page: Page, at: [number, number]) =>
  page.evaluate(([x, y]) => {
    const c = document.querySelector<HTMLCanvasElement>(".slide-canvas canvas")!;
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    return Array.from(c.getContext("2d")!.getImageData((x - r.left) * k, (y - r.top) * k, 1, 1).data);
  }, at);

test.describe("crop photo", () => {
  // An 800 × 400 photo in a 600 × 600 box: cropped to its middle half across.
  const COVER: CropRect = { x: 0.25, y: 0, w: 0.5, h: 1 };
  const layers = () => [photo("pic", tr(540, 540, 600, 600), 800, 400, COVER)];
  const cropBar = (page: Page) => page.getByRole("navigation", { name: "Crop photo" });

  test("double tap → crop bar; a drag pans the draft, taps change nothing, the ghost shows; Done is one step", async ({
    page,
  }) => {
    await open(page, layers());
    const p0 = await probe(page);
    const at = p0.layerCentres.pic;
    // World (150, 540): left of the frame, on the part of the photo it crops away.
    const v = p0.view!;
    const outside: [number, number] = [p0.canvas.x + v.tx + 150 * v.scale, p0.canvas.y + v.ty + 540 * v.scale];
    // The canvas has painted the background there.
    await expect.poll(async () => (await canvasPixel(page, outside))[3]).toBe(255);
    const bare = await canvasPixel(page, outside);

    await page.touchscreen.tap(...at);
    await page.waitForTimeout(80);
    await page.touchscreen.tap(...at);
    await expect(cropBar(page)).toBeVisible();
    let p = await probe(page);
    expect(p.mode).toBe("crop");
    expect(p.selectedId).toBe("pic");
    expect(p.crop).toEqual({ layerId: "pic", before: COVER, draft: COVER });
    // The photo ghosted outside its frame: the background there is no longer bare.
    await expect.poll(async () => (await canvasPixel(page, outside)).join()).not.toBe(bare.join());

    // Drag left: the photo follows the finger, the crop moves right. Nothing is recorded yet.
    await (await touch(page)).drag(at, [at[0] - 40, at[1] + 30]);
    p = await probe(page);
    expect(p.crop!.draft.x).toBeGreaterThan(COVER.x + 0.01);
    expect(p.crop!.draft.y).toBe(0);
    expect(p.crop!.draft.w).toBeCloseTo(COVER.w, 9);
    expect(p.crops.pic).toEqual(COVER);
    expect(p.layerCentres.pic).toEqual(at);
    expect(p.undoLabel).toBeNull();
    expect(p.gestureActive).toBe(false);
    const draft = p.crop!.draft;

    // A tap on empty canvas keeps the selection and crop mode.
    await page.touchscreen.tap(at[0], p.canvas.y + 10);
    await page.waitForTimeout(400);
    p = await probe(page);
    expect(p.mode).toBe("crop");
    expect(p.selectedId).toBe("pic");

    await cropBar(page).getByRole("button", { name: "Done" }).tap();
    await expect.poll(async () => (await probe(page)).mode).toBe("edit");
    p = await probe(page);
    expect(p.crops.pic).toEqual(draft);
    expect(p.undoLabel).toBe("Crop photo");
    // The ghost is gone with crop mode.
    await expect.poll(async () => (await canvasPixel(page, outside)).join()).toBe(bare.join());

    // One step: one undo puts the crop back and leaves nothing to undo.
    await page.getByRole("button", { name: /^Undo/ }).tap();
    await expect.poll(async () => (await probe(page)).crops.pic).toEqual(COVER);
    expect((await probe(page)).undoLabel).toBeNull();
  });

  test("Crop in the selection bar; a pinch zooms the draft; Cancel restores", async ({ page }) => {
    await open(page, layers());
    const at = (await probe(page)).layerCentres.pic;
    await page.touchscreen.tap(...at);
    await expect.poll(async () => (await probe(page)).selectedId).toBe("pic");
    await page.getByRole("button", { name: "Crop", exact: true }).tap();
    await expect(cropBar(page)).toBeVisible();

    const t = await touch(page);
    await t.pinch(at, 60, 120);
    let p = await probe(page);
    expect(p.crop!.draft.w).toBeLessThan(COVER.w * 0.8);
    expect(p.crop!.draft.h).toBeLessThan(0.8);
    // The view stayed where it was: the photo did not move on screen.
    expect(p.layerCentres.pic).toEqual(at);
    await t.drag(at, [at[0] + 30, at[1]]);
    expect((await probe(page)).crop!.draft).not.toEqual(p.crop!.draft);

    await cropBar(page).getByRole("button", { name: "Cancel" }).tap();
    await expect.poll(async () => (await probe(page)).mode).toBe("edit");
    p = await probe(page);
    expect(p.crop).toBeNull();
    expect(p.crops.pic).toEqual(COVER);
    expect(p.undoLabel).toBeNull();
    expect(p.selectedId).toBe("pic");
  });
});
