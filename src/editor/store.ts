// Editor state for the Phase 0 spike. Edits bump `editSeq`, which is what the
// autosave watches; loading a project does not.

import { create } from "zustand";

import type { DeviceInfo, ExportResult, ImportedAsset, Layer, Project, Transform } from "../core/types";

export interface EditorState {
  project: Project | null;
  /** Increments on every user edit (drives autosave). */
  editSeq: number;
  selectedId: string | null;
  importLog: ImportedAsset[];
  importBatchMs: number | null;
  exportResult: ExportResult | null;
  galleryUris: string[] | null;
  /** Short status line, e.g. "Importing…". */
  busy: string | null;
  banner: string | null;
  error: string | null;
  lastSaveMs: number | null;
  device: DeviceInfo | null;

  loadProject(project: Project): void;
  select(id: string | null): void;
  setTransforms(updates: Map<string, Transform>): void;
  addLayers(layers: Layer[]): void;
  patch(p: Partial<Omit<EditorState, "project" | "editSeq">>): void;
}

/**
 * Any edit makes the last export out of date: forget it, so Save and Share
 * can only ever send what the canvas shows (review finding #3).
 */
const STALE_EXPORT = { exportResult: null, galleryUris: null } as const;

export const useEditor = create<EditorState>()((set) => ({
  project: null,
  editSeq: 0,
  selectedId: null,
  importLog: [],
  importBatchMs: null,
  exportResult: null,
  galleryUris: null,
  busy: null,
  banner: null,
  error: null,
  lastSaveMs: null,
  device: null,

  loadProject: (project) => set({ project, selectedId: null, exportResult: null, galleryUris: null }),

  select: (selectedId) => set({ selectedId }),

  setTransforms: (updates) =>
    set((s) => {
      if (!s.project) return {};
      const layers = s.project.layers.map((l) => {
        const t = updates.get(l.id);
        return t ? { ...l, transform: t } : l;
      });
      return { project: { ...s.project, layers }, editSeq: s.editSeq + 1, ...STALE_EXPORT };
    }),

  addLayers: (added) =>
    set((s) =>
      s.project
        ? { project: { ...s.project, layers: [...s.project.layers, ...added] }, editSeq: s.editSeq + 1, ...STALE_EXPORT }
        : {},
    ),

  patch: (p) => set(p),
}));

// ---- rAF-batched transform updates (gestures) --------------------------------

const pending = new Map<string, Transform>();
let frame = 0;

/** Queue a transform; all queued updates land in the store once per frame. */
export function scheduleTransform(id: string, t: Transform) {
  pending.set(id, t);
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const batch = new Map(pending);
    pending.clear();
    useEditor.getState().setTransforms(batch);
  });
}

export function newLayerId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
