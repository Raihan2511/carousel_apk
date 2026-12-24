// The text tool's entry points (plan B4) and the editing session behind the
// text sheet. Signatures of `openTextSheet`, `editSelectedText` and
// `addTextAndEdit` are frozen: the toolbar, the selection bar and the canvas
// (double-tap) call them.
//
// A session is one undo step. Opening begins a gesture (a new text's layer is
// added inside it); every change goes to the core's `fitTextBox` and lands
// with `liveEdit` as the new style plus the fitted box, aligned edge kept. Done
// (also back and the backdrop) ends the gesture: "Add text" / "Edit text"; a
// new text left empty is cancelled (no layer, no step); an existing text
// emptied is removed ("Delete text").

import { create } from "zustand";

import { reportError } from "../../app/errors";
import { fitTextBox, listFonts } from "../../core/ipc";
import type { FontFamily, Layer, Project, TextFit, TextKind } from "../../core/types";
import { layerSlide, removeLayer, slideSize } from "../layerOps";
import { useEditor } from "../store";
import { defaultTextLayer, fittedTransform, TEXT_WRAP_FRACTION } from "../textOps";
import { useView } from "../view";

export interface TextSheetState {
  open: boolean;
  /** The text layer being edited. A new text's layer exists from the moment the sheet opens. */
  layerId: string | null;
  /** The sheet made the layer: Done on an empty text then adds nothing. */
  isNew: boolean;
  /**
   * The style as the sheet shows it. The layer catches up once the core has
   * fitted its box, so typing never waits for IPC.
   */
  draft: TextKind | null;
}

const CLOSED: TextSheetState = { open: false, layerId: null, isNew: false, draft: null };

export const useTextSheet = create<TextSheetState>()(() => CLOSED);

interface Session {
  projectId: string;
  layerId: string;
  isNew: boolean;
  /**
   * Box width sent to `fitTextBox` all session long (the width at opening), so
   * the wrap width does not shrink with the box while typing.
   */
  wrapWidth: number;
  minWrapWidth: number;
  /** Number of the newest fit request, and of the newest one applied. */
  sent: number;
  applied: number;
  /** The newest fit request, applied (or dropped) when it settles. */
  last: Promise<void>;
}

let session: Session | null = null;
let settled: Promise<void> = Promise.resolve();

const editor = () => useEditor.getState();

function showError(doing: string, e: unknown) {
  const words = reportError(doing, e);
  if (words) editor().patch({ error: words });
}

/**
 * Open the text sheet for layer `layerId`, or for a new text when it is
 * absent: an empty `defaultTextLayer` in the middle of the slide on screen.
 * An existing text on another slide brings its slide on screen, so the text
 * being styled is in view. Nothing happens without a project, during another
 * gesture or session, or for a layer that is not an unlocked, visible text.
 */
export function openTextSheet({ layerId }: { layerId?: string } = {}): void {
  const { project, gestureActive } = editor();
  if (!project || gestureActive || session) return;
  const [sw, sh] = slideSize(project);
  const isNew = layerId === undefined;
  let layer: Layer;
  if (isNew) {
    const slide = Math.min(project.slideCount - 1, Math.max(0, useView.getState().currentSlide));
    layer = defaultTextLayer((slide + 0.5) * sw, sh / 2, sw);
  } else {
    const found = project.layers.find((l) => l.id === layerId);
    if (!found || found.kind.type !== "text" || found.locked || found.hidden) return;
    layer = found;
  }
  if (layer.kind.type !== "text") return;

  editor().beginGesture();
  if (isNew) editor().liveEdit((p) => ({ ...p, layers: [...p.layers, layer] }));
  editor().select(layer.id);
  const view = useView.getState();
  const slide = layerSlide(project, layer);
  if (slide !== view.currentSlide) view.goToSlide(slide);
  session = {
    projectId: project.id,
    layerId: layer.id,
    isNew,
    wrapWidth: Math.abs(layer.transform.width),
    minWrapWidth: TEXT_WRAP_FRACTION * sw,
    sent: 0,
    applied: 0,
    last: Promise.resolve(),
  };
  useTextSheet.setState({ open: true, layerId: layer.id, isNew, draft: layer.kind });
}

