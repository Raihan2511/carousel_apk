# Phase 1 · Slice B: text tool, layers, Seam Safe v1, preview

Slice B finishes the Phase 1 editor on top of Slice A ([PHASE1_SLICE_A.md](PHASE1_SLICE_A.md)): a text tool
you can style, a layers sheet, schema v2 (hidden / locked layers), a Seam Safe warning when text sits
on a cut with a one-tap fix, an Instagram-style swipe preview, and four Slice A polish fixes. Every
lane keeps T2 pixel-exact, T3 parity green, phone memory ≤ 300 MB (pan) / ≤ 350 MB (export), and the
app offline.

**How the preview gets text (verified):** `PreviewSources.text()` (`src/editor/previewSources.ts`)
asks the shell for `render_text_preview` (`src-tauri/src/commands.rs`), which calls
`text::render_text_layer(layer, scale)` and writes `<cache>/text/<hash>.png`; `draw.ts` draws that
bitmap inside the layer box. The cache key is `JSON([kind, width, height, scale])`, so new text fields
re-render automatically. Export uses `rasterize_text` (same layout, windowed). **Parity rule:** every
text style is drawn inside `text.rs` and stays inside the layer box. Nothing text-related goes into
draw.ts or Konva.

## Decisions

| # | Decision | Why |
|---|---|---|
| B1 | **Schema v2.** `Layer.locked`, `Layer.hidden`; text gains `weight: u16` (1..=1000, default 400), `outline: Option<TextOutline>`, `shadow: Option<TextShadow>`. Serde defaults **and** an explicit raw-JSON `migrate_v1_to_v2`. Opening a file with a *newer* schemaVersion returns `Error::NewerSchema` and never renames it to `.corrupt-*` or falls back to `.bak`. | Robust to old JSON in tests and wasm; still writes fields explicitly. Guards all future downgrades. |
| B2 | **Hidden** = drawn nowhere (export, thumbnails, editor, strip, preview), not hittable, ignored by Seam Safe, not selectable (hiding the selection deselects). Enforced only in `geometry::layers_on_slide` (core) and the first line of `drawLayer` (TS). **Locked** = drawn/exported normally; canvas taps and pinches pass through it; selectable from the Layers sheet only, then outlined with no handles, cannot move/scale/delete; duplicate/hide/reorder/unlock still work. The core ignores `locked`. | Two enforcement points keep preview = export. |
| B3 | **Text styles only in `text.rs`.** Outline = union of offset glyph-coverage stamps; shadow = one hard offset stamp (no blur). Effects drawn into an inset `m = outline.width + max(|dx|,|dy|)`; m = 0 is byte-identical to today. Outline width clamped ≤ 0.15·fontSize. | Pure function of position, so a windowed render still equals the crop of the full render. |
| B4 | **Text box sizing by the core.** `fit_text_box` sets width/height (wrap = max(box width, 0.9·slide width)); TS never measures text. Editing is one undo step: `beginGesture` → `liveEdit` per keystroke → `endGesture("Add text"/"Edit text")`, or `cancelGesture` for a new empty text. Corner/pinch scaling of text is baked at gesture end (fontSize, outline, shadow × k). | No geometry maths in TS; text grows instead of re-wrapping. |
| B5 | **Fonts:** static OFL TTFs. Inter 400/700 exists; add Playfair Display 400/700, Space Mono 400/700, Bebas Neue 400, Pacifico 400, each with its OFL licence. UI gets the list from IPC `list_fonts`; CSS `@font-face` only for picker labels. | Offline, free, swap is a file change. |
| B6 | **Seam Safe v1** is computed in the core (`text_cut_issues`) via wasm, on the box (AABB). Badge where text crosses a seam or canvas edge; the seam is highlighted; tapping the badge applies "Move text off seam" (one undo step). Export first shows "N texts sit on a cut" with Fix all / Export anyway. | Ink-based needs fonts in wasm. Box ≈ ink because the core shrinks the box to the text. |
| B7 | **Preview** is a nav screen `{name:"preview", projectId}` over the editor: scroll-snap pager, at most 3 live canvases, dots, "i/N". Drawn live with `drawLayer` + `PreviewSources` (same path T3 checks). Profile-grid crop tab is a stretch goal. | Instant, flat memory. Export-done thumbnails still show the real JPEGs. |
| B8 | **SelectionBar becomes a config array** like `TOOLBAR`. Forward/Backward move into the Layers sheet; ≤ 6 buttons. | |
| B9 | **Android back closes an open sheet first** (`pushBackHandler`). | |
| B10 | **gc sweeps `<cache>/text/*` at startup.** Typing adds one PNG per keystroke and it was never swept. | |

