// What the Playwright harness (e2e/parity.spec.ts) hands the parity page.

import type { AssetId, Project } from "../core/types";

export interface ParityInput {
  project: Project;
  /** Image per asset id, as a data URL (the fixture's `<assetId>.png`). */
  images: Record<AssetId, string>;
  /** Core-rendered text bitmap per text layer id at scale 1.0 (`text_<layerId>.png`), as a data URL. */
  texts: Record<string, string>;
  /** Core-rendered sticker or fill bitmap per layer id at scale 1.0 (`layer_<layerId>.png`), as a data URL. */
  rasters?: Record<string, string>;
  /** Core-made derived image per image layer id with `adjust` (`image_<layerId>.png`), as a data URL. */
  adjusted?: Record<string, string>;
}

declare global {
  interface Window {
    parityReady?: boolean;
    /** Renders every slide at export size; returns PNG data URLs in slide order. */
    parityRender?: (input: ParityInput) => Promise<string[]>;
  }
}
