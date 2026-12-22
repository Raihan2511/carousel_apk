// Typed wrappers for the commands in docs/IPC.md. One function per command;
// argument names are the contract's (Tauri maps them to the Rust parameters).
// Commands reject with a string, which `errorMessage` passes through.

import { invoke } from "@tauri-apps/api/core";

import type {
  Aspect,
  DeviceInfo,
  ExportResult,
  GcReport,
  ImportBatch,
  ImportedAsset,
  Layer,
  OpenedProject,
  PickedFile,
  Project,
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

export const exportProject = (project: Project) => invoke<ExportResult>("export_project", { project });

/** Path to a PNG of the text layer's local box at `scale`. */
export const renderTextPreview = (layer: Layer, scale: number) =>
  invoke<string>("render_text_preview", { layer, scale });

export const saveToGallery = (files: string[]) => invoke<string[]>("save_to_gallery", { files });

export const shareSlides = (files: string[]) => invoke<null>("share_slides", { files });

export const gcSweep = () => invoke<GcReport>("gc_sweep", {});

export const deviceInfo = () => invoke<DeviceInfo>("device_info", {});

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}