Trading away: ink-exact seam detection, blurred shadows, thick high-quality outlines, preview of JPEG
artefacts. Would change: box warnings firing on most centred multi-line text → ink rects from the
core; outlines lumpy at 15 % → cut outline; typing render > ~150 ms on the phone → debounce.

## Contracts

### Rust: `model.rs` (L0)

```rust
pub const SCHEMA_VERSION: u32 = 2;
pub struct Layer { /*…*/ #[serde(default)] pub locked: bool, #[serde(default)] pub hidden: bool }
LayerKind::Text { /*…*/ #[serde(default = "default_weight")] weight: u16,
                  #[serde(default)] outline: Option<TextOutline>, #[serde(default)] shadow: Option<TextShadow> }
#[serde(rename_all = "camelCase")] pub struct TextOutline { pub width: f32, pub color: Rgba8 }      // world px
#[serde(rename_all = "camelCase")] pub struct TextShadow  { pub dx: f32, pub dy: f32, pub color: Rgba8 } // hard, world px
```

Migration v1→v2 (store.rs, on raw JSON): each `layers[i]` gets `locked:false, hidden:false` if
missing; each text kind gets `weight:400, outline:null, shadow:null` if missing.
`MIGRATIONS = [migrate_v0_to_v1, migrate_v1_to_v2]`. `validate` adds weight in 1..=1000, outline
width finite and ≥ 0, shadow dx/dy finite (lenient; the renderer clamps). `error.rs` adds
`Error::NewerSchema { found: u32, supported: u32 }`; `open_project` returns it without renaming or
using `.bak`. `geometry.rs` (L0): `layers_on_slide` skips `hidden`.

### Rust: `text.rs` (L1)

```rust
#[serde(rename_all = "camelCase")] pub struct FontFamily { pub family: String, pub weights: Vec<u16> }
impl FontSet { pub fn faces(&self) -> Vec<FontFamily> }            // sorted by family
pub const MAX_OUTLINE_FRACTION: f32 = 0.15;
#[serde(rename_all = "camelCase")] pub struct TextFit { pub width: f64, pub height: f64, pub lines: u32 }
pub fn fit_text_box(layer: &Layer, min_wrap_width: f64, fonts: &FontSet) -> Result<TextFit>;
// wrap = max(|t.width|, min_wrap_width) − 2m; width = min(wrap + 2m, ceil(maxLine + 0.1·fontSize) + 2m);
// height = ceil(lines·lineHeight·fontSize) + 2m
```

`gc.rs`: `GcReport.text_previews_deleted: usize`; `sweep` empties `AppDirs::text_previews()` (new in
`platform.rs` = `<cache>/text`, also used by commands.rs), except files modified in the last
`TEXT_PREVIEW_GRACE_MS` (60 s; added at integration, see Results).

### Rust: `geometry.rs` (L2, not behind `engine`)

```rust
pub const SEAM_SAFE_PAD: f64 = 24.0; pub const CUT_EPS: f64 = 0.5;
pub enum CutKind { Seam, CanvasEdge }                               // camelCase
pub struct Cut { pub kind: CutKind, pub axis: SnapAxis, pub pos: f64 }
pub struct Nudge { pub dx: f64, pub dy: f64 }
pub struct CutCheck { pub cuts: Vec<Cut>, pub fix: Option<Nudge> }
pub struct LayerCuts { pub layer_id: String, pub cuts: Vec<Cut>, pub fix: Option<Nudge> }
pub fn cut_check(aspect: Aspect, slide_count: u32, t: &Transform, pad: f64) -> CutCheck;
pub fn text_cut_issues(project: &Project) -> Vec<LayerCuts>;  // visible text layers with ≥1 cut, bottom first
pub fn profile_grid_crop(aspect: Aspect) -> Rect;              // stretch: slide-local centre crop to 3:4
```

