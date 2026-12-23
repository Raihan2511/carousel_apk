# Phase 2 · Slice C: Phase 1 finish, collage core, rendering and preview parity

Slice C does two things. It closes the gaps Phase 1 left on screen, and it builds the core of the
Phase 2 collage kit: layouts, crop-in-frame, arch and blob masks, frames, backgrounds, stickers and
filters. Everything new is drawn by the core or from core paths, so the editor preview still matches the
export pixel for pixel. Parity is proved here, before any collage UI exists. The UI is Slice D.

Every lane keeps T2 pixel-exact, T3 parity green, phone memory ≤ 300 MB (pan) / ≤ 350 MB (export), and
the app offline. With no frame, filter, blur, sticker or fill, every render is byte-identical to Slice B.

**How a core-drawn layer reaches the preview (planned, P9):** `PreviewSources.raster(layer)` asks the
shell for `render_layer_preview` (text, sticker or fill). The shell calls `render::layer_preview` and
writes a PNG under `<cache>/text` (text) or `<cache>/previews` (the rest). `draw.ts` draws that bitmap in
the layer box, as it does text today. A photo with `adjust` is drawn from a derived JPEG made by
`render_image_preview`. **Parity rule:** pixels are made only in the core. draw.ts only clips, fills
core paths and draws core bitmaps.

## Lead decisions on the open questions

1. The aspect can't be changed after a project is created. Deferred; it stays chosen at creation.
2. Only the last slide can be removed. Layers left off the canvas stay, and a snackbar says so. One
   undo step.
3. The transparent-PNG preview gap is fixed only if there's time left. It is in no lane and stays a
   known issue.
4. Filter looks and stickers get the lead's eye check on the expected PNGs, then the user's.
5. `resvg = "=0.46.0"` is approved (no default features, `engine` only). If it breaks the Android build
   or the APK grows by more than 1.5 MB, fall back to an svgtypes path table.

## Decisions

| # | Decision | Why / what loses |
|---|---|---|
| P1 | **Arch and blob masks are core paths** (`mask_path`, via wasm), drawn by Konva. `Arch` = a rectangle with a half-elliptic top. `Blob { variant }` = preset closed curves scaled to the box, variant mod 3. "Circle" is the Ellipse mask on a square box. | Already passes parity, needs no IPC, resizes live. A stored `Path` mask would not scale with the box. |
| P2 | **Frames are vector overlays inside the box, from core paths.** `Layer.frame: Option<Frame { style, color, size }>`. The core gives `FrameGeometry { clip, paper }`, both even-odd. The photo still maps to the whole box; the paper covers its edges. | `image_to_world` stays untouched, so no existing pixel can move. Loses: pixels under the paper are wasted. |
| P3 | **Filters are rendered by the core only.** `ImageKind.adjust: Option<ImageAdjust { filter, amount, blur }>`. 10 presets, each a 3×3 colour matrix plus 3×256 curves. Export applies the table in place on the layer raster, after the content and before the paper. The preview draws a core-made derived JPEG. | A Konva filter would be a second implementation. Loses: the table after resampling differs slightly at edges. |
| P4 | **A blurred photo is an image layer with `adjust.blur`**, blurred in source space at `blur_source_size` (≤ 1024 px long edge). Export decodes at `layer_decode_size`, which caps at that size. | Blurring the layer raster would cost a 62 MB raster and a slow blur per slide. |
| P5 | **Gradient, paper and grain are `LayerKind::Fill { fill }`**, drawn by the core on the windowed path, like text. A solid background stays `project.background`. The "Background" is the bottom layer, id prefix `bg-`, locked; the core ignores the prefix. | Reuses the layer UI and allows per-slide backgrounds. Loses: preview grain looks soft (4 MP cap). |
| P6 | **Stickers are `LayerKind::Sticker { sticker, tint }`**, our own SVGs drawn with resvg 0.46 behind `engine`. `currentColor` is the tint. The catalogue is not behind `engine`, so wasm lists it. | resvg 0.46 uses tiny-skia 0.11.4, the core's version. A hand-written path table is slow to author. |
| P7 | **Layouts are pure data and maths** in `layout.rs`. About 10 templates spanning 1–3 slides. A collage is image layers with cover crops and optional masks. | No placeholder frames, no groups. Loses: you pick photos first. |
| P8 | **Crop-in-frame maths is in `crop.rs`**: `cover_crop`, `pan_crop`, `zoom_crop`, clamped to [0,1] at the box's aspect. | Keeps "no geometry maths in TS". |
| P9 | **One preview command for every core-drawn layer:** `render_layer_preview` (text, sticker, fill). `render_text_preview` stays as an alias. Parity input gains `rasters` and `adjusted`. | One loader, one cache folder, one gc rule, one parity hook. |
| P10 | **Seam Safe works on ink.** `measure_text` gives `TextInk { lines }` in local box px. `cut_check_rects` takes over from `cut_check`; `text_cut_issues_ink` falls back to the box for any layer not measured yet. | wasm has no fonts; a measured cache beats scanning bitmap alpha in TS. |

