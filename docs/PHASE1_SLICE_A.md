# Phase 1 · Slice A: plan (approved 2026-12-22)

Slice A turns the Phase 0 test screen into a real, dark, touch-first app with three screens: **Projects**,
**Editor** (one slide at a time, undo, snapping) and **Export done**. Slice B (text tool, layers sheet,
Seam Safe v1, Instagram preview) comes next and must fit into the same structure.

**Owner decisions:** dark editor · default size 3:4 (`DEFAULT_ASPECT`, one constant; 4:5 if Instagram
crops 3:4) · default 3 slides (2–20) · **tap to select, then drag** (a drag on an unselected photo pans or
swipes) · undo = named steps stored as snapshots · built in lanes, tested on the owner's phone.

Every Phase 0 guarantee still holds: T2 seams pixel-exact, T3 preview/export parity, memory ≤ 350 MB,
10-slide export ≤ 8 s, ≥ 50 fps, autosave ≤ 1 s, and the code-review fixes (failed autosave never drops
work, stale export cleared, partial import, all-or-nothing gallery save).

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Projects: the folder is the index.** `list_summaries` reads each project's JSON (project.json → `.tmp` → `.bak`; none parse → `damaged: true`). Listing never writes `.session` or renames files. Rename/duplicate reuse atomic `save_project`. Duplicate shares assets (content-addressed). Thumbnails are a cache: `<cache>/project-thumbs/<id>_<modifiedMs>.jpg`, 360 px, slide 0 via `render_slide`, made lazily one at a time. Delete-with-undo is a 5 s delay in the UI (committed on timeout, background, another delete or opening a project); a kill inside 5 s keeps the project. gc stays startup-only. Startup reopens `localStorage["carouselStudio.lastOpen"]` or an unclean project, else shows Projects. | No second source of truth to fall out of sync after a crash; ~1 ms per project. |
| D2 | **Undo: named commands, stored as snapshots** of the immutable Project (`{label, before, after}`, 200 entries). One gesture = one entry (`beginGesture`/`endGesture`). Undo/redo bump `editSeq` (autosave) and clear the export. History lives per project id while the app is open; reused on reopen only if the disk project is JSON-equal to its present. | Layers are replaced, not mutated, so a snapshot is a few KB; no hand-written inverse per op (Slice B adds many ops). |
| D3 | **Navigation: no router.** `src/app/nav.ts` (zustand `screen` + `history.pushState`). Android back → `webView.goBack()` (wry 0.58.2 `WryActivity.kt`). Async leave guard can refuse (failed autosave). | ~60 lines, back button for free. |
| D4 | **View transform ≠ layer transform.** View `{scale,tx,ty}` is passed as the `view` matrix to the unchanged `drawLayer`; layer edits write the model only. Pure routing: tap selects topmost / clears; 1-finger drag on the *selected* layer moves it, otherwise pans and settles on the nearest slide; pinch on a photo scales/twists it, on empty canvas zooms the view. Corner handle = scale, knob = rotate (one-finger + mouse path). Off-screen layers skipped; strip uses `PreviewSources.forScale`. | draw.ts unchanged → T3 still measures what the user sees. |
| D5 | **Snapping in carousel-core `geometry.rs`, exposed via wasm.** Threshold 8 screen px → `8 / view.scale` world px. AABB of the rotated layer. Rotation snaps to k·90° within 4°. No scale snapping in Slice A. | "No geometry maths in TS" rule; reusable by a Flutter UI; Rust tests. |
| D6 | **Dark theme: plain CSS variables** (`src/ui/theme.css`, `color-scheme: dark`), in-repo SVG icons, own Sheet/Snackbar on @use-gesture. Android theme forced dark; dark `index.html` background. | Zero new dependencies. |
| D7 | **No schema change.** `SCHEMA_VERSION` stays 1. Background opacity: `validate` rejects `a != 255`; `parse_project` repairs `a := 255` with a warning first. Slice B does one v1→v2 migration (text `weight`, layer `locked`/`hidden`). | Phase 0 and Slice A APKs read each other's projects. |
| D8 | **Quality report facts from the core:** `ExportReport` gains `width, height, fileBytes[], jpegQuality`. Export-done thumbnails are decoded one at a time and shrunk. | Ten full-size `<img>` would add ~60 MB to a 269 MB peak. |

