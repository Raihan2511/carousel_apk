// Editor state. Edits bump `editSeq`, which is what the autosave watches;
// loading a project does not.
//
// Undo (plan D2): `applyEdit` makes one named history step per call. A
// gesture is one step too: `beginGesture` snapshots the project, the live
// frames go through `scheduleTransform` → `setTransforms` and make no steps,
// and `endGesture(label)` records the whole gesture as one. Frames that are
// not transforms (typing into a text layer) go through `liveEdit`. History is
// kept per project id while the app is open.
//
// Crop mode (Slice D): `setMode("crop", id)` takes the canvas over for one
// photo. The crop being dragged is a draft held here (`crop.draft`), drawn by
// the canvas and recorded only by `commitCrop`, as one step "Crop photo";
// leaving with `setMode("edit")` drops it. Undo and redo wait meanwhile.
// The tool sheets (layout, style, background, stickers) open through
// `openSheet`: one at a time, never in crop mode.

import { create } from "zustand";

import type { CropRect, DeviceInfo, ExportResult, ImportedAsset, Layer, Project, Transform } from "../core/types";
import { emptyHistory, type History, record, redoStep, undoStep } from "./history";

/** "edit": the toolbar and selection bar; "crop": the crop bar, gestures move the crop of `crop.layerId`. */
export type EditorMode = "edit" | "crop";

/** A crop-mode session. */
export interface CropSession {
  /** The image layer being cropped (selected). */
  layerId: string;
  /** Its crop when crop mode began. */
  before: CropRect;
  /** The crop as dragged so far: the canvas draws the layer with it; `commitCrop` records it. */
  draft: CropRect;
}

/** The Slice D tool sheets, mounted by EditorScreen. */
export type ToolSheet = "layout" | "style" | "background" | "stickers";

/** The open tool sheet, and the layer it was opened for (null: from the toolbar). */
export interface OpenSheet {
  kind: ToolSheet;
  layerId: string | null;
}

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
  canUndo: boolean;
  canRedo: boolean;
  /** Name of the step Undo would take back, e.g. "Move photo". */
  undoLabel: string | null;
  redoLabel: string | null;
  /** Between `beginGesture` and `endGesture`/`cancelGesture`; undo and redo wait. */
  gestureActive: boolean;
  mode: EditorMode;
  /** Set exactly while `mode` is "crop". */
  crop: CropSession | null;
  sheet: OpenSheet | null;

  loadProject(project: Project): void;
  /** Close the editor's project (its history is kept for a reopen). */
  unloadProject(): void;
  select(id: string | null): void;
  /** Live update with no history step: gesture frames, via `scheduleTransform`. */
  setTransforms(updates: Map<string, Transform>): void;
  /**
   * One undoable step. No-op if `fn` returns the same object. During a
   * gesture the edit waits until the gesture ends, then lands as its own step.
   */
  applyEdit(label: string, fn: (p: Project) => Project): void;
  /**
   * A live frame of the active gesture that is not a transform (e.g. a
   * keystroke in a text layer): no history step of its own, the gesture is
   * one. Bumps `editSeq` and forgets the export. Ignored unless a gesture is
   * active; no-op if `fn` returns the same object.
   */
  liveEdit(fn: (p: Project) => Project): void;
  addLayers(layers: Layer[], label?: string): void;
  /** A second call while a gesture is active is ignored (it joins the first). */
  beginGesture(): void;
  /** Records the gesture as one step named `label`, if it changed anything. */
  endGesture(label: string): void;
  /** Puts the project back as it was at `beginGesture`; records nothing. */
  cancelGesture(): void;
  /** Ignored while a gesture is active or in crop mode. */
  undo(): void;
  redo(): void;
  /**
   * "crop": enter crop mode for `layerId`, an unlocked, visible image layer:
   * selects it, closes any tool sheet, starts a draft at its crop. Ignored
   * without a project, during a gesture, already in crop mode, or for any
   * other layer. "edit": leave crop mode, dropping the draft (Cancel).
   */
  setMode(mode: EditorMode, layerId?: string): void;
  /** Crop mode: the draft crop (live, no step, no save). Ignored in edit mode. */
  setCropDraft(crop: CropRect): void;
  /** Crop mode: leave it, recording the draft as one step "Crop photo" (none if unchanged). */
  commitCrop(): void;
  /** Open tool sheet `kind` (closing any other), for `layerId` if given. Ignored without a project or in crop mode. */
  openSheet(kind: ToolSheet, layerId?: string | null): void;
  closeSheet(): void;
  patch(p: Partial<Omit<EditorState, "project" | "editSeq" | DerivedKey | ModeKey>>): void;
}