Rules: seam cut ⇔ `b.x < s−EPS && b.x+b.w > s+EPS`. Edge cut ⇔ a side pokes past the world by > EPS.
A layer wholly off canvas is not a cut. Fix: target slide = the one under the box centre; move the box
into `[k·w+pad, (k+1)·w−pad] × [pad, H−pad]` by the smallest shift; `None` if it doesn't fit.
Property: `cut_check(fixed).cuts` is empty. wasm: `cut_check(aspect, slide_count, transform_json, pad) -> String`,
`text_cut_issues(project_json) -> String`, `profile_grid_crop(aspect) -> String`.

### IPC (L1 implements; L0 adds ipc.ts wrappers)

| command | args | returns |
|---|---|---|
| `list_fonts` | `{}` | `FontFamily[]` |
| `fit_text_box` | `{ layer, minWrapWidth }` | `TextFit` |
| `gc_sweep` | unchanged | report gains `textPreviewsDeleted` |

### TypeScript (L0)

- `types.ts`: `SCHEMA_VERSION = 2`; `Layer += locked, hidden: boolean`; `TextKind += weight: number;
  outline: TextOutline | null; shadow: TextShadow | null`; mirrors of `FontFamily, TextFit, CutKind,
  Cut, Nudge, CutCheck, LayerCuts`; `GcReport.textPreviewsDeleted`. `sample-project.json` → v2.
- `ipc.ts`: `listFonts(): Promise<FontFamily[]>`, `fitTextBox(layer, minWrapWidth): Promise<TextFit>`.
- `store.ts`: `liveEdit(fn: (p: Project) => Project): void` — ignored unless `gestureActive`; no
  history step; bumps editSeq and clears the export.
- `nav.ts`: `Screen |= { name: "preview"; projectId }` (parents: projects, editor).
  `pushBackHandler(h: () => boolean): () => void` — hardware back and `goBack()` ask the newest
  handler first; `Sheet.tsx` registers one while open.
- `draw.ts`: `if (layer.hidden) return;` first statement of `drawLayer`.
- `SelectionBar.tsx` → `SELECTION_ACTIONS: {id, icon, label(l), visible(l, ctx), disabled?(l, ctx), run(l)}[]`:
  Edit text (text, not locked), Fix seam (has a fix), Duplicate, Delete (disabled when locked),
  Lock/Unlock, Deselect.
- `Toolbar.tsx`: text → `addTextAndEdit`, layers → `openLayersSheet`, preview →
  `navigate({name:"preview", projectId})`, export → `exportWithSeamCheck`; all `ready: true`.
- EditorScreen mounts `<TextSheet/>`, `<LayersSheet sources/>`, `<SeamSafeSheet/>`; App.tsx routes
  `preview` to `<PreviewScreen sources/>`.
- `textOps.ts`: `DEFAULT_FONT="Inter"`, `DEFAULT_FONT_SIZE=96`, `TEXT_WRAP_FRACTION=0.9`,
  `defaultTextLayer(cx, cy, slideW): Layer`, `scaleTextLayer(l, k): Layer` (same object if not text).
- Frozen stubs: `src/editor/text/textTool.ts` (`openTextSheet({layerId?})`, `editSelectedText()`,
  `addTextAndEdit()`) + `TextSheet.tsx`; `src/editor/layers/layersTool.ts` (`openLayersSheet()`,
  `toggleLockSelected()`) + `LayersSheet.tsx`; `src/editor/seam/seamSafe.ts` (`useSeamIssues():
  LayerCuts[]`, `moveSelectedOffSeam()`, `fixAllSeamIssues()`, `exportWithSeamCheck()`) +
  `SeamSafeSheet.tsx`; `src/preview/PreviewScreen.tsx`.