## Contracts

### Rust core
```rust
// store.rs (L1)
pub const MAX_NAME_CHARS: usize = 80;
#[derive(Clone, Debug, PartialEq, serde::Serialize)] #[serde(rename_all = "camelCase")]
pub struct ProjectSummary { pub id: String, pub name: String, pub aspect: Aspect, pub slide_count: u32,
  pub layer_count: u32, pub modified_ms: u64, pub unclean_shutdown: bool, pub damaged: bool }
pub fn list_summaries(dirs: &AppDirs) -> Result<Vec<ProjectSummary>>;            // newest first
pub fn read_summary(dirs: &AppDirs, id: &str) -> Result<ProjectSummary>;
pub fn rename_project(dirs: &AppDirs, id: &str, name: &str) -> Result<ProjectSummary>; // trim, 1..=80 chars, no control chars
pub fn duplicate_project(dirs: &AppDirs, src_id: &str, new_id: &str) -> Result<ProjectSummary>;

// thumbs.rs (new, `engine` feature; L1)
pub const PROJECT_THUMB_WIDTH: u32 = 360;
pub fn project_thumbnail(dirs:&AppDirs, id:&str, images:&dyn ImageProvider, fonts:&FontSet) -> Result<PathBuf>;
pub fn remove_project_thumbnails(dirs:&AppDirs, id:&str) -> Result<u64>;
pub fn sweep_orphan_thumbnails(dirs:&AppDirs) -> Result<u64>;   // called from gc::sweep
// platform.rs: AppDirs::project_thumbs() -> <cache>/project-thumbs
// export.rs ExportReport += width: u32, height: u32, file_bytes: Vec<u64>, jpeg_quality: u8

// geometry.rs (L2; not behind `engine`, so wasm gets it)
#[serde(rename_all="camelCase")] pub enum SnapAxis { X, Y }        // X = vertical guide at x = pos
#[serde(rename_all="camelCase")] pub enum SnapKind { Seam, SlideCentre, CanvasEdge }
#[serde(rename_all="camelCase")] pub struct SnapGuide { pub axis: SnapAxis, pub pos: f64, pub kind: SnapKind }
#[serde(rename_all="camelCase")] pub struct SnapResult { pub dx: f64, pub dy: f64, pub guides: Vec<SnapGuide> }
pub fn snap_move(aspect: Aspect, slide_count: u32, t: &Transform, threshold: f64) -> SnapResult;
pub fn snap_rotation_deg(deg: f64, threshold_deg: f64) -> f64;   // to k·90°
```
`snap_move`: the layer's axis-aligned left/centre/right (x) snap to seams `i·w`, slide centres `(i+½)·w`,
canvas edges `0, N·w`; top/middle/bottom (y) to `0`, `H/2` (SlideCentre), `H`. Each axis on its own,
nearest wins; tie: Seam > CanvasEdge > SlideCentre. `guides` = every target hit at the chosen offset.

wasm (L2): `snap_move(aspect:&str, slide_count:u32, transform_json:&str, threshold:f64) -> Result<String,JsError>`
(SnapResult JSON) and `snap_rotation_deg(deg:f64, threshold:f64) -> f64`.

### IPC (src-tauri, L1; every id checked with `check_id`)

| command | args | returns |
|---|---|---|
| `list_project_summaries` | `{}` | `ProjectSummary[]`, newest first |
| `rename_project` | `{ id, name }` | `ProjectSummary` |
| `duplicate_project` | `{ id }` | `ProjectSummary` (new id from `new_project_id`) |
| `delete_project` | `{ id }` | `null` (also removes its thumbnails; no gc) |
| `project_thumbnail` | `{ id }` | `string` path (serialised by a `thumbs: Mutex<()>` in state.rs) |
| `export_project` | unchanged | report gains `width, height, fileBytes, jpegQuality` |

`list_projects` stays for compatibility.

