// Typed wrappers for the commands in docs/IPC.md. One function per command;
// argument names are the contract's (Tauri maps them to the Rust parameters).
// Commands reject with a string, which `errorMessage` passes through.

import { invoke } from "@tauri-apps/api/core";

import type {
  FaceBox,
  Aspect,
  DeviceInfo,
  ExportResult,
  FontFamily,
  GcReport,
  ImportBatch,
  ImportedAsset,
  Layer,
  OpenedProject,
  PickedFile,
  Project,
  ProjectSummary,
  ReelResult,
  TextFit,
  TextInk,
} from "./types";

export const pickImages = (max: number) => invoke<PickedFile[]>("pick_images", { max });

export const importFiles = (paths: string[]) => invoke<ImportBatch>("import_files", { paths });

/** Proxy paths/sizes for assets a project references (rebuilds cleared proxies). */
export const proxyInfo = (assets: string[]) => invoke<ImportedAsset[]>("proxy_info", { assets });

export const newProject = (aspect: Aspect, slideCount: number) =>
  invoke<Project>("new_project", { aspect, slideCount });

export const saveProject = (project: Project) => invoke<null>("save_project", { project });

export const openProject = (id: string) => invoke<OpenedProject>("open_project", { id });

export const closeProject = (id: string) => invoke<null>("close_project", { id });

export const listProjects = () => invoke<string[]>("list_projects", {});

/** Newest first. Never writes: a damaged project is listed with `damaged: true`. */
export const listProjectSummaries = () => invoke<ProjectSummary[]>("list_project_summaries", {});

/** `name` is trimmed; 1..=`MAX_NAME_CHARS` characters, no control characters. */
export const renameProject = (id: string, name: string) => invoke<ProjectSummary>("rename_project", { id, name });

/** A copy under a new id; the assets are shared. */
export const duplicateProject = (id: string) => invoke<ProjectSummary>("duplicate_project", { id });

/** Also removes its thumbnails. Unused assets are left to the startup gc. */
export const deleteProject = (id: string) => invoke<null>("delete_project", { id });

/** Path of a cached JPEG of slide 1 (made on first request). */
export const projectThumbnail = (id: string) => invoke<string>("project_thumbnail", { id });

export const exportProject = (project: Project) => invoke<ExportResult>("export_project", { project });

/** A panning 9:16 MP4 of exported slides (Android only). Rejects with "cancelled" after `cancelReel`. */
export const makeReel = (files: string[], seconds: number) => invoke<ReelResult>("make_reel", { files, seconds });

/** How much of the reel being made is done, 0 to 1. */
export const reelProgress = () => invoke<number>("reel_progress", {});

export const cancelReel = () => invoke<null>("cancel_reel", {});

/** Path to a PNG of the text layer's local box at `scale`. Same as `renderLayerPreview` for text. */
export const renderTextPreview = (layer: Layer, scale: number) =>
  invoke<string>("render_text_preview", { layer, scale });

/**
 * Path to a PNG of a core-drawn layer's local box (text, sticker or fill) at
 * `scale` (1 = export size): `<cache>/text/<h>.png` for text,
 * `<cache>/previews/<h>.png` otherwise. Rejects past 32 MP, like text.
 */
export const renderLayerPreview = (layer: Layer, scale: number) =>
  invoke<string>("render_layer_preview", { layer, scale });

/**
 * Path to a JPEG of an image layer's photo with its `adjust` (filter, blur),
 * made from the proxy: long edge min(`longEdge`, proxy's), or the blur size
 * when blurred. Drawn like the proxy; the layer's transform plays no part.
 */
export const renderImagePreview = (layer: Layer, longEdge: number) =>
  invoke<string>("render_image_preview", { layer, longEdge });

/** Where a text layer's ink is, per line, in local box px (Seam Safe on ink). */
export const measureText = (layer: Layer) => invoke<TextInk>("measure_text", { layer });

/** The faces in a stored photo, found on the device and remembered. */
export const findFaces = (asset: string) => invoke<FaceBox[]>("find_faces", { asset });

/** The bundled font families, sorted by family, with the weights each ships. */
export const listFonts = () => invoke<FontFamily[]>("list_fonts", {});

/**
 * The box `layer`'s text needs: wraps at max(its width, `minWrapWidth`),
 * then shrinks to the longest line. World px; TS never measures text.
 */
export const fitTextBox = (layer: Layer, minWrapWidth: number) =>
  invoke<TextFit>("fit_text_box", { layer, minWrapWidth });

export const saveToGallery = (files: string[]) => invoke<string[]>("save_to_gallery", { files });

export const shareSlides = (files: string[]) => invoke<null>("share_slides", { files });

export const gcSweep = () => invoke<GcReport>("gc_sweep", {});

export const deviceInfo = () => invoke<DeviceInfo>("device_info", {});

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}