/** Fields the store derives itself; `patch` cannot set them. */
type DerivedKey = "canUndo" | "canRedo" | "undoLabel" | "redoLabel" | "gestureActive";
/** Set only through `setMode`, `setCropDraft`, `commitCrop`, `openSheet` and `closeSheet`. */
type ModeKey = "mode" | "crop" | "sheet";

/** Edit mode, no crop draft, no tool sheet: how a project opens and closes. */
const EDIT_MODE = { mode: "edit", crop: null, sheet: null } as const;

/**
 * Any edit makes the last export out of date: forget it, so Save and Share
 * can only ever send what the canvas shows (review finding #3).
 */
const STALE_EXPORT = { exportResult: null, galleryUris: null } as const;

// ---- history (module state: one editor per app) -----------------------------

/** History of the open project. */
let history: History = emptyHistory;
/** Closed projects: their history and the project as it was when closed. */
const closed = new Map<string, { history: History; present: Project }>();
/** The project at `beginGesture`; null when no gesture is active. */
let gestureBefore: Project | null = null;
/** `applyEdit` calls made during a gesture, applied when it ends. */
let deferred: { label: string; fn: (p: Project) => Project }[] = [];

function historyFields(h: History) {
  const undo = h.past[h.past.length - 1];
  const redo = h.future[h.future.length - 1];
  return { canUndo: !!undo, canRedo: !!redo, undoLabel: undo?.label ?? null, redoLabel: redo?.label ?? null };
}

/** Deep equality of JSON values, ignoring key order. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(rb, k) && jsonEqual(ra[k], rb[k]));
}

/** Keep the open project's history for a later reopen, and forget any gesture. */
function shelveOpenProject(project: Project | null) {
  if (project) closed.set(project.id, { history, present: project });
  history = emptyHistory;
  gestureBefore = null;
  deferred = [];
  dropScheduledTransforms();
}

/**
 * Keep the selection only if the layer still exists (undo may remove it) and
 * is not hidden (a hidden layer cannot be selected, plan B2).
 */
function keepSelection(project: Project, selectedId: string | null) {
  return selectedId && project.layers.some((l) => l.id === selectedId && !l.hidden) ? selectedId : null;
}