Trading away: frames that inset the photo, gradient dithering that matches Chrome, sharp grain in the
editor, a downgrade path.

## Contracts (frozen by C0)

Everything below exists in the code now and compiles. A function marked **stub** returns a safe no-op
result (never `todo!()`); the lane named in brackets replaces its body without changing its signature.

### Schema v3: `model.rs`

```rust
pub const SCHEMA_VERSION: u32 = 3;
pub struct Layer { /* … */ #[serde(default)] pub frame: Option<Frame> }          // after `hidden`
LayerKind::Image   { asset, src_width, src_height, crop, #[serde(default)] adjust: Option<ImageAdjust> }
LayerKind::Sticker { sticker: String, #[serde(default)] tint: Option<Rgba8> }   // "type": "sticker"
LayerKind::Fill    { fill: Fill }                                               // "type": "fill"
Mask += Arch, Blob { variant: u8 }                                              // "arch", "blob"
pub const BLOB_VARIANTS: u8 = 3;

#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Fill {                                           // Copy
    Linear { from: Rgba8, to: Rgba8, angle_deg: f32 },     // clockwise, 0 = left to right
    Radial { inner: Rgba8, outer: Rgba8 },                 // inner at the centre, outer at the corners
    Paper  { base: Rgba8, seed: u32 },
    Grain  { base: Rgba8, amount: f32, seed: u32 },        // amount 0..=1
}
#[serde(rename_all = "camelCase")] pub struct Frame { pub style: FrameStyle, pub color: Rgba8, pub size: f32 }
pub const MAX_FRAME_SIZE: f32 = 0.25;                      // size = fraction of min(|w|, |h|)
#[serde(rename_all = "camelCase")] pub enum FrameStyle { Thin, Film, Polaroid, Torn }
#[serde(rename_all = "camelCase")] pub struct ImageAdjust { pub filter: Option<FilterId>, pub amount: f32, pub blur: f32 }
pub const MAX_BLUR: f32 = 0.1;                             // blur = σ / source long edge
#[serde(rename_all = "camelCase")]
pub enum FilterId { Warm, Cool, Film, Faded, Mono, Noir, Vivid, Matte, Vintage, Golden }   // Copy, Eq, Hash
pub const MAX_STICKER_ID_CHARS: usize = 64;
#[serde(rename_all = "camelCase")] pub struct TextInk { pub lines: Vec<geometry::Rect> }   // Default
```

`TextInk` lives in `model.rs`, not `text.rs`: wasm (no `engine`) needs it for `text_cut_issues_ink`.
New kinds never use the key `"asset"`: gc marks assets by that key, and only `Image` may have it.

**Migration** (`store.rs`, raw JSON, third `MIGRATIONS` entry): `migrate_v2_to_v3` adds `"frame": null`
to every layer without one, and `"adjust": null` to every `type: "image"` kind without one. Fields that
are present are kept. A v4 file returns `Error::NewerSchema { found: 4, supported: 3 }` and is never
renamed to `.corrupt-*` or replaced by its `.bak` (tested).

**`validate` additions** (a failure means the file is treated as corrupt):
- frame `size` in `0..=MAX_FRAME_SIZE` (so finite);
- adjust `amount` in `0..=1`, `blur` in `0..=MAX_BLUR`;
- a linear fill's `angle_deg` finite; a grain's `amount` in `0..=1`;
- a sticker id is 1..=64 chars of `[a-z0-9-]`.

A well-formed sticker id that is not in the catalogue is valid: it renders nothing and logs a warning
(C2). A blob's variant is never invalid; it is taken mod `BLOB_VARIANTS` where it is drawn.

`error.rs` adds `Error::InvalidArgument(String)` ("invalid argument: …"), used by `layout_cells`.

### Rust: non-engine (compiled into wasm too)

