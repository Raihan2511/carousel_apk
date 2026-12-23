// Touch on the real editor (editor.html) in Chromium's touch emulation: what
// the unit tests of `./gestures` cannot see because it happens between the
// browser, @use-gesture and the canvas.

import { expect, type Page, test } from "@playwright/test";

import type { Layer, Project, Transform } from "../src/core/types";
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

async function open(page: Page, layers: Layer[]) {
  await page.goto("/editor.html");
  await page.waitForFunction(() => window.editorReady === true);
  await page.evaluate((p) => window.editorLoad!(p), project(layers));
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