- `icons.tsx`: eye, eyeOff, lock, unlock, grip, warning, alignLeft/Center/Right.
- `layerOps.ts` (L4): `moveLayerTo(p, id, toIndex)`, `setLayerFlags(p, id, Partial<{locked, hidden}>)`
  (same object when nothing changes), `layerTitle(l)`; `duplicateLayer` resets locked/hidden.

## Lanes

| Lane | Runs | Goal | Owns |
|---|---|---|---|
| **L0** Contracts + schema v2 | first, alone | Everything marked L0 above, plus literal fixes so the repo compiles on v2. Fixture `hidden.json` (hidden opaque magenta rect + hidden text over a seam; a locked visible shape). Regenerate fixtures to v2 with images/expected PNGs unchanged. Copy a v1 file to `tests/data/v1_project.json`. | core `model.rs, store.rs, error.rs, geometry.rs` (until handover), test literals in `render.rs/text.rs`; `examples/{gen_fixtures.rs, render_fixture.rs}`; `tests/{store,projects,gc,seam}.rs`, new `tests/migration.rs`; `fixtures/projects/*.json`; `src/core/{types.ts, ipc.ts, sample-project.json, types.test.ts}`; `src/editor/{store.ts, draw.ts, SelectionBar.tsx, Toolbar.tsx, EditorScreen.*, textOps.ts, layerOps.ts, actions.ts, view.ts}` + tests; `src/app/nav.ts`; `src/App.tsx`; `src/ui/{icons.tsx, Sheet.tsx}`; `src/test/fakeBackend.ts`; `e2e/parity-page.spec.ts`; all stubs |
| **L1** Core text engine + fonts + IPC | after L0 | weight via `Attrs::weight`; outline/shadow stamping with inset m; `fit_text_box`; `FontSet::faces`; new fonts + OFL texts; gc text sweep; `list_fonts`, `fit_text_box` commands; IPC.md; `text_styles` fixture + expected PNG. No effects + weight 400 ⇒ byte-identical. | core `text.rs, gc.rs, platform.rs`, `tests/{gc.rs, text_fit.rs}`, `examples/gen_fixtures.rs`, `fixtures/projects/text_styles.json`, `fixtures/expected/text_styles.png`, `assets/fonts/*`, `src-tauri/src/{commands,lib,state}.rs`, `docs/IPC.md` |
| **L2** Seam Safe + canvas semantics | after L0 | Core cut geometry + wasm + geometry.ts; badges and seam highlight in the Canvas overlay; badge tap selects + fixes; export gate sheet; `useSeamIssues` memoised on the project. Hit testing skips hidden and locked; selected locked layer = outline, no handles, drag pans. Double-tap text → `editSelectedText()`. Text scale/pinch bakes via `liveEdit(scaleTextLayer)` before `endGesture`. Labels follow kind ("Move text"). Overlay order: seam highlight under snap guides, badges on top. | core `geometry.rs`, `carousel-wasm/src/lib.rs`, `src/core/geometry.ts`(+test), `src/editor/{Canvas.tsx, gestures.ts(+test), canvas.css}`, `src/editor/seam/*` |
| **L3** Text tool UI | after L0 | TextSheet: textarea, font picker (`listFonts`, labels via `@font-face`), weight chips (snap to nearest available), size slider, 10 swatches + `<input type=color>`, alignment, effect chooser (none/outline/shadow/both). Each change: `fitTextBox` (latest wins) → `liveEdit` keeping the centre. New text left empty cancels; existing text emptied → "Delete text". `previewSources.text` doesn't re-render mid-gesture when only box size changed (stretch old bitmap). Preview errors via `reportError`. | `src/editor/text/*`, `src/editor/textOps.ts`(+test), `src/editor/actions.ts`(+test), `src/editor/previewSources.ts` |
| **L4** Layers sheet | after L0 | Top layer first; 40 px thumbnails via `drawLayer`; titles; eye/lock toggles; drag-to-reorder by grip ("Reorder layers", one step); Duplicate/Delete per row (Delete disabled when locked); row tap selects + goes to its slide (hidden rows not selectable); `toggleLockSelected`. | `src/editor/layers/*`, `src/editor/layerOps.ts`(+test) |
| **L5** Instagram preview | after L0 | PreviewScreen: Instagram-like header with our own generic icons, scroll-snap pager at the project aspect, dots, "i/N", Back + Android back; paints only current ± 1 slides, sets `sources.pxPerWorld`, repaints on bitmap load. Stretch: Grid tab with `profileGridCrop`. | `src/preview/*` |
| **L6** Slice A polish | after L0 | OverviewStrip repaints ≤ every 200 ms during a gesture and once at its end; autosave errors in plain words (`AutosaveError` moves to errors.ts, re-exported from autosave.ts); project card subtitles not cut; first Export-done thumbnail not cut at x = 0. | `src/editor/{OverviewStrip.tsx, autosave.ts}`, `src/app/errors.ts`(+test), `src/projects/*`, `src/export/ExportDoneScreen.tsx`, `src/App.css` |

