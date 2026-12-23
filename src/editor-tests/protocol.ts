// What the editor test page (editor.html) shows the Playwright harness
// (e2e/editor-touch.spec.ts).

import type { CropRect, Project } from "../core/types";
import type { CropSession, EditorMode } from "../editor/store";
import type { View } from "../editor/view";

/** Where things are on screen (CSS px, page coordinates) and what the editor state is. */
export interface EditorProbe {
  selectedId: string | null;
  textSheetOpen: boolean;
  textSheetLayerId: string | null;
  gestureActive: boolean;
  currentSlide: number;
  /** World → canvas box px (`worldToScreen`), or null before the canvas has measured itself. */
  view: View | null;
  /** Centre of each layer on screen. */
  layerCentres: Record<string, [number, number]>;
  /** Centre of each Seam Safe badge on screen, by layer id. */
  badges: Record<string, [number, number]>;
  undoLabel: string | null;
  /** Crop mode (Slice D): the mode, the session (with its draft) and every photo's stored crop. */
  mode: EditorMode;
  crop: CropSession | null;
  crops: Record<string, CropRect>;
  /** The canvas box on the page. */
  canvas: { x: number; y: number; width: number; height: number };
}

declare global {
  interface Window {
    editorReady?: boolean;
    /** Open `project` in the editor (fresh selection, view on slide 0). */
    editorLoad?: (project: Project) => void;
    editorProbe?: () => EditorProbe;
    /**
     * Make asset `asset` a `width × height` photo the preview can draw (a
     * generated gradient, registered as if imported). Call before `editorLoad`.
     */
    editorAddPhoto?: (asset: string, width: number, height: number) => void;
  }
}
