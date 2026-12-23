# Phase 2 · Slice D: the collage UI

Slice C built the collage kit in the core and proved preview parity for every piece of it ([PHASE2_SLICE_C.md](PHASE2_SLICE_C.md)):
- arch and blob masks
- frames (thin, film, polaroid, torn)
- 10 filters, blur
- fills (linear, radial, paper, grain)
- 18 stickers
- 10 layouts
- crop maths

Slice D is the UI that reaches all of it:
- a Layout sheet (collages)
- crop-in-frame
- a photo Style sheet (mask, frame, filter)
- a Background sheet
- a Stickers sheet

No new pixels are made in TypeScript. Every sheet edits the project through the layerOps helpers below, and draw.ts already draws the result. So T3 parity needs no new fixture. Every lane keeps:
- T2 pixel-exact
- T3 green
- the 8 editor-touch tests green
- the app offline

## Decisions

| # | Decision | Why / what loses |
|---|---|---|
| D-1 | **One tool sheet at a time, opened through the editor store** (`openSheet(kind, layerId?)`, `sheet`, `closeSheet`), not one zustand store per tool as the text and layers sheets have. | The toolbar, the selection bar and the canvas can open a sheet without importing the lane's module, and the "one sheet open" and "no sheet in crop mode" rules live in one place. Loses: unlike the others, these four don't follow the layers-sheet pattern. |
| D-2 | **Crop mode holds a draft** (`crop.draft`) in the store. The canvas draws the cropped layer with it, `commitCrop` records it as one step "Crop photo", and `setMode("edit")` drops it (Cancel). Undo and redo wait in crop mode. | A draft makes no history, saves nothing per frame, and makes Cancel trivial. A gesture-long `beginGesture`/`liveEdit` session (as the text sheet does) loses: the canvas's own drags begin and end gestures and would end the session. Loses: the overview strip shows the new crop only after Done. |
| D-3 | **The toolbar scrolls sideways; Export is pinned** at its end, outside the scroll. On a 360 px phone it shows about 4½ tools. The half-cut one shows the row scrolls. | 8 tools don't fit across 360 px at a usable size. Grouping into a "More" menu loses: an extra tap for Layout, Stickers or Background. |
| D-4 | **The background is a `bg-` layer** (P5). The editor keeps it at the bottom and locked. Its selection bar is Background, Delete (off while locked), Lock and Deselect; it has no Duplicate, since that would make a second layer covering the whole canvas. A blurred-photo background is an image layer with a `bg-` id, so the bar treats it as a background, not a photo (no Crop or Style). | Reuses the layer UI, as P5 intended. |
| D-5 | **A new sticker's longer side is 30 % of the slide width**, at its catalogue aspect. | Tall and wide stickers come out the same visual size. "Width = 30 %" loses: tall stickers would be huge. |
| D-6 | **`importAssets` takes `sources`** (`importAssets(sources, max)`, as in the plan). The D0 brief wrote it as `importAssets(max)`. | The picked photos must be registered with `PreviewSources` to be drawn; there is no global instance. Every sheet gets `sources` as a prop. |
| D-7 | **`upsertBackgroundLayer` sets a photo's crop itself** (`coverCrop` of the whole canvas). | The box is always the canvas, so only that crop is undistorted; a lane cannot get it wrong. |

## Contracts (frozen by D0)

Everything below exists and compiles. Stubs are marked. D1–D5 build against these signatures and never change them. **No D lane edits:**
- `store.ts`
- `layerOps.ts`
- `actions.ts`
- `Toolbar.tsx`
- `SelectionBar.tsx`
- `EditorScreen.tsx`/`.css`
- `src/ui/icons.tsx`

If a lane needs a change in one of these files, it reports it to the lead and does not edit the file.

### Store (`src/editor/store.ts`)

```ts
export type EditorMode = "edit" | "crop";
export interface CropSession {
  layerId: string;      // the image layer being cropped (selected)
  before: CropRect;     // its crop when crop mode began
  draft: CropRect;      // the crop as dragged so far: the canvas draws the layer with it
}
export type ToolSheet = "layout" | "style" | "background" | "stickers";
export interface OpenSheet { kind: ToolSheet; layerId: string | null }   // null: opened from the toolbar

// EditorState gains:
mode: EditorMode;                 // "edit" on load/unload
crop: CropSession | null;         // set exactly while mode === "crop"
sheet: OpenSheet | null;          // null on load/unload
setMode(mode: EditorMode, layerId?: string): void;
setCropDraft(crop: CropRect): void;
commitCrop(): void;
openSheet(kind: ToolSheet, layerId?: string | null): void;
closeSheet(): void;
export function jsonEqual(a: unknown, b: unknown): boolean;   // now exported (deep JSON equality, key order aside)
```