```rust
// geometry.rs
pub fn mask_path(mask: &Mask, w: f64, h: f64) -> Vec<PathCmd>;      // + Arch, Blob (placeholder: box, ellipse) [C1]
pub const MAX_BLUR_SOURCE_EDGE: u32 = 1024;
pub fn blur_source_size(src_w: u32, src_h: u32, blur: f32) -> (u32, u32);   // stub: original size [C1]
pub fn layer_decode_size(layer: &Layer) -> Option<(u32, u32)>;      // stub: required_decode_size, no cap [C1]
pub fn cut_check_rects(aspect: Aspect, slide_count: u32, rects: &[Rect], pad: f64) -> CutCheck;  // stub: no cuts [C1]
pub fn text_cut_issues_ink(project: &Project, ink: &HashMap<String, TextInk>) -> Vec<LayerCuts>; // stub: = text_cut_issues [C1]

// frame.rs
#[serde(rename_all = "camelCase")]
pub struct FrameGeometry { pub clip: Option<Vec<PathCmd>>, pub paper: Vec<PathCmd> }
pub fn frame_geometry(frame: &Frame, mask: Option<&Mask>, w: f64, h: f64) -> FrameGeometry;  // stub: no clip, no paper [C1]

// crop.rs
pub fn cover_crop(src_w: u32, src_h: u32, box_w: f64, box_h: f64) -> CropRect;               // stub: FULL [C1]
pub fn pan_crop(crop: &CropRect, box_w: f64, box_h: f64, src_w: u32, src_h: u32, dx: f64, dy: f64) -> CropRect; // stub: unchanged [C1]
pub fn zoom_crop(crop: &CropRect, box_w: f64, box_h: f64, src_w: u32, src_h: u32, k: f64, fx: f64, fy: f64) -> CropRect; // stub: unchanged [C1]

// layout.rs
#[serde(rename_all = "camelCase")]
pub struct LayoutInfo { pub id: &'static str, pub label: &'static str, pub slides: u32, pub cells: &'static [Rect] }
pub static LAYOUTS: &[LayoutInfo];                                    // stub: empty [C1]
pub fn list_layouts() -> &'static [LayoutInfo];
pub fn layout_cells(aspect: Aspect, slide_count: u32, id: &str, start_slide: u32, gap: f64, margin: f64)
    -> Result<Vec<Rect>>;                                             // stub: checks id and span, returns [] [C1]

// stickers.rs (catalogue)
#[serde(rename_all = "camelCase")]
pub struct StickerInfo { pub id: &'static str, pub label: &'static str, pub category: &'static str,
                         pub aspect: f64 /* width / height */, pub tintable: bool }
pub static CATALOG: &[StickerInfo];                                   // stub: empty [C2]
pub fn sticker_info(id: &str) -> Option<&'static StickerInfo>;

// adjust.rs (list)
#[serde(rename_all = "camelCase")] pub struct FilterInfo { pub id: FilterId, pub label: &'static str }
pub static FILTERS: &[FilterInfo];                                    // all 10, final
```

Semantics the lanes build against:
- **`cut_check_rects`**: each rect is a world-space axis-aligned rect, cut by `cut_check`'s rules (a
  rect wholly off the canvas is not cut). `cuts` = the union of every rect's cuts, no repeats, in
  `cut_check` order. `fix` = `cut_check`'s fix computed on the union of the rects' bounds. So
  `cut_check_rects(a, n, &[layer_world_bounds(t)], pad) == cut_check(a, n, t, pad)`.
- **`text_cut_issues_ink`**: `ink` is keyed by layer id; `lines` are local box px at scale 1, mapped to
  world by the layer transform and taken as axis-aligned bounds. A layer not in `ink` uses its box.
  Same filter, order and `SEAM_SAFE_PAD` as `text_cut_issues`. Never less strict than the box.
- **`layer_decode_size`**: `None` for non-image layers; for an image, `required_decode_size` capped at
  `blur_source_size` when `adjust.blur > 0`.
- **`blur_source_size`**: the original scaled (never up) so its long edge ≤ `MAX_BLUR_SOURCE_EDGE`,
  aspect kept; `blur <= 0` gives the original size.
- **`frame_geometry`**: frame width = `size · min(|w|, |h|)`, size clamped to `0..=MAX_FRAME_SIZE`.
  Thin: paper = mask path minus the mask path on the inset box. Polaroid: box minus a window with a
  deeper bottom. Film: top and bottom bands, sprocket holes cut from both clip and paper. Torn: `clip`
  is a jagged outline from a fixed seed, paper a band along it. Both paths closed, even-odd.
- **crop**: every result lies in `[0,1]²` and has the box's aspect in source pixels. `pan_crop`: `+dx`
  moves the photo right (the crop moves left). `zoom_crop`: `k > 1` zooms in about local point
  `(fx, fy)`; the crop never grows past `cover_crop`'s size.