/** Change the text or its style; the layer follows once the core has fitted the box. */
export function editDraft(fn: (t: TextKind) => TextKind): void {
  const s = session;
  const draft = useTextSheet.getState().draft;
  if (!s || !draft) return;
  const next = fn(draft);
  if (next === draft) return;
  useTextSheet.setState({ draft: next });
  requestFit(s, next);
}

function requestFit(s: Session, kind: TextKind) {
  const layer = editor().project?.layers.find((l) => l.id === s.layerId);
  if (!layer) return;
  const seq = ++s.sent;
  const probe: Layer = { ...layer, kind, transform: { ...layer.transform, width: s.wrapWidth } };
  s.last = fitTextBox(probe, s.minWrapWidth).then(
    (fit) => applyFit(s, seq, kind, fit),
    (e) => {
      showError("Fitting text", e);
      // Keep the text; the box keeps its old size.
      applyFit(s, seq, kind, null);
    },
  );
}

/** Land a fit unless a newer one already has: latest request wins. */
function applyFit(s: Session, seq: number, kind: TextKind, fit: TextFit | null) {
  if (seq < s.applied || editor().project?.id !== s.projectId) return;
  s.applied = seq;
  editor().liveEdit((p) => replaceLayer(p, s.layerId, kind, fit));
}

/** Layer `id` with `kind` and the fitted size; the edge its text is aligned to stays where it is. */
function replaceLayer(p: Project, id: string, kind: TextKind, fit: TextFit | null): Project {
  let changed = false;
  const layers = p.layers.map((l) => {
    if (l.id !== id) return l;
    changed = true;
    return { ...l, kind, transform: fit ? fittedTransform(l.transform, fit, kind.align) : l.transform };
  });
  return changed ? { ...p, layers } : p;
}

/** Done: close the sheet and record the session (back and the backdrop do the same). */
export function closeTextSheet(): void {
  const s = session;
  const draft = useTextSheet.getState().draft;
  useTextSheet.setState(CLOSED);
  session = null;
  if (!s || !draft) return;
  // The last keystroke's fit may still be on its way: it belongs in the step.
  settled = s.last.then(() => finish(s, draft));
}

function finish(s: Session, draft: TextKind) {
  const ed = editor();
  // The project was closed meanwhile: its gesture is gone already.
  if (!ed.gestureActive || ed.project?.id !== s.projectId) return;
  const empty = draft.text.trim() === "";
  if (empty && s.isNew) {
    ed.cancelGesture();
    if (editor().selectedId === s.layerId) editor().select(null);
  } else if (empty) {
    ed.liveEdit((p) => removeLayer(p, s.layerId));
    ed.endGesture("Delete text");
    editor().select(null);
  } else {
    ed.endGesture(s.isNew ? "Add text" : "Edit text");
  }
}

/** Resolves once the last closed session has been recorded (tests). */
export function textEditSettled(): Promise<void> {
  return settled;
}

/** Edit the selected layer's text, if it is an unlocked text layer. */
export function editSelectedText(): void {
  const { project, selectedId } = editor();
  const layer = project?.layers.find((l) => l.id === selectedId);
  if (!layer || layer.kind.type !== "text" || layer.locked || layer.hidden) return;
  openTextSheet({ layerId: layer.id });
}

/** Toolbar "Text": add a text on the slide on screen and start typing into it. */
export function addTextAndEdit(): void {
  if (!editor().project) return;
  openTextSheet({});
}

// ---- fonts ---------------------------------------------------------------------

let fonts: Promise<FontFamily[]> | null = null;

/** The bundled families (`list_fonts`), asked once; a failure is reported and asked again next time. */
export function loadFonts(): Promise<FontFamily[]> {
  fonts ??= listFonts().catch((e: unknown) => {
    fonts = null;
    showError("Loading fonts", e);
    return [];
  });
  return fonts;
}