What each call does:
- **`setMode("crop", id)`** enters crop mode only for an unlocked, visible image layer. It does nothing:
  - without a project
  - during a gesture
  - when already in crop mode
  - for any other layer

  On entry it selects the layer, closes any tool sheet, and sets `crop = {layerId, before: crop, draft: crop}`.
- **`setMode("edit")`** leaves crop mode and drops the draft. This is Cancel. It makes no step.
- **`setCropDraft(c)`** only works in crop mode. It is live, makes no step and bumps no `editSeq`.
- **`commitCrop()`** leaves crop mode and records `draft` with `applyEdit("Crop photo", …)`. If nothing changed it makes no step.
- **`undo` and `redo`** are ignored while `mode === "crop"`, and the top bar disables them.
- **`openSheet`** does nothing without a project or in crop mode, and replaces any open tool sheet.
- **`patch`** cannot set `mode`, `crop` or `sheet`.

### layerOps (`src/editor/layerOps.ts`, pure)

```ts
export function layerNoun(l: Layer): string;          // "photo" | "text" | "shape" | "sticker" | "background" (any bg- layer, any fill)
export function updateLayer(p: Project, id: string, fn: (l: Layer) => Layer): Project;  // p itself if unknown id / fn returned l
export function setMask(l: Layer, mask: Mask | null): Layer;
export function setFrame(l: Layer, frame: Frame | null): Layer;
export function setAdjust(l: Layer, adjust: ImageAdjust | null): Layer;   // image only
export function setCrop(l: Layer, crop: CropRect): Layer;                  // image only
export function setTint(l: Layer, tint: Rgba8 | null): Layer;              // sticker only
export function coverCropOf(l: Layer): CropRect | null;                    // coverCrop(src, |box|); null if not an image
export interface ImageSource { asset: AssetId; width: number; height: number }   // ImportedAsset fits
export interface NewImageOptions { mask?: Mask | null; frame?: Frame | null; adjust?: ImageAdjust | null }
export function newImageLayer(src: ImageSource, rect: Rect, crop: CropRect, opts?: NewImageOptions): Layer;
export const STICKER_SIZE_FRACTION = 0.3;
export function newStickerLayer(info: StickerInfo, center: readonly [number, number], slideWidth: number,
                                tint?: Rgba8 | null): Layer;
export const BACKGROUND_ID_PREFIX = "bg-";
export type BackgroundKind = FillKind | ImageKind;
export function isBackgroundLayer(l: Layer): boolean;                     // id starts with "bg-"
export function backgroundLayer(p: Project): Layer | null;
export function upsertBackgroundLayer(p: Project, kind: BackgroundKind): Project;
export function removeBackgroundLayer(p: Project): Project;
export function solidBackground(p: Project, color: Rgba8): Project;       // project.background = color, no bg- layer
```

Shared rules:
- **Every setter** returns the layer or project itself when nothing changes. Values are compared as JSON, ignoring key order, so a project read back from disk compares equal. `applyEdit` then records no step.
- **`newImageLayer`**: `rect` is a world rect (top-left, unrotated), and the box fills it. For an undistorted photo, `crop` must have the rect's aspect: `coverCrop(src.width, src.height, rect.w, rect.h)`. The new layer is unlocked and visible, with opacity 1 and a new id.
- **`newStickerLayer`**:
  - centred on `center` (world px)
  - longer side = `0.3 × slideWidth`, at `info.aspect`; a bad aspect counts as 1
  - tint `null` unless given

**`upsertBackgroundLayer`** gives one `bg-` layer:
- at index 0
- locked, visible, opacity 1, normal blend, no mask, no frame
- box = the whole canvas (`worldSize`), unrotated
- a photo kind gets `crop = coverCrop(srcW, srcH, worldW, worldH)`

It replaces every existing `bg-` layer and keeps the first one's id. It returns `p` itself if that exact layer is already at the bottom.

### actions (`src/editor/actions.ts`)

