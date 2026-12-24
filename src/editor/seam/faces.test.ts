// Seam Safe for faces: the photos are looked at once, the issue and its fix
// are the core's (real, through wasm), and drafts are framed around faces.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Aspect, FaceBox, Layer, Project } from "../../core/types";
import { backend, emptyProject, fakeTauriCore } from "../../test/fakeBackend";

vi.mock("@tauri-apps/api/core", () => fakeTauriCore);
vi.mock("../../export/actions", () => ({ exportAndShow: vi.fn(async () => {}) }));

beforeEach(() => backend.reset());

const id = (n: number) => n.toString(16).padStart(64, "0");
/** In the middle of the photo, a tenth of its width. */
const FACE: FaceBox = { x: 0.45, y: 0.3, w: 0.1, h: 0.25 };

/** A square box showing the middle of a 2000 × 1000 photo. */
function photo(layerId: string, asset: string, cx: number, over: Partial<Layer> = {}): Layer {
  return {
    id: layerId,
    kind: { type: "image", asset, srcWidth: 2000, srcHeight: 1000, crop: { x: 0.25, y: 0, w: 0.5, h: 1 }, adjust: null },
    transform: { cx, cy: 675, width: 800, height: 800, rotationDeg: 0, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
    locked: false,
    hidden: false,
    frame: null,
    ...over,
  };
}
const withLayers = (...layers: Layer[]): Project => ({ ...emptyProject("p"), layers });

async function load() {
  vi.resetModules();
  const geometry = await import("../../core/geometry");
  geometry.initGeometrySync(
    readFileSync(fileURLToPath(new URL("../../wasm/pkg/carousel_wasm_bg.wasm", import.meta.url))),
  );
  const store = await import("../store");
  const faces = await import("./faces");
  const seam = await import("./seamSafe");
  const { exportAndShow } = await import("../../export/actions");
  vi.mocked(exportAndShow).mockClear();
  return { faces, seam, s: () => store.useEditor.getState(), exportAndShow: vi.mocked(exportAndShow) };
}

describe("looking for faces", () => {
  it("asks once per photo, two at a time, and survives a failure", async () => {
    const { faces } = await load();
    let now = 0;
    let most = 0;
    const asked: string[] = [];
    backend.handlers.find_faces = async ({ asset }) => {
      asked.push(asset as string);
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 2));
      now--;
      if (asset === id(2)) throw "unreadable";
      return [FACE];
    };
    const all = [1, 2, 3, 4, 5].map(id);
    await Promise.all([faces.facesSettled(all), faces.facesSettled(all)]);
    expect(asked.sort()).toEqual(all);
    expect(most).toBe(2);
    await faces.facesSettled(all);
    expect(asked.length).toBe(5);
  });

  it("does not wait for ever", async () => {
    const { faces } = await load();
    backend.handlers.find_faces = () => new Promise(() => undefined);
    await faces.facesSettled([id(1)], 5);
    expect(faces.faceIssuesOf(withLayers(photo("a", id(1), 1080)))).toEqual([]);
  });
});

describe("a face on a seam", () => {
  it("is asked about at export; Fix all shifts the photo as one step, then exports", async () => {
    const { seam, s, exportAndShow } = await load();
    backend.handlers.find_faces = () => [FACE];
    s().loadProject(withLayers(photo("a", id(1), 1080), photo("clear", id(1), 500)));
    await seam.exportWithSeamCheck();
    expect(seam.useSeamSafeSheet.getState().open).toBe(true);
    expect(seam.seamIssuesOf(s().project).map((i) => i.layerId)).toEqual(["a"]);
    const before = s().project!.layers[0];
    await seam.fixAllAndExport();
    const after = s().project!.layers[0];
    expect(after.transform).toEqual(before.transform);
    expect(after.kind).not.toEqual(before.kind);
    expect(seam.seamIssuesOf(s().project)).toEqual([]);
    expect(exportAndShow).toHaveBeenCalledOnce();
    s().undo();
    expect(s().project!.layers[0].kind).toEqual(before.kind);
  });

  it("is fixed from its badge, named for a face; a locked photo has no fix", async () => {
    const { faces, seam, s } = await load();
    backend.handlers.find_faces = () => [FACE];
    s().loadProject(withLayers(photo("a", id(1), 1080), photo("locked", id(1), 2160, { locked: true })));
    await faces.facesSettled([id(1)]);
    expect(seam.seamIssuesOf(s().project).map((i) => [i.layerId, i.fix !== null])).toEqual([
      ["a", true],
      ["locked", false],
    ]);
    s().select("a");
    seam.moveSelectedOffSeam();
    expect(s().undoLabel).toBe("Move face off seam");
    expect(seam.seamIssuesOf(s().project).map((i) => i.layerId)).toEqual(["locked"]);
  });
});

describe("templates and photo dumps", () => {
  // One face each, at different places.
  const PLACES: FaceBox[] = [
    { x: 0.42, y: 0.25, w: 0.12, h: 0.18 },
    { x: 0.12, y: 0.1, w: 0.14, h: 0.2 },
    { x: 0.7, y: 0.3, w: 0.13, h: 0.18 },
  ];

  it("cut far fewer faces once framed, and keep every box where it was", async () => {
    const { faces } = await load();
    const { TEMPLATES } = await import("../../templates/catalog");
    const { buildTemplate, photoSlots } = await import("../../templates/build");
    const { dumpVariants } = await import("../../templates/dumpLayouts");
    const { asset } = await import("../../test/fakeBackend");
    backend.handlers.find_faces = ({ asset: a }) => [PLACES[parseInt(a as string, 16) % PLACES.length]];
    const photos = Array.from({ length: 12 }, (_, i) => ({
      ...asset(i + 1),
      ...(i % 3 === 1 ? { width: 3000, height: 4000 } : {}),
    }));
    await faces.facesSettled(photos.map((p) => p.asset));

    let before = 0;
    let after = 0;
    let unfixable = 0;
    const drafts: Project[] = [];
    for (const aspect of ["portrait3x4", "square"] as Aspect[]) {
      for (const t of TEMPLATES) drafts.push(buildTemplate(t, aspect, photos.slice(0, photoSlots(t))));
      for (const n of [6, 12]) drafts.push(...dumpVariants(photos.slice(0, n), aspect, 0).map((v) => v.project));
    }
    for (const draft of drafts) {
      const framed = faces.withFacesFramed(draft);
      expect(framed.layers.map((l) => l.transform)).toEqual(draft.layers.map((l) => l.transform));
      for (const l of framed.layers) {
        if (l.kind.type !== "image") continue;
        const { x, y, w, h } = l.kind.crop;
        expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
        expect(Math.max(x + w, y + h)).toBeLessThanOrEqual(1 + 1e-9);
      }
      before += faces.faceIssuesOf(draft).length;
      const left = faces.faceIssuesOf(framed);
      after += left.length;
      unfixable += left.filter((i) => !i.fix).length;
    }
    console.info(`faces on a cut in ${drafts.length} layouts: ${before} before, ${after} after (${unfixable} without a fix)`);
    expect(before).toBeGreaterThan(20);
    expect(after).toBeLessThan(before / 4);
  });
});
