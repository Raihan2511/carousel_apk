// What the editor's buttons do: add photos, the stress test and text, the
// selection bar's delete and duplicate, and what the Slice D sheets call to
// change the project (collage, sticker, background, a layer's style). Each is
// one undoable step. (Moving a layer up or down the stack lives in the Layers
// sheet: layers/layersTool.ts.)
// Project-level flows live in src/app/session.ts, export, save and share in
// src/export/actions.ts.

import { run } from "../app/run";
import { worldSize } from "../core/geometry";
import * as ipc from "../core/ipc";
import type { ImportedAsset, ImportFailure, Layer, Rgba8, StickerInfo } from "../core/types";
import {
  type BackgroundKind,
  duplicateLayer,
  imageLayer,
  layerNoun,
  newStickerLayer,
  placePhotos,
  removeBackgroundLayer,
  removeLayer,
  slideSize,
  solidBackground,
  updateLayer,
  upsertBackgroundLayer,
} from "./layerOps";
import type { PreviewSources } from "./previewSources";
import { newLayerId, useEditor } from "./store";
import { useView } from "./view";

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
 * Pick up to `max` photos and import them, registered with `sources`. Good
 * photos come back even when others in the same pick fail; the failures are
 * logged and the error line says how many. Runs inside a `run` flow.
 */
async function pickAndImport(sources: PreviewSources, max: number): Promise<ImportedAsset[]> {
  const picked = await ipc.pickImages(max);
  if (picked.length === 0) return [];
  state().patch({ busy: `Importing ${picked.length}…` });
  const t0 = performance.now();
  const { imported: assets, failed } = await ipc.importFiles(picked.map((f) => f.path));
  const batchMs = Math.round(performance.now() - t0);
  if (failed.length > 0) {
    logImportFailures(failed);
    state().patch({ error: importFailureMessage(failed.length, picked.length) });
  }
  sources.registerAssets(assets);
  state().patch({ importLog: [...state().importLog, ...assets], importBatchMs: batchMs });
  return assets;
}

/**
 * Pick photos and add one layer per photo, filling slides left to right from
 * `startSlide` (the editor passes the slide on screen; default: the slide
 * after the last layer's, as in Phase 0). The whole pick is one undo step.
 */
export function importPhotos(sources: PreviewSources, startSlide?: number) {
  return run("Picking…", async () => {
    const projectId = state().project?.id;
    const assets = await pickAndImport(sources, PICK_MAX);
    // Another project opened while the picker was up: these photos were not for it.
    if (!projectId || state().project?.id !== projectId) return;
    state().applyEdit(assets.length === 1 ? "Add photo" : `Add ${assets.length} photos`, (p) =>
      placePhotos(p, assets, startSlide ?? p.layers.length),
    );
  });
}

/**
 * Pick up to `max` photos and import them, adding nothing: the Layout and
 * Background sheets place them themselves. Shows "Picking…" / "Importing N…"
 * meanwhile, as `importPhotos` does, and reports failures the same way.
 * Resolves to the photos imported, in pick order (the bad ones left out);
 * `[]` if the pick was cancelled or failed, or another project opened
 * meanwhile. Never rejects.
 */
export async function importAssets(sources: PreviewSources, max: number): Promise<ImportedAsset[]> {
  let imported: ImportedAsset[] = [];
  await run("Picking…", async () => {
    const projectId = state().project?.id;
    const assets = await pickAndImport(sources, max);
    if (projectId && state().project?.id === projectId) imported = assets;
  });
  return imported;
}

/**
 * `importAssets` with no project open (Templates, Photo dump): the photos
 * chosen, in pick order; `[]` if cancelled or failed. Never rejects. Photos
 * that end up in no project are removed by the next start's gc.
 */
export async function pickPhotos(sources: PreviewSources, max: number): Promise<ImportedAsset[]> {
  let imported: ImportedAsset[] = [];
  await run("Picking…", async () => {
    imported = await pickAndImport(sources, max);
  });
  return imported;
}

function selectedLayer(): Layer | null {
  const { project, selectedId } = state();
  return project?.layers.find((l) => l.id === selectedId) ?? null;
}

/** Delete the selected layer; nothing is selected afterwards. */
export function deleteSelected() {
  const layer = selectedLayer();
  if (!layer) return;
  state().applyEdit(`Delete ${layerNoun(layer)}`, (p) => removeLayer(p, layer.id));
  state().select(null);
}

/** Copy the selected layer just above itself, offset a little, and select the copy. */
export function duplicateSelected() {
  const layer = selectedLayer();
  if (!layer) return;
  const copyId = newLayerId();
  state().applyEdit(`Duplicate ${layerNoun(layer)}`, (p) => duplicateLayer(p, layer.id, copyId));
  // During a gesture the edit waits for its end; select the copy only once it exists.
  if (state().project?.layers.some((l) => l.id === copyId)) state().select(copyId);
}

// ---- the Slice D sheets ----------------------------------------------------------

/**
 * One step `label` replacing layer `id` with `fn(layer)` (the layerOps
 * helpers: `l => setMask(l, m)`, `setFrame`, `setAdjust`, `setTint`…). Unknown
 * id, or `fn` returned the layer itself: no step.
 */
export function editLayer(id: string, label: string, fn: (l: Layer) => Layer): void {
  state().applyEdit(label, (p) => updateLayer(p, id, fn));
}

/** Add a collage's layers (`newImageLayer`, bottom cell first) on top of the stack: one step "Add collage". */
export function addCollage(layers: readonly Layer[]): void {
  if (layers.length === 0) return;
  state().applyEdit("Add collage", (p) => ({ ...p, layers: [...p.layers, ...layers] }));
}

/**
 * Add sticker `info` (tinted `tint`) in the middle of the slide on screen, at
 * its catalogue aspect: one step "Add sticker". Selects it, ready to move.
 * Returns its id; null without a project.
 */
export function addSticker(info: StickerInfo, tint: Rgba8 | null = null): string | null {
  const project = state().project;
  if (!project) return null;
  const [sw, sh] = slideSize(project);
  const slide = Math.min(project.slideCount - 1, Math.max(0, useView.getState().currentSlide));
  const layer = newStickerLayer(info, [(slide + 0.5) * sw, sh / 2], sw, tint);
  state().applyEdit("Add sticker", (p) => ({ ...p, layers: [...p.layers, layer] }));
  // During a gesture the edit waits for its end; select it only once it exists.
  if (state().project?.layers.some((l) => l.id === layer.id)) state().select(layer.id);
  return layer.id;
}

/** Make `kind` (a fill, or a blurred photo) the background layer: one step "Set background". */
export function setBackground(kind: BackgroundKind): void {
  state().applyEdit("Set background", (p) => upsertBackgroundLayer(p, kind));
}

/** A solid colour background: `project.background`, and no background layer. One step "Set background". */
export function setSolidBackground(color: Rgba8): void {
  state().applyEdit("Set background", (p) => solidBackground(p, color));
}

/** Remove the background layer, so the solid colour shows: one step "Remove background". */
export function removeBackground(): void {
  state().applyEdit("Remove background", removeBackgroundLayer);
}

// ---- dev panel ------------------------------------------------------------------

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
        frame: null,
      },
    ],
    "Add text",
  );
}