export const useEditor = create<EditorState>()((set, get) => ({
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
  ...historyFields(emptyHistory),
  gestureActive: false,
  ...EDIT_MODE,

  loadProject: (project) => {
    shelveOpenProject(get().project);
    // Reuse the history only if the project is exactly as it was left;
    // anything else (an edit made elsewhere, a recovery) starts afresh.
    const kept = closed.get(project.id);
    closed.delete(project.id);
    history = kept && jsonEqual(kept.present, project) ? kept.history : emptyHistory;
    set({
      project,
      selectedId: null,
      exportResult: null,
      galleryUris: null,
      ...historyFields(history),
      gestureActive: false,
      ...EDIT_MODE,
    });
  },

  unloadProject: () => {
    shelveOpenProject(get().project);
    set({
      project: null,
      selectedId: null,
      ...STALE_EXPORT,
      ...historyFields(history),
      gestureActive: false,
      ...EDIT_MODE,
    });
  },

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

  applyEdit: (label, fn) => {
    const s = get();
    if (!s.project) return;
    if (s.gestureActive) {
      deferred.push({ label, fn });
      return;
    }
    const after = fn(s.project);
    if (after === s.project) return;
    history = record(history, { label, before: s.project, after });
    set({
      project: after,
      editSeq: s.editSeq + 1,
      selectedId: keepSelection(after, s.selectedId),
      ...STALE_EXPORT,
      ...historyFields(history),
    });
  },

  liveEdit: (fn) => {
    if (!get().gestureActive) return;
    // A transform frame still waiting for rAF came first: `fn` must see it.
    flushScheduledTransforms();
    const s = get();
    if (!s.project) return;
    const after = fn(s.project);
    if (after === s.project) return;
    set({ project: after, editSeq: s.editSeq + 1, ...STALE_EXPORT });
  },

  addLayers: (added, label) =>
    get().applyEdit(label ?? (added.length === 1 ? "Add layer" : `Add ${added.length} layers`), (p) =>
      added.length > 0 ? { ...p, layers: [...p.layers, ...added] } : p,
    ),

  beginGesture: () => {
    if (get().gestureActive || !get().project) return;
    // A frame queued before the gesture belongs before it.
    flushScheduledTransforms();
    gestureBefore = get().project;
    set({ gestureActive: true });
  },

  endGesture: (label) => {
    if (!get().gestureActive) return;
    // The last frame of the gesture may still be waiting for rAF.
    flushScheduledTransforms();
    const before = gestureBefore;
    const after = get().project;
    gestureBefore = null;
    if (before && after && after !== before && !jsonEqual(before, after)) {
      history = record(history, { label, before, after });
    }
    set({ gestureActive: false, ...historyFields(history) });
    applyDeferred();
  },

  cancelGesture: () => {
    if (!get().gestureActive) return;
    dropScheduledTransforms();
    const before = gestureBefore;
    gestureBefore = null;
    set((s) =>
      before && s.project !== before
        ? // Frames may have been autosaved already: saving `before` again is the revert.
          { project: before, editSeq: s.editSeq + 1, ...STALE_EXPORT, gestureActive: false }
        : { gestureActive: false },
    );
    applyDeferred();
  },

  undo: () => {
    if (get().gestureActive || get().mode === "crop") return;
    flushScheduledTransforms();
    const step = undoStep(history);
    if (!step) return;
    history = step.history;
    set((s) => ({
      project: step.project,
      editSeq: s.editSeq + 1,
      selectedId: keepSelection(step.project, s.selectedId),
      ...STALE_EXPORT,
      ...historyFields(history),
    }));
  },

  redo: () => {
    if (get().gestureActive || get().mode === "crop") return;
    flushScheduledTransforms();
    const step = redoStep(history);
    if (!step) return;
    history = step.history;
    set((s) => ({
      project: step.project,
      editSeq: s.editSeq + 1,
      selectedId: keepSelection(step.project, s.selectedId),
      ...STALE_EXPORT,
      ...historyFields(history),
    }));
  },

  setMode: (mode, layerId) => {
    const s = get();
    if (mode === "edit") {
      if (s.mode === "crop") set({ mode: "edit", crop: null });
      return;
    }
    if (s.mode === "crop" || s.gestureActive || !s.project) return;
    const l = s.project.layers.find((x) => x.id === layerId);
    if (!l || l.kind.type !== "image" || l.locked || l.hidden) return;
    const crop = l.kind.crop;
    set({ mode: "crop", crop: { layerId: l.id, before: crop, draft: crop }, sheet: null, selectedId: l.id });
  },

  setCropDraft: (draft) => {
    const crop = get().crop;
    if (crop) set({ crop: { ...crop, draft } });
  },

  commitCrop: () => {
    const crop = get().crop;
    if (!crop) return;
    set({ mode: "edit", crop: null });
    get().applyEdit("Crop photo", (p) => withCrop(p, crop.layerId, crop.draft));
  },

  openSheet: (kind, layerId = null) => {
    const s = get();
    if (!s.project || s.mode === "crop") return;
    set({ sheet: { kind, layerId } });
  },

  closeSheet: () => set({ sheet: null }),

  patch: (p) => set(p),
}));

const sameCrop = (a: CropRect, b: CropRect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** Image layer `id` of `p` with `crop`; `p` itself if it is not an image or already has it. */
function withCrop(p: Project, id: string, crop: CropRect): Project {
  let changed = false;
  const layers = p.layers.map((l) => {
    if (l.id !== id || l.kind.type !== "image" || sameCrop(l.kind.crop, crop)) return l;
    changed = true;
    return { ...l, kind: { ...l.kind, crop: { ...crop } } };
  });
  return changed ? { ...p, layers } : p;
}

function applyDeferred() {
  const edits = deferred;
  deferred = [];
  for (const e of edits) useEditor.getState().applyEdit(e.label, e.fn);
}

// ---- rAF-batched transform updates (gestures) --------------------------------

const pending = new Map<string, Transform>();
let frame = 0;

/** Queue a transform; all queued updates land in the store once per frame. */
export function scheduleTransform(id: string, t: Transform) {
  pending.set(id, t);
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    applyPending();
  });
}

/** Land the queued transforms now instead of on the next frame. */
export function flushScheduledTransforms() {
  if (!frame) return;
  cancelAnimationFrame(frame);
  frame = 0;
  applyPending();
}

function applyPending() {
  if (pending.size === 0) return;
  const batch = new Map(pending);
  pending.clear();
  useEditor.getState().setTransforms(batch);
}

function dropScheduledTransforms() {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  pending.clear();
}

export function newLayerId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