```ts
export function importAssets(sources: PreviewSources, max: number): Promise<ImportedAsset[]>;
export function editLayer(id: string, label: string, fn: (l: Layer) => Layer): void;
export function addCollage(layers: readonly Layer[]): void;                       // "Add collage"
export function addSticker(info: StickerInfo, tint?: Rgba8 | null): string | null; // "Add sticker", selects it
export function setBackground(kind: BackgroundKind): void;                       // "Set background"
export function setSolidBackground(color: Rgba8): void;                          // "Set background"
export function removeBackground(): void;                                        // "Remove background"
```

**`importAssets`** picks up to `max` photos and imports them, but adds nothing to the project:
- It registers the photos with `sources` and shows "Picking…" / "Importing N…".
- Failures are logged, and the error line says how many failed, as `importPhotos` does.
- It resolves to the imported photos in pick order. It resolves to `[]` if the pick was cancelled or failed, or if another project opened meanwhile. It never rejects.

`importPhotos` now shares the same pick-and-import code; its behaviour is unchanged.

The other actions:
- **`editLayer`**: one step `label` (D3, D5). It makes no step if `fn` returns the layer itself or the id is unknown.
- **`addCollage`**: puts the layers on top of the stack in the given order, as one step. It selects nothing.
- **`addSticker`**: centres the sticker on the slide on screen (`useView.currentSlide`), selects it and returns its id.

Delete and Duplicate step names now use `layerNoun`, for example "Delete background" and "Duplicate sticker". `layers/layersTool.ts` does the same.

### Opening the sheets

| From | Calls |
|---|---|
| Toolbar "Layout" / "Stickers" / "Background" | `openSheet("layout" \| "stickers" \| "background")` (`layerId` null) |
| Selection bar "Style" (photo) | `openSheet("style", id)` |
| Selection bar "Sticker" (sticker) | `openSheet("stickers", id)`: recolour that sticker |
| Selection bar "Background" (`bg-` layer or any fill) | `openSheet("background", id)` |
| Selection bar "Crop" (photo) | `setMode("crop", id)` |

What the selection bar shows for each layer (at most six):
- **photo:** Crop, Style, Duplicate, Delete, Lock, Deselect. Crop and Style are hidden while the photo is locked.
- **text:** Edit text, Fix seam, Duplicate, Delete, Lock, Deselect.
- **sticker:** Sticker, Duplicate, Delete, Lock, Deselect.
- **background:** Background, Delete, Lock, Deselect.

Tested in `SelectionBar.test.ts`.

### Components (EditorScreen mounts them once; each shows nothing until opened)

```ts
// src/editor/collage/index.ts
export function LayoutSheet(props: { sources: PreviewSources }): JSX.Element;      // open: sheet?.kind === "layout"
// src/editor/style/index.ts
export function StyleSheet(props: { sources: PreviewSources }): JSX.Element;       // open: sheet?.kind === "style"
// src/editor/background/index.ts
export function BackgroundSheet(props: { sources: PreviewSources }): JSX.Element;  // open: sheet?.kind === "background"
// src/editor/stickers/index.ts
export function StickerSheet(props: { sources: PreviewSources }): JSX.Element;     // open: sheet?.kind === "stickers"
// src/editor/crop/index.ts
export function CropBar(props: { disabled?: boolean }): JSX.Element | null;        // in place of the toolbar while mode === "crop"
export function cropDrag(layer: Layer, crop0: CropRect, view: View, start: Point, now: Point): CropRect;  // stub: crop0
export function cropPinch(layer: Layer, crop0: CropRect, view: View, centre: Point, k: number): CropRect; // stub: crop0
```

Each folder exports the props type too (`LayoutSheetProps`, …, `CropBarProps`). EditorScreen imports from the folder's `index.ts`, so a lane can split its folder however it likes as long as the index keeps these names.

The stub sheets show a `Sheet` with a title and "Coming soon", close through `closeSheet`, and use the classes `layout-sheet`, `style-sheet`, `background-sheet` and `sticker-sheet`.

The stub `CropBar` already works:
- **Cancel** calls `setMode("edit")`; Android back does the same.
- **Reset** calls `setCropDraft(coverCropOf(layer))`.
- **Done** calls `commitCrop()`.

`cropDrag` and `cropPinch` are only called from D2's own files, so D2 may change their parameters. Nothing outside `crop/` and `Canvas.tsx` uses them.

### Icons (`src/ui/icons.tsx`)

New: `layout`, `sticker`, `background`, `crop`, `palette` (Style), `reset` (crop Reset). Sheets may use any icon; a new one goes through the lead.

