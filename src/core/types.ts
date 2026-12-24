// Mirrors the serde JSON of carousel-core exactly (model.rs, geometry.rs,
// import.rs, export.rs, store.rs, gc.rs, text.rs, frame.rs, layout.rs,
// stickers.rs, adjust.rs). Keys are the core's, not ours:
// change a name here only when the Rust side changed it.
// `crates/carousel-wasm` tests that `sample-project.json` parses as a core
// `Project`, so a drift between this file and model.rs fails `cargo test`.

// ---- model.rs ---------------------------------------------------------------

export const SCHEMA_VERSION = 3;
export const MIN_SLIDES = 2;
export const MAX_SLIDES = 20;

export type Aspect = "portrait4x5" | "square" | "portrait3x4";

export interface Rgba8 {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Lowercase BLAKE3 hex of the original's bytes. */
export type AssetId = string;

export interface Project {
  schemaVersion: number;
  id: string;
  name: string;
  aspect: Aspect;
  slideCount: number;
  background: Rgba8;
  /** Bottom first: index 0 is drawn first. */
  layers: Layer[];
}

export interface Layer {
  id: string;
  kind: LayerKind;
  transform: Transform;
  /** 0.0–1.0 */
  opacity: number;
  blend: BlendMode;
  /** Clip in the layer's local box (0..width, 0..height). */
  mask: Mask | null;
  /** Editor only: canvas taps and pinches pass through it; selectable from the Layers sheet. */
  locked: boolean;
  /** Drawn nowhere (export, thumbnails, editor, strip, preview) and not hittable. */
  hidden: boolean;
  /** Vector frame inside the box, over the content (Phase 2, P2). */
  frame: Frame | null;
}

export interface ImageKind {
  type: "image";
  asset: AssetId;
  /** Oriented size of the original (after EXIF rotation). */
  srcWidth: number;
  srcHeight: number;
  crop: CropRect;
  /** Filter and blur, rendered by the core (Phase 2, P3/P4). */
  adjust: ImageAdjust | null;
}

export interface TextKind {
  type: "text";
  text: string;
  /** Font family from the bundled set, e.g. "Inter". */
  font: string;
  /** World pixels. */
  fontSize: number;
  lineHeight: number;
  color: Rgba8;
  align: TextAlign;
  /** CSS-style weight, 1..=1000 (400 regular, 700 bold). */
  weight: number;
  outline: TextOutline | null;
  shadow: TextShadow | null;
}

/** Stroke around the glyphs, inside the layer box. */
export interface TextOutline {
  /** World px. */
  width: number;
  color: Rgba8;
}

/** A hard (unblurred) copy of the glyphs, offset by `dx, dy` world px. */
export interface TextShadow {
  dx: number;
  dy: number;
  color: Rgba8;
}

export interface ShapeKind {
  type: "shape";
  shape: ShapeType;
  fill: Rgba8;
}

/** A bundled SVG sticker (`list_stickers`), drawn by the core. An unknown id draws nothing. */
export interface StickerKind {
  type: "sticker";
  /** Catalogue id: 1..=`MAX_STICKER_ID_CHARS` of `[a-z0-9-]`. */
  sticker: string;
  /** Replaces the art's `currentColor`; null = its own colours. */
  tint: Rgba8 | null;
}

/** A gradient, paper or grain drawn by the core. The "Background" is one at the bottom with an id starting `bg-`. */
export interface FillKind {
  type: "fill";
  fill: Fill;
}

export type LayerKind = ImageKind | TextKind | ShapeKind | StickerKind | FillKind;

/** `model::Fill`: each a pure function of the local pixel position. */
export type Fill =
  /** `from` → `to` along `angleDeg` (clockwise, 0 = left to right). */
  | { type: "linear"; from: Rgba8; to: Rgba8; angleDeg: number }
  /** `inner` at the box centre, `outer` at its corners. */
  | { type: "radial"; inner: Rgba8; outer: Rgba8 }
  | { type: "paper"; base: Rgba8; seed: number }
  /** `amount` 0..=1. */
  | { type: "grain"; base: Rgba8; amount: number; seed: number };

export type FrameStyle = "thin" | "film" | "polaroid" | "torn";

export interface Frame {
  style: FrameStyle;
  /** Colour of the paper (the frame itself). */
  color: Rgba8;
  /** Thickness as a fraction of min(|width|, |height|), 0..=`MAX_FRAME_SIZE`. */
  size: number;
}

export const MAX_FRAME_SIZE = 0.25;

export type FilterId =
  | "warm"
  | "cool"
  | "film"
  | "faded"
  | "mono"
  | "noir"
  | "vivid"
  | "matte"
  | "vintage"
  | "golden";

export interface ImageAdjust {
  /** null = no filter (only the blur, if any). */
  filter: FilterId | null;
  /** Filter strength, 0..=1. */
  amount: number;
  /** Gaussian σ as a fraction of the source's long edge, 0..=`MAX_BLUR` (0 = sharp). */
  blur: number;
}

export const MAX_BLUR = 0.1;
export const MAX_STICKER_ID_CHARS = 64;
/** `{type: "blob", variant}` draws preset `variant % BLOB_VARIANTS`. */
export const BLOB_VARIANTS = 3;

/**
 * `measure_text`: where a text layer's ink is, one rect per line, in local box
 * px at scale 1 (glyphs plus the effect margin). Empty: no ink.
 */
export interface TextInk {
  lines: Rect[];
}

/** Centre-based placement of the local box `0..width × 0..height`. */
export interface Transform {
  cx: number;
  cy: number;
  width: number;
  height: number;
  /** Clockwise, degrees (y down). */
  rotationDeg: number;
  flipX: boolean;
  flipY: boolean;
}

/** Normalised source rectangle (0..1) of the oriented original. */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CROP_FULL: CropRect = { x: 0, y: 0, w: 1, h: 1 };

export type BlendMode = "normal" | "multiply" | "screen" | "overlay";
export type TextAlign = "left" | "center" | "right";
/** `model::ShapeKind` (the enum, not the layer kind). */
export type ShapeType = "rect" | "ellipse";

export type Mask =
  | { type: "rect" }
  | { type: "roundedRect"; radius: number }
  | { type: "ellipse" }
  | { type: "path"; commands: PathCmd[] }
  /** A rectangle whose top is a half ellipse as wide as the box. */
  | { type: "arch" }
  /** Preset curve `variant % BLOB_VARIANTS`, scaled to the box. */
  | { type: "blob"; variant: number };

// ---- geometry.rs ------------------------------------------------------------

/** Canvas `transform(a, b, c, d, e, f)` order. */
export type Matrix = [number, number, number, number, number, number];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PathCmd =
  | { op: "moveTo"; x: number; y: number }
  | { op: "lineTo"; x: number; y: number }
  | { op: "cubicTo"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { op: "close" };

/** `"x"`: a vertical guide at `x = pos`; `"y"`: a horizontal one at `y = pos`. */
export type SnapAxis = "x" | "y";
export type SnapKind = "seam" | "slideCentre" | "canvasEdge";

export interface SnapGuide {
  axis: SnapAxis;
  /** World px. */
  pos: number;
  kind: SnapKind;
}

/** `snap_move`: add `dx, dy` (world px) to the layer's centre; draw `guides`. */
export interface SnapResult {
  dx: number;
  dy: number;
  /** Every target hit at the chosen offset (empty: no snap). */
  guides: SnapGuide[];
}

/** Seam Safe (Slice B, B6): a seam between slides, or the edge of the canvas. */
export type CutKind = "seam" | "canvasEdge";

/** A line a layer's box crosses: `"x"` = vertical at `x = pos` (world px). */
export interface Cut {
  kind: CutKind;
  axis: SnapAxis;
  pos: number;
}

/** Move the layer's centre by `dx, dy` (world px). */
export interface Nudge {
  dx: number;
  dy: number;
}

/** `cut_check`: what the box crosses, and the smallest move off them (null: none fits). */
export interface CutCheck {
  cuts: Cut[];
  fix: Nudge | null;
}

/** `text_cut_issues`: one visible text layer with at least one cut. */
export interface LayerCuts {
  layerId: string;
  cuts: Cut[];
  fix: Nudge | null;
}

// ---- faces.rs ---------------------------------------------------------------

/** A face, as fractions of the oriented original. */
export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What clears a photo's faces: a new crop, and a move of its centre (world px). */
export interface FaceFix extends Nudge {
  crop: CropRect;
}

/** `face_cut_issues`: one visible photo with a face on a seam. */
export interface FaceCuts {
  layerId: string;
  cuts: Cut[];
  fix: FaceFix | null;
}

/** `frame_faces`: a better crop for one layer. */
export interface LayerCrop {
  layerId: string;
  crop: CropRect;
}

/** Anything Seam Safe reports: a text, or a photo with a face, on a cut. */
export type SeamIssue = LayerCuts | FaceCuts;

// ---- frame.rs, layout.rs, stickers.rs, adjust.rs ---------------------------

/** `frame_geometry`: a frame's even-odd paths in the local box. */
export interface FrameGeometry {
  /** Extra clip, intersected with the mask's; null = the mask alone. */
  clip: PathCmd[] | null;
  /** Filled with `Frame.color` under the clip; empty = nothing. */
  paper: PathCmd[];
}

/** `list_layouts`: one collage template. */
export interface LayoutInfo {
  id: string;
  label: string;
  /** Slides it spans, 1..=3. */
  slides: number;
  /** Cells in fill order, normalised to the span (x 0..1 across all its slides, y 0..1). */
  cells: Rect[];
}

/** `list_stickers`: one catalogue entry. */
export interface StickerInfo {
  id: string;
  label: string;
  category: string;
  /** Width / height of the art. */
  aspect: number;
  /** The art uses `currentColor`, so `tint` changes it. */
  tintable: boolean;
}

/** `list_filters`: one preset filter. */
export interface FilterInfo {
  id: FilterId;
  label: string;
}

// ---- text.rs ----------------------------------------------------------------

/** A bundled font family and the weights it ships (`list_fonts`). */
export interface FontFamily {
  family: string;
  weights: number[];
}

/** `fit_text_box`: the box size the text needs, in world px. */
export interface TextFit {
  width: number;
  height: number;
  lines: number;
}

// ---- import.rs --------------------------------------------------------------

export type SourceFormat = "jpeg" | "png" | "webp" | "heif";

export interface ImportedAsset {
  asset: AssetId;
  format: SourceFormat;
  /** Oriented size of the original. */
  width: number;
  height: number;
  proxyPath: string;
  thumbPath: string;
  /** True if this hash was already imported (no work done). */
  deduplicated: boolean;
  decodeMs: number;
  totalMs: number;
}

/** A picked file `import_files` could not import (the rest still are). */
export interface ImportFailure {
  /** 0-based position in the request. */
  index: number;
  name: string;
  error: string;
}

/** `import_files` result: per-file outcomes, successes in request order. */
export interface ImportBatch {
  imported: ImportedAsset[];
  failed: ImportFailure[];
}

// ---- export.rs --------------------------------------------------------------

export interface ExportReport {
  /** In slide order. */
  files: string[];
  perSlideMs: number[];
  totalMs: number;
  /** Pixel size of every slide. */
  width: number;
  height: number;
  /** Size on disk of each file, in slide order. */
  fileBytes: number[];
  jpegQuality: number;
}

// ---- store.rs ---------------------------------------------------------------

// store.rs serialises Recovery with rename_all + rename_all_fields = camelCase.
export type Recovery = { kind: "uncleanShutdown" } | { kind: "fromBackup"; keptAs: string };

export interface OpenedProject {
  project: Project;
  recovery: Recovery | null;
}

/** Longest project name `rename_project` accepts (after trimming). */
export const MAX_NAME_CHARS = 80;

/** One card on the Projects screen, read from the project's own JSON. */
export interface ProjectSummary {
  id: string;
  name: string;
  aspect: Aspect;
  slideCount: number;
  layerCount: number;
  modifiedMs: number;
  /** `.session` was left behind: the app was killed while it was open. */
  uncleanShutdown: boolean;
  /** No copy of its JSON parses (project.json, .tmp, .bak). */
  damaged: boolean;
}

// ---- gc.rs ------------------------------------------------------------------

export interface GcReport {
  assetsDeleted: number;
  proxiesDeleted: number;
  exportsDeleted: number;
  /** Project thumbnails whose project folder is gone. */
  thumbnailsDeleted: number;
  /** Text preview PNGs (`<cache>/text`), all swept at startup. */
  textPreviewsDeleted: number;
  /** Sticker, fill and photo-adjust previews (`<cache>/previews`), swept like text. */
  previewsDeleted: number;
  bytesFreed: number;
}

// ---- docs/IPC.md (shell-only shapes) ----------------------------------------

export interface PickedFile {
  path: string;
  mime: string;
}

export type ExportResult = ExportReport & {
  cachePeakBytes: number;
  cacheBudgetBytes: number;
};

/** What `make_reel` wrote, beside the slides it was made from. */
export interface ReelResult {
  file: string;
  seconds: number;
  width: number;
  height: number;
  fileBytes: number;
  totalMs: number;
}

export interface DeviceInfo {
  platform: string;
  model: string;
  osVersion: string;
  totalRamMb: number;
}
