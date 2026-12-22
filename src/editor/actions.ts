// What the top-bar buttons do. Each runs one IPC flow from docs/IPC.md and
// reports progress and errors through the store.

import { worldSize } from "../core/geometry";
import * as ipc from "../core/ipc";
import { type Aspect, CROP_FULL, type ImportedAsset, type Layer, type Project } from "../core/types";
import { closeSession, flushAutosave, markSaved, openSession } from "./autosave";
import type { PreviewSources } from "./previewSources";
import { newLayerId, useEditor } from "./store";

const PICK_MAX = 20;
const STRESS_LAYERS = 15;

const state = () => useEditor.getState();

async function run(busy: string, job: () => Promise<void>) {
  state().patch({ busy, error: null });
  try {
    await job();
  } catch (e) {
    state().patch({ error: ipc.errorMessage(e) });
  } finally {
    state().patch({ busy: null });
  }
}

function slideSize(project: Project): [number, number] {
  const [w, h] = worldSize({ ...project, layers: [] });
  return [w / project.slideCount, h];
}

function imageLayer(asset: string, srcW: number, srcH: number, cx: number, cy: number, maxW: number, maxH: number, rot = 0): Layer {
  const fit = Math.min(maxW / srcW, maxH / srcH);
  return {
    id: newLayerId(),
    kind: { type: "image", asset, srcWidth: srcW, srcHeight: srcH, crop: { ...CROP_FULL } },
    transform: { cx, cy, width: srcW * fit, height: srcH * fit, rotationDeg: rot, flipX: false, flipY: false },
    opacity: 1,
    blend: "normal",
    mask: null,
  };
}

let started = false;

/**
 * Open the newest project (or make one). Runs once per page load, even though
 * React StrictMode mounts effects twice in development.
 */
export function startup(sources: PreviewSources) {
  if (started) return Promise.resolve();
  started = true;
  return run("Starting…", async () => {
    const [gc, device] = await Promise.all([
      ipc.gcSweep(),
      ipc.deviceInfo().catch(() => null),
    ]);
    console.info("CarouselStudio gc", gc);
    state().patch({ device });
    const ids = await ipc.listProjects();
    if (ids.length > 0) {
      const opened = await ipc.openProject(ids[0]);
      // Resolve proxies from the core, not from what this WebView remembers.
      const assetIds = [
        ...new Set(opened.project.layers.flatMap((l) => (l.kind.type === "image" ? [l.kind.asset] : []))),
      ];
      if (assetIds.length > 0) sources.registerAssets(await ipc.proxyInfo(assetIds));
      state().loadProject(opened.project);
      if (opened.recovery) {
        state().patch({
          banner:
            opened.recovery.kind === "fromBackup"
              ? `Restored your last edit from the backup (damaged file kept as ${opened.recovery.keptAs})`
              : "Restored your last edit",
        });
      }
    } else {
      const p = await ipc.newProject("portrait4x5", 3);
      await ipc.openProject(p.id);
      state().loadProject(p);
    }
    markSaved();
  });
}

export function newProject(slideCount = 3, aspect: Aspect = "portrait4x5") {
  return run("Creating…", async () => {
    const old = state().project?.id;
    // Rejects if the current edits cannot be saved: then the current project
    // stays open and nothing is replaced (review finding #1).
    await flushAutosave();
    if (old) await closeSession(old);
    const p = await ipc.newProject(aspect, slideCount);
    await openSession(p.id);
    state().loadProject(p);
    state().patch({ banner: null, importLog: [], importBatchMs: null });
    markSaved();
  });
}

export function importPhotos(sources: PreviewSources) {
  return run("Picking…", async () => {
    const picked = await ipc.pickImages(PICK_MAX);
    if (picked.length === 0) return;
    state().patch({ busy: `Importing ${picked.length}…` });
    const t0 = performance.now();
    const { imported: assets, failed } = await ipc.importFiles(picked.map((f) => f.path));
    const batchMs = Math.round(performance.now() - t0);
    // Good photos are added even when others in the same pick fail.
    if (failed.length > 0) {
      const names = failed.map((f) => f.name || `photo ${f.index + 1}`).join(", ");
      state().patch({
        error: `${failed.length} of ${picked.length} photos could not be imported (${names}): ${failed[0].error}`,
      });
    }
    sources.registerAssets(assets);
    state().patch({ importLog: [...state().importLog, ...assets], importBatchMs: batchMs });
    const project = state().project;
    if (!project) return;
    // One layer per photo, filling slides left to right.
    const [sw, sh] = slideSize(project);
    const first = project.layers.length;
    state().addLayers(
      assets.map((a: ImportedAsset, i) => {
        const slide = (first + i) % project.slideCount;
        return imageLayer(a.asset, a.width, a.height, (slide + 0.5) * sw, sh / 2, sw * 0.8, sh * 0.8);
      }),
    );
  });
}

/** P0-7: 15 image layers spread across the world, some crossing seams. */
export function stress(sources: PreviewSources) {
  const project = state().project;
  const known = sources.knownAssets();
  if (!project) return;
  if (known.length === 0) {
    state().patch({ error: "Import photos first: the stress test reuses them." });
    return;
  }
  const [worldW, worldH] = worldSize({ ...project, layers: [] });
  const [sw] = slideSize(project);
  const layers: Layer[] = [];
  for (let k = 0; k < STRESS_LAYERS; k++) {
    const [asset, rec] = known[k % known.length];
    const cx = ((k + 0.5) / STRESS_LAYERS) * worldW;
    const cy = worldH * (0.25 + (0.5 * ((k * 7) % 5)) / 4);
    layers.push(imageLayer(asset, rec.width, rec.height, cx, cy, sw * 0.55, worldH * 0.45, ((k * 23) % 40) - 20));
  }
  state().addLayers(layers);
}

/** A text layer straddling the first seam, to exercise `render_text_preview`. */
export function addText() {
  const project = state().project;
  if (!project) return;
  const [sw, sh] = slideSize(project);
  state().addLayers([
    {
      id: newLayerId(),
      kind: {
        type: "text",
        text: "Seamless",
        font: "Inter",
        fontSize: 160,
        lineHeight: 1.2,
        color: { r: 20, g: 20, b: 20, a: 255 },
        align: "center",
      },
      transform: { cx: sw, cy: sh * 0.8, width: sw * 0.9, height: 240, rotationDeg: 0, flipX: false, flipY: false },
      opacity: 1,
      blend: "normal",
      mask: null,
    },
  ]);
}

export function exportNow() {
  return run("Exporting…", async () => {
    if (!state().project) return;
    await flushAutosave();
    state().patch({ exportResult: null, galleryUris: null });
    // Snapshot the project and its revision together, after the save.
    const project = state().project;
    const seq = state().editSeq;
    if (!project) return;
    const result = await ipc.exportProject(project);
    // An edit made while exporting means these files no longer match the canvas.
    if (state().editSeq !== seq || state().project?.id !== project.id) {
      state().patch({ error: "The project changed while exporting. Export again to share the latest version." });
      return;
    }
    state().patch({ exportResult: result });
  });
}

export function saveToGallery() {
  return run("Saving to gallery…", async () => {
    const files = state().exportResult?.files;
    if (!files?.length) return;
    state().patch({ galleryUris: await ipc.saveToGallery(files) });
  });
}

export function share() {
  return run("Sharing…", async () => {
    const files = state().exportResult?.files;
    if (!files?.length) return;
    await ipc.shareSlides(files);
  });
}