Cut order if Slice B grows: Grid tab → outline → custom colour input → layer thumbnails → drag
reorder (use up/down) → shadow. Never cut: weight, migration, hide/lock, the seam warning and fix,
the swipe preview.

## Verification

- Free: `cargo test -p carousel-core -p carousel-wasm`, `cargo clippy --workspace --all-targets -- -D warnings`,
  `cargo build -p carousel-core --no-default-features`, the `cargo tree … | grep -Ei 'tauri|wry|tao'`
  independence check (empty), `pnpm wasm`, `pnpm typecheck`, `pnpm vitest run`, `pnpm build`,
  `pnpm test:parity` (new fixtures `hidden`, `text_styles`). APK ≤ 30 MB; no INTERNET permission.
- Emulator script: upgrade path from a Slice A project; add/edit/delete text with one undo step each;
  corner-scale text (no re-wrap); drag text across a seam → badge → fix → undo; text wider than a
  slide → badge, no Fix; layers reorder/hide/lock/duplicate/delete/select, back closes the sheet;
  preview swipe; export gate → Fix all → export → pull images; force-stop mid-typing → text restored;
  polish checks.
- Phone (gated): mem-poll while swiping preview of 10 slides / 20 photos (≤ 300 MB) and exporting
  (≤ 350 MB); typing latency ≤ 150 ms per keystroke; pinch on text.

## Risks

1. **No downgrade.** A Slice A APK can't open a v2 file and renames it `.corrupt-*` (data survives,
   manual recovery). Don't reinstall the Slice A APK after B. `NewerSchema` protects every later version.
2. The soft keyboard may resize the WebView and refit the canvas.
3. Typing churn: one render + PNG per keystroke (one render in flight per layer; gc sweep).
4. Box-based false positives on rotated or centred multi-line text.
5. Stamped outlines may look lumpy near the 15 % cap.
6. Font licences: commit each OFL text; APK grows ~2.5 MB.
7. The export gate nags when text is meant to span slides ("Export anyway").
8. The 3:4 profile-grid aspect is unconfirmed (one constant).

Rollback: one commit per lane, revert in reverse order — but keep the v2 reader (model.rs, store.rs)
since devices may already hold v2 files.

## Results / status

**Built 2026-12-23. Every free check and the T3 parity test pass on the Mac. Not yet run on the emulator or the phone.**

### What was built

- **Schema v2** (L0): `locked` and `hidden` on every layer; text `weight`, `outline`, `shadow`. Serde
  defaults plus an explicit `migrate_v1_to_v2`; a file from a newer app returns `Error::NewerSchema`
  (shown as "made with a newer version… update the app") and is never renamed or replaced by `.bak`.
  Fixture `hidden.json` and a v1 sample in `tests/data/v1_project.json`.
