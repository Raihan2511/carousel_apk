// What the editor's buttons do: add photos, the stress test and text, and the
// selection bar's delete, duplicate and restack. Each is one undoable step.
// Project-level flows live in src/app/session.ts, export, save and share in
// src/export/actions.ts.

import { run } from "../app/run";
import { worldSize } from "../core/geometry";
import * as ipc from "../core/ipc";
import type { ImportFailure, Layer } from "../core/types";
import {
  duplicateLayer,
  imageLayer,
  placePhotos,
  removeLayer,
  restackLayer,
  type RestackDirection,
  slideSize,
} from "./layerOps";
import type { PreviewSources } from "./previewSources";
import { newLayerId, useEditor } from "./store";

const PICK_MAX = 20;
const STRESS_LAYERS = 15;

const state = () => useEditor.getState();

/**
 * What the user reads when some photos of a pick fail: how many, in plain
 * words. The picker's copy names and the core's error text mean nothing to
 * them; those go to the log.
 */
export function importFailureMessage(failed: number, picked: number): string {
  return picked === 1 ? "The photo couldn't be added." : `${failed} of ${picked} photos couldn't be added.`;
}

function logImportFailures(failed: ImportFailure[]) {
  console.error("CarouselStudio import failed", failed);
}

/**
 * Pick photos and add one layer per photo, filling slides left to right from
 * `startSlide` (the editor passes the slide on screen; default: the slide
 * after the last layer's, as in Phase 0). The whole pick is one undo step.
 */
export function importPhotos(sources: PreviewSources, startSlide?: number) {
  return run("Picking…", async () => {
    const projectId = state().project?.id;
    const picked = await ipc.pickImages(PICK_MAX);
    if (picked.length === 0) return;
    state().patch({ busy: `Importing ${picked.length}…` });
    const t0 = performance.now();
    const { imported: assets, failed } = await ipc.importFiles(picked.map((f) => f.path));
    const batchMs = Math.round(performance.now() - t0);
    // Good photos are added even when others in the same pick fail.
    if (failed.length > 0) {
      logImportFailures(failed);
      state().patch({ error: importFailureMessage(failed.length, picked.length) });
    }
    sources.registerAssets(assets);
    state().patch({ importLog: [...state().importLog, ...assets], importBatchMs: batchMs });
    // Another project opened while the picker was up: these photos were not for it.
    if (!projectId || state().project?.id !== projectId) return;
    state().applyEdit(assets.length === 1 ? "Add photo" : `Add ${assets.length} photos`, (p) =>
      placePhotos(p, assets, startSlide ?? p.layers.length),
    );
  });
}

/** "photo", "text" or "shape": the noun in a step's name. */
function noun(layer: Layer): string {
  return layer.kind.type === "image" ? "photo" : layer.kind.type;
}

function selectedLayer(): Layer | null {
  const { project, selectedId } = state();
  return project?.layers.find((l) => l.id === selectedId) ?? null;
}

/** Delete the selected layer; nothing is selected afterwards. */
export function deleteSelected() {
  const layer = selectedLayer();
  if (!layer) return;
  state().applyEdit(`Delete ${noun(layer)}`, (p) => removeLayer(p, layer.id));
  state().select(null);
}

/** Copy the selected layer just above itself, offset a little, and select the copy. */
export function duplicateSelected() {
  const layer = selectedLayer();
  if (!layer) return;
  const copyId = newLayerId();
  state().applyEdit(`Duplicate ${noun(layer)}`, (p) => duplicateLayer(p, layer.id, copyId));
  // During a gesture the edit waits for its end; select the copy only once it exists.
  if (state().project?.layers.some((l) => l.id === copyId)) state().select(copyId);
}

/** One step up ("forward") or down the stack; at the end of it, nothing (and no undo step). */
export function restackSelected(dir: RestackDirection) {
  const layer = selectedLayer();
  if (!layer) return;
  const label = dir === "forward" ? `Bring ${noun(layer)} forward` : `Send ${noun(layer)} backward`;
  state().applyEdit(label, (p) => restackLayer(p, layer.id, dir));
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
  state().addLayers(layers, "Stress test");
}

/** A text layer straddling the first seam, to exercise `render_text_preview`. */
export function addText() {
  const project = state().project;
  if (!project) return;
  const [sw, sh] = slideSize(project);
  state().addLayers(
    [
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
          weight: 400,
          outline: null,
          shadow: null,
        },
        transform: { cx: sw, cy: sh * 0.8, width: sw * 0.9, height: 240, rotationDeg: 0, flipX: false, flipY: false },
        opacity: 1,
        blend: "normal",
        mask: null,
        locked: false,
        hidden: false,
      },
    ],
    "Add text",
  );
}
