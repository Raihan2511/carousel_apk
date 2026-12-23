// What the editor test page (editor.html) shows the Playwright harness
// (e2e/editor-touch.spec.ts).

import type { Project } from "../core/types";

/** Where things are on screen (CSS px, page coordinates) and what the editor state is. */
export interface EditorProbe {
  selectedId: string | null;
  textSheetOpen: boolean;
  textSheetLayerId: string | null;
  gestureActive: boolean;
  currentSlide: number;
  /** Centre of each layer on screen. */
  layerCentres: Record<string, [number, number]>;
  /** Centre of each Seam Safe badge on screen, by layer id. */
  badges: Record<string, [number, number]>;
  undoLabel: string | null;
  /** The canvas box on the page. */
  canvas: { x: number; y: number; width: number; height: number };
}

declare global {
  interface Window {
    editorReady?: boolean;
    /** Open `project` in the editor (fresh selection, view on slide 0). */
    editorLoad?: (project: Project) => void;
    editorProbe?: () => EditorProbe;
  }
}
