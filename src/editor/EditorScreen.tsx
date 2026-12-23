// The editor: top bar (back, project name, undo, redo), one slide at a time
// on the canvas with its number, the overview strip, and at the bottom either
// the toolbar or, while a layer is selected, the selection bar (same height,
// so selecting never resizes the canvas). The text, layers and Seam Safe
// sheets are mounted here and show nothing until opened. While a flow runs
// the busy overlay covers everything and takes every touch.

import { useShallow } from "zustand/react/shallow";

import { goBack } from "../app/nav";
import { IconButton } from "../ui/IconButton";
import { Snackbar } from "../ui/Snackbar";
import { SlideCanvas } from "./Canvas";
import { LayersSheet } from "./layers/LayersSheet";
import { OverviewStrip } from "./OverviewStrip";
import type { PreviewSources } from "./previewSources";
import { SeamSafeSheet } from "./seam/SeamSafeSheet";
import { SelectionBar } from "./SelectionBar";
import { useEditor } from "./store";
import { TextSheet } from "./text/TextSheet";
import { Toolbar } from "./Toolbar";
import { useView } from "./view";
import "./EditorScreen.css";

export interface EditorScreenProps {
  sources: PreviewSources;
}

function TopBar() {
  const s = useEditor(
    useShallow((st) => ({
      name: st.project?.name ?? "",
      canUndo: st.canUndo,
      canRedo: st.canRedo,
      undoLabel: st.undoLabel,
      redoLabel: st.redoLabel,
      // Undo and redo wait for a gesture to end, and for a running flow.
      blocked: st.gestureActive || st.busy !== null,
      undo: st.undo,
      redo: st.redo,
    })),
  );
  return (
    <header className="editor-topbar">
      <IconButton icon="back" label="Back to projects" onClick={goBack} />
      <h1 className="editor-title">{s.name}</h1>
      <IconButton
        icon="undo"
        label={s.undoLabel ? `Undo ${s.undoLabel}` : "Undo"}
        disabled={!s.canUndo || s.blocked}
        onClick={s.undo}
      />
      <IconButton
        icon="redo"
        label={s.redoLabel ? `Redo ${s.redoLabel}` : "Redo"}
        disabled={!s.canRedo || s.blocked}
        onClick={s.redo}
      />
    </header>
  );
}

/** "2 / 10": the slide on screen. */
function SlideIndicator() {
  const current = useView((v) => v.currentSlide);
  const count = useEditor((s) => s.project?.slideCount ?? 0);
  if (count === 0) return null;
  return (
    <div className="slide-indicator" aria-live="polite">
      {Math.min(current, count - 1) + 1} / {count}
    </div>
  );
}

/** The error line: stays until dismissed. */
function ErrorBanner() {
  const error = useEditor((s) => s.error);
  const patch = useEditor((s) => s.patch);
  if (!error) return null;
  return (
    <div className="editor-error" role="alert">
      <span className="editor-error-text">{error}</span>
      <IconButton icon="close" label="Dismiss" onClick={() => patch({ error: null })} />
    </div>
  );
}

function BusyOverlay() {
  const busy = useEditor((s) => s.busy);
  if (!busy) return null;
  return (
    <div className="editor-busy" role="status" aria-live="polite">
      <div className="editor-busy-card">
        <span className="editor-spinner" aria-hidden="true" />
        {busy}
      </div>
    </div>
  );
}

export function EditorScreen({ sources }: EditorScreenProps) {
  const busy = useEditor((s) => s.busy !== null);
  const hasSelection = useEditor((s) => s.selectedId !== null && !!s.project?.layers.some((l) => l.id === s.selectedId));
  const banner = useEditor((s) => s.banner);
  const patch = useEditor((s) => s.patch);
  return (
    <main className="screen editor-screen">
      <TopBar />
      <div className="editor-stage">
        <SlideCanvas sources={sources} />
        <SlideIndicator />
        <ErrorBanner />
      </div>
      <div className="editor-strip">
        <OverviewStrip sources={sources} />
      </div>
      <div className="editor-bottom">
        {hasSelection ? <SelectionBar disabled={busy} /> : <Toolbar sources={sources} disabled={busy} />}
      </div>
      <TextSheet />
      <LayersSheet sources={sources} />
      <SeamSafeSheet />
      <Snackbar message={banner} onDismiss={() => patch({ banner: null })} />
      <BusyOverlay />
    </main>
  );
}