- **`LayoutInfo.cells`**: fill order, normalised to the span (x 0..1 across all `slides` slides, y 0..1
  down the slide). **`layout_cells`**: world rects; `margin` to the span's outer edges (top, bottom, left
  of `start_slide`, right of its last slide), `gap` between neighbours; inside the world, no overlaps.
  `Error::InvalidArgument` for an unknown id or a span past the last slide.

### Rust: `engine` only

```rust
// stickers.rs
pub fn rasterize_sticker(layer: &Layer, scale: f32, window: TextWindow,
                         put: impl FnMut(u32, u32, [u8; 4])) -> Result<()>;   // stub: transparent [C2]
// fill.rs (whole module behind engine)
pub fn rasterize_fill(layer: &Layer, scale: f32, window: TextWindow,
                      put: impl FnMut(u32, u32, [u8; 4])) -> Result<()>;      // stub: transparent [C2]
// adjust.rs
pub struct Lut { pub matrix: [[f32; 3]; 3], pub curves: [[u8; 256]; 3] }       // fields are C2's
impl Lut { pub fn identity() -> Self }
pub fn filter_lut(filter: FilterId, amount: f32) -> Lut;                       // stub: identity [C2]
pub fn apply_lut_in_place(pixmap: &mut tiny_skia::Pixmap, lut: &Lut);          // stub: no-op [C2]
pub fn blur_source(img: &image::RgbaImage, size: (u32, u32), blur: f32) -> image::RgbaImage; // stub: resample only [C2]
pub fn image_preview(src: &image::RgbaImage, adjust: &ImageAdjust, long_edge: u32, src_w: u32, src_h: u32)
    -> image::RgbaImage;                                                      // stub: src unchanged [C2]
// text.rs
pub fn measure_text(layer: &Layer, fonts: &FontSet) -> Result<TextInk>;        // stub: one rect = the box [C5]
// render.rs
pub fn layer_preview(layer: &Layer, scale: f32, fonts: &FontSet) -> Result<image::RgbaImage>; // final dispatch
```

- `rasterize_sticker` and `rasterize_fill` follow `rasterize_text` exactly: the full raster is
  `text::text_raster_size(layer, scale)`, the window must lie inside it, `put` gets window-relative
  (x, y) and straight RGBA once per pixel, and a window equals the crop of the full render. An error for
  the wrong kind. An unknown sticker id puts transparent pixels and logs a warning.
- `layer_preview` is final: text → `render_text_layer`; sticker and fill → their rasteriser over the
  whole raster, with the same scale check and `MAX_TEXT_PIXELS` cap; image and shape → an error.
- `render.rs` today skips sticker and fill layers and ignores `frame` and `adjust`, so every existing
  output is unchanged. C2 adds them in this order inside `rasterize_layer` (the same in draw.ts):
  1. clip = mask ∩ `frame.clip` (`tiny_skia::Mask::intersect_path`);
  2. content (image after `blur_source` when blurred; or the text/sticker/fill raster);
  3. `apply_lut_in_place` (image with a filter only);
  4. `paper` filled even-odd with `frame.color` under the same clip.

### wasm (`carousel-wasm/src/lib.rs`, all JSON in/out, all `Result<_, JsError>`)

| fn | args | returns (JSON) |
|---|---|---|
| `text_cut_issues_ink` | `project_json, ink_json` (`Record<layerId, TextInk>`) | `LayerCuts[]` |
| `frame_geometry` | `frame_json, mask_json` (may be `null`), `w, h` | `FrameGeometry` |
| `cover_crop` | `src_w, src_h, box_w, box_h` | `CropRect` |
| `pan_crop` | `crop_json, box_w, box_h, src_w, src_h, dx, dy` | `CropRect` |
| `zoom_crop` | `crop_json, box_w, box_h, src_w, src_h, k, fx, fy` | `CropRect` |
| `list_layouts` | – | `LayoutInfo[]` |
| `layout_cells` | `aspect, slide_count, id, start_slide, gap, margin` | `Rect[]` (throws on error) |
| `list_stickers` | – | `StickerInfo[]` |
| `list_filters` | – | `FilterInfo[]` |
| `mask_path` | unchanged | now also `arch`, `blob` |

### IPC (C3 implements the commands; C0 added the `ipc.ts` wrappers)

| command | args | returns |
|---|---|---|
| `render_layer_preview` | `{ layer, scale }` (text, sticker or fill) | path: `<cache>/text/<h>.png` for text, `<cache>/previews/<h>.png` otherwise. ≤ 32 MP, same rules as text (write then rename, mtime touch on a hit) |
| `render_text_preview` | unchanged | alias of `render_layer_preview` for text |
| `render_image_preview` | `{ layer, longEdge }` (image with `adjust`; transform ignored) | path `<cache>/previews/img_<hash(asset, adjust, longEdge)>.jpg`, from the proxy (rebuilt if missing) via `adjust::image_preview` |
| `measure_text` | `{ layer }` | `TextInk` |
| `gc_sweep` | unchanged | report adds `previewsDeleted` (`<cache>/previews`, same 60 s grace) |