- **Text engine** (L1): weights through CSS-style matching; outline (dilated coverage) and hard shadow
  drawn inside the box with inset `m`; `fit_text_box`; `FontSet::faces`; Playfair Display 400/700,
  Space Mono 400/700, Bebas Neue 400 and Pacifico 400 with their OFL texts; `list_fonts` and
  `fit_text_box` commands; gc sweeps `<cache>/text`. Fixture `text_styles.json`.
- **Seam Safe v1** (L2): `cut_check`, `text_cut_issues`, `profile_grid_crop` in the core and wasm;
  badges and cut highlights on the canvas; badge tap = "Move text off seam" (one step); Fix seam in the
  selection bar; export gate sheet with Fix all / Export anyway. Hidden and locked layers are never
  hit; a locked selection shows an outline and no handles; double tap on text edits it; text resize
  and pinch bake into the font size at the gesture's end.
- **Text sheet** (L3): text, font, weight chips, size, 10 swatches + custom colour, alignment, effect
  (none / outline / shadow / both). One undo step per session ("Add text" / "Edit text" / "Delete
  text"; an empty new text adds nothing). Latest fit wins; one text render in flight per layer; no
  re-render mid-gesture when only the box changed. Soft keyboard handled with `visualViewport`.
- **Layers sheet** (L4): top first, 40 px thumbnails, eye / lock, grip drag to reorder (one step),
  duplicate and delete per row, row tap selects and goes to the layer's slide.
- **Swipe preview** (L5): scroll-snap pager, at most 3 live canvases, dots and "i/N", Android back.
- **Slice A polish** (L6): overview strip repaints at most every 200 ms during a gesture; autosave and
  preview errors in plain words; project card subtitles on 2 lines; export strip scroll padding.

### Integration fixes

- `gc` keeps text previews modified in the last 60 s (`TEXT_PREVIEW_GRACE_MS`), and a cache hit in
  `render_text_preview` refreshes the file's mtime, so the startup sweep cannot delete a PNG the UI was
  just handed.
- Pacifico and Bebas Neue get a per-face `OVERHANG_PAD` (0.25 and 0.03 × fontSize) added to the inset
  `m` in both `fit_text_box` and `rasterize_text`: left- and right-aligned plain text in those faces is
  no longer clipped at the box edge. Faces without a pad (Inter, Playfair Display, Space Mono) render
  byte-identically; no existing expected PNG changed.
- Hidden layers' Layers-sheet thumbnails are drawn (in the dimmed row) so hidden photos can be told
  apart; hidden stays hidden everywhere composited.
- The preview opens on the slide the editor was showing.
- Slice A's Forward/Backward (`restackSelected`, `restackLayer`) removed: reordering lives in the
  Layers sheet (`moveLayerTo`).

### Deviations from the plan

| What | Why |
|---|---|
| Font picker labels use the nearest system face (Noto Serif, Droid Sans Mono, condensed sans, Dancing Script), not `@font-face` | The TTFs are compiled into the core (`include_bytes!`); the web side has no URL for them and a copy would ship every font twice |
| Shadow offset clamped per axis to `MAX_SHADOW_FRACTION` = 0.5 × fontSize | Bounds the effect margin `m`, like the outline's 0.15 cap |
| Unknown family → Inter; family matched case-insensitively; weights snap like CSS | cosmic-text only takes exact weights; an old or hand-edited file still renders |
| A locked text's Seam Safe issue has no fix in the UI (`fix = null`): outlined badge, no Fix seam, skipped by Fix all | Locked layers cannot move (B2); the warning and the gate still show it |
| Preview canvases are capped at 1 device px per world px | Beyond that a canvas only upsamples what the export has, at more memory |
| Overhang pad for Pacifico / Bebas Neue (integration, above) | Fixes the clipped swashes without touching other faces' pixels |
| Grid tab (profile-grid crop) not in the UI | Stretch goal; the core, wasm and `geometry.ts` have `profile_grid_crop` |

### Tests (2026-12-23, Mac)

- `cargo test -p carousel-core -p carousel-wasm`: 127 passed (core 122: 61 unit + cache 7, gc 8,
  import 9, migration 3, projects 6, seam 5, store 12, text_fit 11; wasm 5).
- `cargo clippy --workspace --all-targets -- -D warnings`: clean. `cargo build -p carousel-core
  --no-default-features`: builds. `cargo tree -p carousel-core -e normal | grep -Ei 'tauri|wry|tao'`: empty.
- `pnpm typecheck`: clean. `pnpm vitest run`: 242 passed in 25 files. `pnpm build`: builds (chunk-size
  warning only). `pnpm test:parity`: 8 passed (parity page + 7 fixtures, including `hidden` and
  `text_styles`).
- Expected PNGs: only `hidden.png` and `text_styles.png` are new; none of the existing ones changed.

### Known issues

1. **Seam Safe is box-based**: centred multi-line or rotated text can warn although no ink crosses
   the cut (risk 4). Ink rects from the core would fix it.
2. **Other faces' plain overhang**: measured over printable ASCII, Playfair Display's "f" overhangs its
   advance by up to 0.077 em on the right and Inter's "j" by up to 0.024 em on the left. With no
   effects (`m = 0`) a right-aligned line ending in Playfair "f", or a left-aligned line starting with
   Inter "j", can lose a pixel or two at that edge. Not given a pad, to keep their pixels and the
   existing fixtures unchanged.
3. **No downgrade**: a Slice A APK renames a v2 file to `.corrupt-*` (risk 1).
4. Picker labels may not look like the real faces on a phone without similar system fonts.
5. Outlines near the 15 % cap may look lumpy (risk 5); typing renders one PNG per keystroke (risk 3).
6. **With the keyboard up, the text being edited can sit behind the text sheet** (the view does not pan
   the text above the sheet). Seen on the emulator; next polish step.
7. A tiny selected text (box diagonal under ~44 px on screen) puts its centre within the handle hit
   radius, so a double tap there only keeps the selection.

### Emulator run (2026-12-23, release APK, AVD `carousel_4gb`)

APK 14.7 MB, no permissions (no INTERNET). Passed:

| Check | Result |
|---|---|
| Slice A → B upgrade | Installed over Slice A with 3 projects: all listed and opened, nothing renamed `.corrupt-*`; subtitles now two full lines |
| Seam Safe | Phase 0 text across seam 1 → amber seam + filled badge; tap → text moved fully onto slide 2; Undo restores; selection bar shows Fix seam |
| Text tool | "Hello seam", Playfair Display Bold, red → one step; box fitted to the text |
| Corner scale | Text grows on one line (no re-wrap); at full slide width the badge is outlined and Fix seam is absent |
| Layers | Top first, thumbnails, hide (row dimmed, layer gone from canvas, strip and export), drag reorder, back closes the sheet first |
| Preview | 1/3 → 2/3 swipe, dots, picture continues across the cut, back returns to the editor |
| Export gate | "1 text sits on a cut" → Fix all → 3 slides in 540 ms; Playfair Bold matches; first thumbnail no longer cut |
| Crash recovery | Force-stop while typing → "Restored your last edit" with the new text |

Found and fixed in the same run (Playwright touch test `e2e/editor-touch.spec.ts`, then re-checked on the
emulator):
1. **Double tap on text did nothing.** Root cause: the second tap opened the sheet, then the same tap's
   synthetic `click` hit the new full-screen backdrop and closed it. `Sheet` now closes on a backdrop
   click only if the press started on the backdrop.
2. **Text sheet covered the canvas.** Now a compact sheet (≤ 45 % of the visible height): textarea, tabs
   (Font · Weight · Size · Colour · Style), one sideways-scrolling row; transparent backdrop so the
   canvas stays visible.
3. **View didn't follow a Seam Safe fix.** The editor now goes to the slide the text lands on.

Not checkable with adb: pinch on text (phone).

### Left for the phone

- Phone (gated): memory while swiping a 10-slide / 20-photo preview (≤ 300 MB) and exporting
  (≤ 350 MB); typing latency ≤ 150 ms per keystroke; pinch on text; APK ≤ 30 MB with the new fonts.
