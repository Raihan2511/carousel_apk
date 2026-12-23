// T3 preview/export parity (plan §8, P0-12).
// For each fixture project: render the slides in carousel-core (lane A1's
// `render_fixture` example) and in Konva (parity.html, the editor's drawing
// code), then compare with the §8 limits in src/parity-tests/compare.ts.

import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

import type { Project } from "../src/core/types";
import { compareRenders, type RgbaImage, TILE_SIZE } from "../src/parity-tests/compare";
import type { ParityInput } from "../src/parity-tests/protocol";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = path.join(ROOT, "crates/carousel-core/tests/fixtures");
const PROJECTS = path.join(FIXTURES, "projects");
const IMAGES = path.join(FIXTURES, "images");

const fixtureFiles = existsSync(PROJECTS)
  ? readdirSync(PROJECTS)
      .filter((f) => f.endsWith(".json"))
      .sort()
  : [];

const pngDataUrl = (file: string) => `data:image/png;base64,${readFileSync(file).toString("base64")}`;

function readPng(buf: Buffer): RgbaImage {
  const png = PNG.sync.read(buf);
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
}

function renderInCore(projectFile: string, outDir: string) {
  execFileSync(
    "cargo",
    ["run", "-q", "-p", "carousel-core", "--example", "render_fixture", "--", projectFile, IMAGES, outDir],
    {
      cwd: ROOT,
      stdio: "inherit",
      // Homebrew's rustup keeps cargo off the default PATH (same as build-wasm.sh).
      env: {
        ...process.env,
        PATH: `${process.env.HOME}/.cargo/bin:/opt/homebrew/opt/rustup/bin:${process.env.PATH}`,
      },
    },
  );
}

if (fixtureFiles.length === 0) {
  test("T3 parity", () => {
    test.skip(
      true,
      `No fixture projects in ${path.relative(ROOT, PROJECTS)}/*.json yet (lane A1 generates them, ` +
        `with the render_fixture example). Comparison logic is covered by src/parity-tests/compare.test.ts.`,
    );
  });
}

for (const file of fixtureFiles) {
  test(`T3 parity: ${file}`, async ({ page }, info) => {
    const projectFile = path.join(PROJECTS, file);
    const project = JSON.parse(readFileSync(projectFile, "utf8")) as Project;
    const coreDir = info.outputPath("core");
    renderInCore(projectFile, coreDir);

    // Whatever the core wrote for a layer, the page draws instead of drawing it itself.
    const coreFile = (name: string) => {
      const at = path.join(coreDir, name);
      return existsSync(at) ? pngDataUrl(at) : undefined;
    };
    const rasters: Record<string, string> = {};
    const adjusted: Record<string, string> = {};
    const input: ParityInput = { project, images: {}, texts: {}, rasters, adjusted };
    for (const l of project.layers) {
      const text = coreFile(`text_${l.id}.png`);
      const raster = coreFile(`layer_${l.id}.png`);
      const derived = coreFile(`image_${l.id}.png`);
      if (l.kind.type === "image") input.images[l.kind.asset] = pngDataUrl(path.join(IMAGES, `${l.kind.asset}.png`));
      if (text) input.texts[l.id] = text;
      if (raster) rasters[l.id] = raster;
      if (derived) adjusted[l.id] = derived;
    }

    page.on("console", (m) => {
      if (m.type() === "error") console.error(`[parity page] ${m.text()}`);
    });
    await page.goto("/parity.html");
    await page.waitForFunction(() => window.parityReady === true);
    const slides = await page.evaluate((arg) => window.parityRender!(arg), input);
    expect(slides).toHaveLength(project.slideCount);

    const failures: string[] = [];
    for (let i = 0; i < slides.length; i++) {
      const name = `slide_${String(i + 1).padStart(2, "0")}`;
      const previewPng = Buffer.from(slides[i].split(",")[1], "base64");
      writeFileSync(info.outputPath(`${name}_konva.png`), previewPng);
      const core = readPng(readFileSync(path.join(coreDir, `${name}.png`)));
      const report = compareRenders(core, readPng(previewPng));
      await info.attach(`${name}_report.json`, { body: JSON.stringify(report, null, 2), contentType: "application/json" });
      const mae = report.meanAbsError.map((e) => e.toFixed(3)).join("/");
      console.log(
        `${file} ${name}: markers ${report.markers.length}, flat px ${report.flatPixels}, MAE ${mae}, ` +
          `worst ${TILE_SIZE}px tile ${report.worstTile.meanAbsError.toFixed(2)} at (${report.worstTile.x}, ${report.worstTile.y}) ` +
          `→ ${report.pass ? "pass" : "FAIL"}`,
      );
      failures.push(...report.reasons.map((r) => `${name}: ${r}`));
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });
}