## Lanes

| Lane | Runs | Goal | Owns |
|---|---|---|---|
| **D0** Contracts | first, alone (done) | Everything above: toolbar, selection bar, store, layerOps, actions, icons, stubs, this doc. | `src/editor/{Toolbar.tsx, SelectionBar.tsx(+test), EditorScreen.tsx/.css, store.ts(+test), layerOps.ts(+test), actions.ts(+test)}`, `layers/layersTool.ts` (noun only), `src/ui/icons.tsx` |
| **D1** Layouts | after D0, with D2–D5 | Layout sheet:<br>- diagrams drawn from `listLayouts()` cells<br>- picking N photos (`importAssets(sources, cells.length)`)<br>- `layoutCells(aspect, n, id, startSlide, gap, margin)`; templates that span slides start at the current slide, and one that would run past the last slide is shown disabled<br>- one `newImageLayer(asset, cell, coverCrop(...), {mask})` per cell, then `addCollage`<br>- corners square / rounded / arch; spacing 0, 16 or 32 | `src/editor/collage/*` |
| **D2** Crop-in-frame | after D0, with the others | In crop mode:<br>- a drag pans and a pinch zooms (`cropDrag`/`cropPinch` → `panCrop`/`zoomCrop` → `setCropDraft`)<br>- the canvas draws the cropped layer with `crop.draft`, and the whole photo ghosted outside its frame<br>- no move, scale or rotate, no handles, and taps don't change the selection<br>- a double tap on a selected unlocked photo calls `setMode("crop", id)`<br>- `CropBar` styling | `src/editor/{Canvas.tsx, gestures.ts, gestures.test.ts, canvas.css}`, `src/editor/crop/*` |
| **D3** Photo style | after D0, with the others | Style sheet for `sheet.layerId`:<br>- mask row: none, rounded, circle (ellipse on a square box), arch, 3 blobs<br>- frame row: none, thin, film, polaroid, torn, plus colour and size; choosing film, polaroid or torn clears the mask<br>- filter row: core-rendered 128 px thumbnails (`renderImagePreview`) loaded one after another, plus an amount slider (one step per drag: `beginGesture` → `liveEdit(updateLayer(...))` → `endGesture`)<br>- every other change is `editLayer(id, label, l => setMask/setFrame/setAdjust(...))` | `src/editor/style/*` |
| **D4** Background | after D0, with the others | Background sheet:<br>- solid colour (`setSolidBackground`)<br>- 8 gradient presets (`setBackground({type:"fill", fill: linear/radial})`)<br>- paper and grain<br>- blurred photo from the canvas (an image layer's `ImageSource`) or the gallery (`importAssets(sources, 1)`), blur 1 / 2.5 / 5 % (`adjust: {filter: null, amount: 1, blur}`)<br>- None (`removeBackground`)<br>- shows the current one (`backgroundLayer`) | `src/editor/background/*` |
| **D5** Stickers | after D0, with the others | Stickers sheet:<br>- grid by category from `listStickers()`, with core-rendered thumbnails (`renderLayerPreview` on a `newStickerLayer`) and tint swatches for tintable ones<br>- `layerId` null: a tap calls `addSticker(info, tint)`, which places the sticker, selects it and closes the sheet<br>- `layerId` set: recolour with `editLayer(id, "Recolour sticker", l => setTint(l, c))` | `src/editor/stickers/*` |

D2 is the only Slice D lane in `Canvas.tsx` and `gestures.ts`. No lane edits:
- Rust
- `draw.ts` or `previewSources.ts`
- `src/editor-tests/*`
- `e2e/*`

A lane that wants a touch test there asks the lead.

## Verification

Free:
- `pnpm typecheck`
- `pnpm vitest run`
- `pnpm build`
- `pnpm test:parity`: the 8 editor-touch tests, the parity page and the 12 T3 fixtures stay green.

Each lane adds unit tests for its pure parts (cell layouts, swatch lists, crop deltas in `gestures.test.ts` or `crop/*.test.ts`).

Emulator and phone (gated): one run per lane on the 360 px AVD:
- open each sheet
- one undo step per action
- Android back closes the sheet or cancels crop
- memory with a canvas-wide blurred background ≤ 350 MB at export

## Risks

1. **The background does not follow a slide count change.** `setSlideCount` keeps every layer as it was, so after "Add slide" the `bg-` layer stops short of the new slide. A later fix is to call `upsertBackgroundLayer(p, bg.kind)` in the add or remove slide step. That is OverviewStrip and layerOps, not a D lane.
2. **The Layers sheet can still move a layer below the background**, or unlock and delete it. It stays a `bg-` layer, and `upsertBackgroundLayer` puts it back at the bottom on the next change.
3. Crop mode relies on D2 to stop canvas gestures moving or deselecting the layer. Until D2 merges, the canvas still shows handles in crop mode and draws the project's crop, not the draft.
4. Filter thumbnail latency (D3): one `render_image_preview` per filter per photo.
5. A toolbar that scrolls hides Layers and Preview at first on 360 px. That is accepted (D-3); revisit after the phone run.

## Results / status

### D0 (2026-12-23, Mac)

Built: everything under Contracts. The stub sheets open and close, and the crop bar's Cancel, Reset and Done work. Screenshots at 360 × 740 checked by eye:
- the toolbar scrolls with Export pinned
- the photo selection bar shows six actions
- the crop bar
- the Background stub sheet

Deviations from the brief:

| What | Why |
|---|---|
| `importAssets(sources, max)`, not `importAssets(max)` | The photos must be registered with `PreviewSources` to draw (D-6); the plan had `sources` |
| Crop mode keeps a draft, not live project edits | D-2. "The crop at entry" is kept (`crop.before`) for the sheet to show or compare |
| Added `updateLayer`, `setTint`, `coverCropOf`, `layerNoun`, `backgroundLayer`, `isBackgroundLayer`, `solidBackground`, `editLayer`, `setSolidBackground`, `removeBackground` | The lanes need them, and none may edit layerOps or actions |
| `newStickerLayer` takes an optional `tint` | D5 tints a sticker on adding |
| `SelectionBar.test.ts` (new) | Checks which actions each kind of layer gets, and the six-action limit |
| `reset` icon | The crop bar's Reset; D2 cannot edit icons.tsx |

Tests:
- `pnpm typecheck`: clean.
- `pnpm vitest run`: 339 passed in 26 files, up from 305 in 25:
  - store +9
  - layerOps +16
  - actions +5
  - SelectionBar +4 (new file)
- `pnpm build`: builds (chunk-size warning only).
- `pnpm test:parity`: 21 passed (8 editor touch, the parity page, 12 fixtures).

### D1–D5

Built 2026-12-23. Mac checks: 198 Rust tests, 426 vitest tests, clippy, typecheck, and 23 Playwright tests
(12 T3 fixtures, the parity page, 10 editor-touch).

- **D1 Layouts:** 10 templates drawn from the core's cells; corners and spacing options (margin = spacing).
  Templates that need more slides than are left are disabled.
- **D2 Crop:** drag and pinch act on `crop.draft`; the rest of the photo shows at 35 % outside the frame.
  The view stays fixed in crop mode. A double tap on a photo also opens it.
- **D3 Style:** Shape, Frame and Filter tabs. Picking a shape removes a film, polaroid or torn frame, and
  picking one of those frames removes the shape.
- **D4 Background:** 12 colours, 8 gradients, blurred photo (3 strengths), paper and grain.
- **D5 Stickers:** 18 stickers by category, 8 tints, recolour and swap in place.
- **Lead:** `resizeSlides` refits the background when a slide is added or removed.

### Emulator run (2026-12-23, release APK, AVD `carousel_4gb`)

APK 15.6 MB, no INTERNET permission. Passed: Add slide moves the view (the Slice C fix); Trio collage with
three picked photos; gradient and blurred-photo backgrounds; heart sticker; shape, polaroid frame and Warm
filter; crop drag and Done; Preview and Grid; edits kept after a reinstall; 4 slides exported in 2.1 s, and
exported slide 4 looks like the editor.

Fixed in the same run:
1. **The overview strip lost blocks of the panorama** once a canvas-wide background was set. The project,
   canvas and export were fine. The strip's cached canvas is now drawn on the CPU
   (`willReadFrequently`); four repaints with the same background were complete. The cause looks like GPU
   canvas drawing in the emulator's WebView, but that is not proven.
2. **Nothing hinted that Layers and Preview are off screen** in the toolbar: its right edge now fades.

Also passed on the final build: sticker recolour, paper texture, and Android back cancelling a crop.
No crash was found in the log.

Not tested yet: pinch in crop mode on a device, and everything on the phone, including memory with a
canvas-wide background.
Known issue: crop mode does not bring an off-screen photo into view.