### TypeScript
- `src/core/types.ts` (L0): `ProjectSummary`; `SnapAxis = "x"|"y"`; `SnapKind = "seam"|"slideCentre"|"canvasEdge"`; `SnapGuide`; `SnapResult`; `ExportReport` += `width, height, fileBytes, jpegQuality`.
- `src/core/ipc.ts` (L0): `listProjectSummaries()`, `renameProject(id,name)`, `duplicateProject(id)`, `deleteProject(id)`, `projectThumbnail(id): Promise<string>`.
- `src/core/geometry.ts` (L2): `snapMove(aspect, slideCount, t, threshold): SnapResult`, `snapRotation(deg, thresholdDeg): number`.
- `src/editor/history.ts` (L0):
  ```ts
  export const HISTORY_LIMIT = 200;
  export interface HistoryEntry { label: string; before: Project; after: Project }
  export interface History { past: readonly HistoryEntry[]; future: readonly HistoryEntry[] }
  export const emptyHistory: History;
  export function record(h: History, e: HistoryEntry): History;            // clears future, caps past
  export function undoStep(h: History): { history: History; project: Project; label: string } | null;
  export function redoStep(h: History): { history: History; project: Project; label: string } | null;
  ```
- `src/editor/store.ts` (L0), additions (existing fields and `setTransforms`/`scheduleTransform` keep their signatures):
  ```ts
  canUndo: boolean; canRedo: boolean; undoLabel: string | null; redoLabel: string | null; gestureActive: boolean;
  applyEdit(label: string, fn: (p: Project) => Project): void;  // no-op if fn returns same object
  beginGesture(): void; endGesture(label: string): void; cancelGesture(): void;
  undo(): void; redo(): void; unloadProject(): void;
  addLayers(layers: Layer[], label?: string): void;               // now an applyEdit
  export function flushScheduledTransforms(): void;
  ```
- `src/app/nav.ts` (L0):
  ```ts
  export type Screen = { name: "projects" } | { name: "editor"; projectId: string } | { name: "export"; projectId: string };
  export const useNav: UseBoundStore<StoreApi<{ screen: Screen }>>;
  export function installNav(initial: Screen): () => void;
  export function navigate(to: Screen, opts?: { replace?: boolean }): Promise<boolean>;
  export function goBack(): void;
  export function setLeaveGuard(g: ((from: Screen, to: Screen) => Promise<boolean>) | null): void;
  ```
- `src/app/session.ts` (L0 moves code here, then L5 owns): `startup(sources)`, `openProject(id, sources)`, `createProject(aspect, slideCount, sources)`, `leaveEditor(): Promise<boolean>`.
- `src/export/actions.ts` (L0 moves, then L5 owns): `exportNow()`, `exportAndShow()`, `saveToGallery()`, `share()`.
- `src/editor/actions.ts` (L4 owns): `importPhotos(sources, startSlide?: number)`, `stress(sources)`, `addText()`.
- `src/app/run.ts` (L0, frozen afterwards): `run(busy, job)`.
- `src/editor/view.ts` (L3):
  ```ts
  export interface View { scale: number; tx: number; ty: number }   // world → CSS px, screen only
  export const PEEK_PX = 24;
  export function fitSlide(box: {width:number;height:number}, aspect: Aspect, index: number): View;
  export function screenToWorld(v: View, x: number, y: number): [number, number];
  export function viewMatrix(v: View): Matrix;
  export const useView: UseBoundStore<StoreApi<{ view: View|null; currentSlide: number; goToSlide(i: number): void; fit(): void }>>;
  ```
- Components: `SlideCanvas({sources})` (src/editor/Canvas.tsx) and `OverviewStrip({sources})` (L3); `EditorScreen({sources})` (L4); `ProjectsScreen({sources})`, `ExportDoneScreen()` (L5). L0 writes stubs for the three screens.

## Lanes