### TypeScript

- `types.ts`: `SCHEMA_VERSION = 3`; `Layer.frame: Frame | null`; `ImageKind.adjust: ImageAdjust | null`;
  `StickerKind { type: "sticker"; sticker: string; tint: Rgba8 | null }`; `FillKind { type: "fill"; fill: Fill }`;
  `LayerKind = ImageKind | TextKind | ShapeKind | StickerKind | FillKind`;
  `Fill = {type:"linear"; from; to; angleDeg} | {type:"radial"; inner; outer} | {type:"paper"; base; seed} | {type:"grain"; base; amount; seed}`;
  `Mask |= { type: "arch" } | { type: "blob"; variant: number }`;
  `FrameStyle = "thin" | "film" | "polaroid" | "torn"`; `Frame { style; color: Rgba8; size }`;
  `FilterId` (the 10 ids); `ImageAdjust { filter: FilterId | null; amount; blur }`;
  `TextInk { lines: Rect[] }`; `FrameGeometry { clip: PathCmd[] | null; paper: PathCmd[] }`;
  `LayoutInfo { id; label; slides; cells: Rect[] }`; `StickerInfo { id; label; category; aspect; tintable }`;
  `FilterInfo { id: FilterId; label }`; `GcReport.previewsDeleted: number`;
  constants `MAX_FRAME_SIZE = 0.25`, `MAX_BLUR = 0.1`, `MAX_STICKER_ID_CHARS = 64`, `BLOB_VARIANTS = 3`.
- `geometry.ts`: `textCutIssuesInk(project, ink: Record<string, TextInk>): LayerCuts[]`,
  `frameGeometry(frame, mask | null, w, h): FrameGeometry`, `coverCrop(srcW, srcH, boxW, boxH): CropRect`,
  `panCrop(crop, boxW, boxH, srcW, srcH, dx, dy): CropRect`,
  `zoomCrop(crop, boxW, boxH, srcW, srcH, k, fx, fy): CropRect`, `listLayouts(): LayoutInfo[]`,
  `layoutCells(aspect, slideCount, id, startSlide, gap, margin): Rect[]` (throws),
  `listStickers(): StickerInfo[]`, `listFilters(): FilterInfo[]`.
- `ipc.ts`: `renderLayerPreview(layer, scale): Promise<string>`,
  `renderImagePreview(layer, longEdge): Promise<string>`, `measureText(layer): Promise<TextInk>`.
- `parity-tests/protocol.ts`: `ParityInput` gains optional `rasters?: Record<layerId, dataUrl>`
  (`layer_<id>.png`) and `adjusted?: Record<layerId, dataUrl>` (`image_<id>.png`).
- `test/fakeBackend.ts`: answers `render_layer_preview`, `render_image_preview` and `measure_text`
  (`fakeInk`: one line, the whole box).
- `sample-project.json` (shared by the Rust and TS round-trip tests) is v3 and has every kind, every
  mask, a frame and an adjust.
- Literal fixes: `layerTitle` names stickers "Sticker" and fills "Background" (`bg-` id), "Gradient",
  "Paper" or "Grain"; `gestureLabel` nouns are "sticker" and "background"; `drawLayer` draws nothing
  for sticker and fill until C4.

## Lanes

| Lane | Runs | Goal | Owns |
|---|---|---|---|
| **C0** Contracts + schema v3 | first, alone (done) | Everything above as compiling stubs; migration and validate; literal fixes; 7 fixtures regenerated to v3 with their PNGs unchanged; this doc. | core `model.rs, store.rs, lib.rs, error.rs`; geometry.rs, text.rs and wasm lib.rs until handover; test literals; `tests/data/v2_project.json`; `fixtures/projects/*.json`; `src/core/{types.ts, types.test.ts, ipc.ts, geometry.ts, sample-project.json}`; `src/test/fakeBackend.ts`; `src/parity-tests/protocol.ts`; TS literal fixes in `src/editor/**`; `e2e/parity-page.spec.ts` |
| **C1** Core geometry + wasm | after C0, with C2–C5 | Arch and blob masks; `frame_geometry`; `crop.rs`; `layout.rs` with ~10 templates; `cut_check_rects`, `text_cut_issues_ink`, `layer_decode_size`, `blur_source_size`; wasm and geometry.ts. | `geometry.rs, layout.rs, crop.rs, frame.rs`, `carousel-wasm/src/lib.rs`, `src/core/geometry.ts` (+test). Not `model.rs`, `render.rs`. |
| **C2** Core raster | after C0, with the others | The render order above; sticker and fill in `rasterize_layer`; `adjust.rs` (10 tables, blur, `image_preview`, exact resample after the cache); `fill.rs`; `stickers.rs` with resvg 0.46 and 15–20 of our SVGs. No frame/filter/blur ⇒ byte-identical. | `render.rs, adjust.rs, fill.rs, stickers.rs`, `assets/stickers/*`, `crates/carousel-core/Cargo.toml`, `Cargo.lock`. Not `geometry.rs`, `text.rs`, fixtures. |
| **C3** Shell, IPC, gc | after C0, with the others | `AppDirs::previews()`; gc sweeps previews (`previews_deleted`); `render_layer_preview`, `render_image_preview`, `measure_text` commands; IPC.md. | `platform.rs, gc.rs, tests/gc.rs`, `src-tauri/src/{commands,lib,state}.rs`, `docs/IPC.md` |
| **C4** Preview path + parity harness | after C0, with the others | draw.ts frame clip and paper; one bitmap branch for text, sticker, fill (`LayerBitmap`, `TextBitmap` alias); `previewSources.raster(layer)`; derived images for `adjust`; `forScale().raster` renders when nothing is cached (blank thumbnails); render_fixture writes `layer_<id>.png`, `image_<id>.png`; parity page and spec pass `rasters`, `adjusted`. | `src/editor/{draw.ts, draw.test.ts, previewSources.ts(+test), LayerShape.tsx}`, `src/parity-tests/{main.tsx, compare.ts}`, `e2e/parity.spec.ts`, `examples/render_fixture.rs`. Not `Canvas.tsx`, `gestures.ts`. |
| **C5** Phase 1 finish | after C0, with the others | Keyboard reveal; tiny-text double tap; Seam Safe on ink (`measure_text`, ink cache, export gate waits); Grid tab; add slide and remove last slide. | `src/editor/{view.ts, gestures.ts}`(+tests), `src/editor/text/*`, `src/editor/seam/*`, `src/preview/*`, `src/editor/{layerOps.ts(+test), OverviewStrip.tsx, EditorScreen.tsx}`, core `text.rs`, `tests/text_fit.rs` |
| **C6** Fixtures + T3 | after C1, C2, C4 | `gen_fixtures` adds `collage, frames, fills, stickers, filters` (each across a seam with an unfiltered marker image); `EXPECTED`; decode-size test uses `layer_decode_size`; 5 new PNGs checked by eye; Results here; PLAN.md status. | `examples/gen_fixtures.rs`, `tests/seam.rs`, new fixture JSONs, PNGs and images, this doc's Results, `docs/PLAN.md` |

Merge C1 first: frame and mask path semantics (even-odd) are the riskiest seam (C1 ↔ C2/C4). The raster
order must match in render.rs and draw.ts (C2 ↔ C4). Command names and cache keys must match (C3 ↔ C4).
The ink map is in local px (C5 ↔ C1).

Cut order if time runs short: grain → radial → torn → blob 2/3 → filter amount slider → 3-slide
templates → sticker tint → remove slide → Grid tab. Never cut: the v3 migration, parity fixtures,
filters with core previews, the thin/polaroid/film frames, crop-in-frame, the blurred background,
stickers.

## Verification

- Free: `cargo test -p carousel-core -p carousel-wasm`, `cargo clippy --workspace --all-targets -- -D warnings`,
  `cargo build -p carousel-core --no-default-features`, `cargo tree -p carousel-core -e normal | grep -Ei 'tauri|wry|tao'`
  (empty), no second tiny-skia in `cargo tree -p carousel-core -e normal -d`, `pnpm wasm`, `pnpm typecheck`,
  `pnpm vitest run`, `pnpm build`, `pnpm test:parity`. The 7 existing expected PNGs stay byte-identical.
  After any workspace cargo build: `git checkout -- src-tauri/gen/schemas/acl-manifests.json`.
- Android (gated): `cargo build -p carousel-core --target aarch64-linux-android` with resvg; APK growth
  ≤ 1.5 MB.
- Emulator and phone (gated): upgrade from a Slice B project; memory with a canvas-wide fill or blurred
  background (≤ 350 MB export); filter and sticker look check.

## Risks

1. **No downgrade.** A Slice B APK reads a v3 file as `NewerSchema` and leaves it alone (never renamed).
   Don't reinstall the Slice B APK after C.