| Lane | Goal | Owns | Runs |
|---|---|---|---|
| **L0** Contracts | All TS contracts; split `actions.ts` into session / export / editor / run (no behaviour change, review tests kept); history + gesture API in store; nav.ts; UI kit `src/ui/{theme.css, ui.css, Sheet.tsx, Snackbar.tsx, IconButton.tsx, icons.tsx}`; 3 screen stubs | types.ts, ipc.ts, store.ts, history.ts, src/app/*, src/export/actions.ts, src/editor/actions.ts (until handover), src/ui/*, stubs, split tests | first, alongside L1/L2 |
| **L1** Backend | store/thumbs contracts, `project_thumbs`, ExportReport fields, orphan-thumbnail sweep, opaque background, 5 commands, thumbnail lock, IPC.md. Stretch (cut first): PNG proxies for alpha | core store.rs, thumbs.rs, platform.rs, export.rs, gc.rs, lib.rs (import.rs stretch); tests store.rs, gc.rs, projects.rs; src-tauri commands.rs, lib.rs, state.rs; docs/IPC.md | parallel |
| **L2** Snapping | `snap_move`, `snap_rotation_deg`, wasm bindings, TS wrappers; a 3:4 fixture with a layer across a seam | geometry.rs, carousel-wasm lib.rs, src/core/geometry.ts(+test), examples/gen_fixtures.rs, new fixture files only | parallel |
| **L3** Canvas + gestures | SlideCanvas with peeking neighbours, swipe-settle, view zoom (fit…8×), culling; gestures.ts routing; selection handles; snap guides; OverviewStrip; `PreviewSources.forScale` | src/editor/{Canvas.tsx, view.ts, gestures.ts, OverviewStrip.tsx, previewSources.ts, canvas.css} + tests | after L0 |
| **L4** Editor chrome | EditorScreen (top bar, undo/redo, slide indicator, strip, selection bar, bottom toolbar as config, busy overlay); layerOps.ts; `importPhotos` places photos from the current slide (one entry "Add N photos"); plain-words import errors | src/editor/{EditorScreen.tsx/.css, Toolbar.tsx, SelectionBar.tsx, layerOps.ts, actions.ts, actions.test.ts (editor part)} | after L0 |
| **L5** Shell + Projects + Export done | App.tsx screen switch; session.ts startup/reopen/leave guard; ProjectsScreen, NewProjectSheet (`DEFAULT_ASPECT`, 3 slides default), menu + delayed delete; ExportDoneScreen; DevPanel (title tapped 7×); dark App.css, index.html, Android themes | src/App.tsx, App.css, main.tsx, index.html, src/app/session.ts, src/projects/*, src/export/*, src/dev/*, Android values{,-night}/themes.xml | after L0 |

Not to touch in any lane: `draw.ts`, `LayerShape.tsx`, `autosave.ts`, `byteLru.ts`, `render.rs`, `text.rs`,
`model.rs`, existing fixtures, `tests/seam.rs`.

## Verify

Free: `cargo test -p carousel-core -p carousel-wasm`, `cargo clippy --workspace --all-targets -- -D warnings`,
`cargo tree -p carousel-core -e normal | grep -Ei 'tauri|wry|tao'` (empty), `pnpm wasm && pnpm typecheck && pnpm vitest run && pnpm build`.

Then: `pnpm test:parity` (with the new 3:4 fixture), the APK (≤ 30 MB, no INTERNET), a recorded emulator
flow (new 3:4 ×5 → photos → swipe, strip, move with guides, scale/rotate, undo ×10 / redo → force-stop
mid-drag → relaunch reopens → export → report → save → share → back → thumbnail → duplicate, rename,
delete + undo → Android back on every screen), and a phone run (pinch/twist by hand, mem-poll while panning
20 photos and exporting 10, gfxinfo, reopen time of a 20-photo project, a real 3:4 post).

## Risks

1. Swipe vs move on full-bleed photos → routing is a tested pure function; tap-to-select rule.
2. Preview memory at slide zoom (bigger bitmap buckets) → off-screen culling; fallback 96 MB LRU on Android.
3. Fps with the view changing every frame → view-from-ref wrapper + `batchDraw` if needed.
4. Thumbnail cost (~300 ms each) → one at a time, cached, placeholder card.
5. Reopen cost: `proxy_info` re-hashes originals → measure on the phone; fast path for `assets/<hash>.orig`.
6. Instagram crops 3:4 → `DEFAULT_ASPECT` is one constant.

**Cut order if it grows:** PNG-alpha proxies → strip mini panorama (dots instead) → rotation snapping →
rotate handle → project thumbnails (coloured card) → rename. Never cut: undo, move snapping, Export done,
delayed delete, reopen-on-relaunch.