2. The filter table after resampling drifts at edges (T3 measures flat areas).
3. Canvas-wide fill or blur rasters cost memory; needs the phone.
4. resvg is pinned at 0.46 (tiny-skia 0.11.4).
5. Derived-image latency when a filter or blur changes.
6. Ink Seam Safe falls back to the box, so it is never worse than Slice B.

Rollback: one commit per lane, revert in reverse order, but keep the v3 reader (`model.rs`, `store.rs`)
since devices may already hold v3 files.

## Results / status

**C0–C6 built 2026-12-23; every free check and T3 (12 fixtures) green on the Mac. Passed on the emulator
2026-12-23 after one fix (see "Emulator run"). Not yet run on the phone.**

### C0

- Schema v3, `migrate_v2_to_v3`, the `validate` additions and `Error::InvalidArgument`.
- New modules `layout.rs`, `crop.rs`, `frame.rs`, `stickers.rs`, `adjust.rs` (not behind `engine`, pixel
  parts gated item by item) and `fill.rs` (behind `engine`), all stubs as marked above.
- `render::layer_preview` (final dispatch); `render.rs` skips sticker and fill layers and ignores frame
  and adjust, so every existing render is unchanged.
- wasm bindings and `geometry.ts` / `ipc.ts` wrappers for every new function.
- `tests/data/v2_project.json` (Slice B's `hidden.json`); migration tests v1 → v3, v2 → v3, a v3 field
  in a v2 file is kept, and a v4 file is `NewerSchema` and left untouched.
- The 7 fixture JSONs regenerated at v3; no expected PNG or fixture image changed.

Deviations from the plan:

| What | Why |
|---|---|
| `TextInk` is in `model.rs`, not `text.rs` | wasm has no `engine` and needs it for `text_cut_issues_ink` |
| `frame_geometry` and `FrameGeometry` are in `frame.rs`, not `geometry.rs` | Keeps frames in one module C1 owns |
| `Error::InvalidArgument` added | `layout_cells` needs an error for an unknown id or a span past the last slide |
| Catalogue structs use `&'static str` and are `Serialize` only | They are compiled-in tables, never read from JSON |
| `layer_preview` sizes sticker and fill rasters with `text::text_raster_size` and caps them at `MAX_TEXT_PIXELS` | One size rule for every core-drawn layer, as P9 asks |
| `GcReport.previewsDeleted` is in `types.ts` only | `gc.rs` is C3's; the Rust field lands with the sweep |
| `tests/gc.rs` got a literal fix (`adjust`, `frame`) | It would not compile otherwise; C3 owns the file from here |
| `cut_check_rects`, `layer_decode_size` and `blur_source_size` have no wasm binding | Not in the §4 wasm list; the shell and export call them directly |

### Tests (C0, 2026-12-23, Mac)

- `cargo test -p carousel-core -p carousel-wasm`: 135 passed (core 128: 63 unit + cache 7, gc 8,
  import 9, migration 6, projects 6, seam 5, store 13, text_fit 11; wasm 7).
- `cargo clippy --workspace --all-targets -- -D warnings`: clean. `cargo build -p carousel-core
  --no-default-features`: builds. `cargo tree -p carousel-core -e normal | grep -Ei 'tauri|wry|tao'`: empty.
- `pnpm typecheck`: clean. `pnpm vitest run`: 250 passed in 25 files. `pnpm build`: builds (chunk-size
  warning only). `pnpm test:parity`: 13 passed (5 editor touch, parity page, 7 fixtures).
- `git status` on `tests/fixtures/expected` and `tests/fixtures/images`: no changes.

### C6

Five new fixtures from `gen_fixtures`, each with a layer across a seam and the unfiltered, unframed marker
(`marker-plain`, or `marker-bottom` in `collage`) so T3 checks placement in every one:

| Fixture | Covers |
|---|---|
| `collage` | `layout_cells`: `split2h` on slide 1 and `bridge2` on slides 2–3 (wide cell across seam 2), gap 24, margin 48; every photo `cover_crop`; a rounded, an arch and a blob (variant 1) mask |
| `frames` | thin on a rounded mask across seam 1, film, polaroid rotated −6° across seam 2, torn |
| `fills` | `bg-linear` (20°) covering the canvas at the bottom; radial across seam 1; paper rotated 4°; grain across seam 2 |
| `stickers` | star, heart, curved arrow tinted, sparkle rotated 25° across seam 1, cloud at 0.6 opacity, striped tape rotated −12° across seam 2, speech bubble; boxes at the catalogue aspect |
| `filters` | a canvas-wide blurred background (`bg-blur`, blur 0.025, locked); mono, golden, vivid and noir at 1, warm, film and vintage at 0.5; golden across seam 1, film across seam 2 |

One new synthetic image, a 960×720 landscape (sky, sun, two hills; integer maths only, so its bytes and
id are the same everywhere): it is larger than the 640 px blur source at 0.025, so the blurred background
decodes small. `tests/seam.rs`: the 5 are in `EXPECTED`; the decode-size test now expects
`geometry::layer_decode_size`; a new test checks the blurred background decodes at
`blur_source_size` (640×480), below its sharp `required_decode_size` (960×720), and is never requested sharp.
The 5 expected PNGs were checked by eye: masks and frames in place, film holes see-through, stickers
upright, tinted and faded as set, the filters distinct, every seam continuous.

T3 (`pnpm test:parity`, Chromium, per slide 1/2/3; MAE R/G/B over flat pixels, worst 32 px tile):

| Fixture | Slide 1 | Slide 2 | Slide 3 | Markers |
|---|---|---|---|---|
| `collage` | 0.046/0.029/0.012, 0.25 | 0.112/0.224/0.099, 0.59 | 0.135/0.234/0.103, 0.59 | 4/0/0 |
| `frames` | 0/0/0, 0.00 | 0.051/0.088/0.039, 0.59 | 0.024/0.014/0.008, 0.31 | 4/2/0 |
| `fills` | 0/0/0, 0.00 | 0/0/0, 0.00 | 0.157/0.157/0.157, 0.56 | 4/0/0 |
| `stickers` | 0/0/0, 0.00 | 0/0/0, 0.01 | 0/0/0, 0.01 | 4/1/0 |
| `filters` | 0.135/0.086/0.094, 0.51 | 0.173/0.126/0.128, 0.61 | 0.199/0.151/0.131, 0.63 | 4/0/0 |

Every limit holds (MAE ≤ 2, worst tile ≤ 2, markers ±1 px) with no limit changed; the 7 old fixtures
read as before. The filter edge drift (P3) does not show: no filter fixture has a worst tile above 0.63.

Noticed:
- `fills.png` is 4.6 MB: C2 dithers gradients, and a dithered canvas-wide gradient barely compresses.
- The heart sticker's red (#e63946) is 93.7 from pure red, inside T3's marker distance (96), so T3
  treats it as a red marker (matched in both renders). Harmless here; a future fixture with a thin red
  stroke could split into blobs differently in the two renders.

### Tests (C6, 2026-12-23, Mac)

- `cargo test -p carousel-core -p carousel-wasm`: all passed (seam 6). `cargo clippy --workspace
  --all-targets -- -D warnings`: clean.
- `pnpm wasm`, `pnpm typecheck`: clean. `pnpm vitest run`: 304 passed in 25 files. `pnpm build`: builds
  (chunk-size warning only). `pnpm test:parity`: 21 passed (8 editor touch, parity page, 12 fixtures).
- The 7 old expected PNGs, the 3 old fixture images and the 7 old fixture JSONs: sha-256 unchanged.

### Emulator run (2026-12-23, release APK, AVD `carousel_4gb`)

APK 15.5 MB (Slice B: 14.7 MB, so resvg and the stickers add 0.8 MB, inside the 1.5 MB budget). No
INTERNET permission. Installed over Slice B with its projects in place.

| Check | Result |
|---|---|
| v2 → v3 upgrade | The Slice B project opened as before; nothing renamed `.corrupt-*` |
| Add slide | 3 → 4 slides, one undo step. **Bug:** the view stayed on slide 1 (counter said 4 / 4). Fixed, see below |
| Undo | Back to 3 slides |
| Layers thumbnails | Text rows show their text ("Hello seam again", "Seamless"); no blank thumbnails |
| Grid tab | Post · Grid tabs; tile 1 is slide 1 with the carousel badge, the rest neutral |
| Double tap text | Opens Edit text |
| Keyboard | With the keyboard up, the text pans above the sheet; Done puts the view back |
| Seam Safe (ink) | Text dragged so its letters cross seam 1 → amber seam, badge, Fix seam; undo clears it |
| Export | 3 slides, 1080 × 1440, quality report; no gate when nothing is cut |

Found and fixed in the same run: **Add slide did not move the view.** The canvas re-reports the same frame
after the project changes, and `setFrame` always stopped the running animation, cutting short the
`goToSlide` that "Add slide" had just started. `setFrame` now returns early when nothing changed. A vitest
in `view.test.ts` fails before the fix and passes after; the APK above predates the fix.

Not seen on the emulator: Phase 2 features (no UI until Slice D); phone memory with a canvas-wide fill or
blurred background.
