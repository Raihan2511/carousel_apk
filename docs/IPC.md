# IPC contract: React UI ⇄ Tauri commands (Phase 0 spike)

The UI (lane B, `src/`) and the shell (lane C, `src-tauri/`) both build against this file.
All payloads are JSON with camelCase keys, matching `carousel-core`'s serde types
(`crates/carousel-core/src/model.rs`, `import.rs`, `export.rs`, `store.rs`, `thumbs.rs`, `gc.rs`;
`TextInk` is in `model.rs`).
File paths are absolute app-private paths. The UI turns them into URLs with
`convertFileSrc(path)` from `@tauri-apps/api/core`.

| Command | Args | Returns | Notes |
|---|---|---|---|
| `pick_images` | `{ max: number }` | `PickedFile[]` = `{ path: string, mime: string }[]` | Android: Photo Picker (`PickMultipleVisualMedia`), each item copied to `<cache>/picked/`. Desktop: file dialog. Empty array if cancelled. |
| `import_files` | `{ paths: string[] }` | `ImportBatch` = `{ imported: ImportedAsset[], failed: { index, name, error }[] }` | Imports **one at a time** in order. A file that fails is listed in `failed` and the rest are still imported (successes keep request order). Each `ImportedAsset` has `proxyPath`, `width`, `height`, `decodeMs`, `totalMs`. |
| `proxy_info` | `{ assets: string[] }` | `ImportedAsset[]` | For assets a project already references (after restart). Rebuilds proxies the OS cleared. Missing originals are skipped. |
| `new_project` | `{ aspect: Aspect, slideCount: number }` | `Project` | Generates the id and saves right away. |
| `save_project` | `{ project: Project }` | `null` | Atomic autosave. The UI calls it 1 s after the last edit and on `visibilitychange → hidden`. |
| `open_project` | `{ id: string }` | `OpenedProject` = `{ project, recovery: Recovery \| null }` | Writes `.session`. |
| `close_project` | `{ id: string }` | `null` | Removes `.session`. |
| `list_projects` | `{}` | `string[]` | Project ids, newest first. Kept for compatibility; the Projects screen uses `list_project_summaries`. |
| `list_project_summaries` | `{}` | `ProjectSummary[]` = `{ id, name, aspect, slideCount, layerCount, modifiedMs, uncleanShutdown, damaged }[]` | Newest first (by `modifiedMs`, then id). Read from each project folder: project.json, else `.tmp` when project.json is missing, else `.bak`. **Read-only**: writes no `.session`, renames nothing. `damaged`: no file parses, the other fields are best effort. `uncleanShutdown`: a `.session` was left behind. |
| `rename_project` | `{ id: string, name: string }` | `ProjectSummary` | Name is trimmed; 1–80 characters (`MAX_NAME_CHARS`), no control characters. An ordinary atomic save (previous file becomes `.bak`). Refused while project.json is damaged (opening the project recovers it). |
| `duplicate_project` | `{ id: string }` | `ProjectSummary` of the copy | New id from the same generator as `new_project`; name `"<name> copy"`, the name shortened so the whole fits 80 characters. Assets are shared (content-addressed), not copied. |
| `delete_project` | `{ id: string }` | `null` | Removes the project folder and its thumbnails. Assets stay until the next `gc_sweep` (gc is startup-only). Idempotent. |
| `project_thumbnail` | `{ id: string }` | `string`: path to a JPEG of slide 0, 360 px wide (height by aspect: 3:4 → 480, 4:5 → 450, 1:1 → 360) | Rendered by the export's own `render_slide`, one at a time (the shell serialises calls). Cached as `<cache>/project-thumbs/<id>_<modifiedMs>.jpg`: a save changes `modifiedMs`, so call again when a summary's `modifiedMs` changes; the stale file is removed when the new one is written. Fails for a damaged or missing project (show a placeholder). |
| `export_project` | `{ project: Project }` | `ExportResult` = `ExportReport & { cachePeakBytes: number, cacheBudgetBytes: number }` | Writes to `<cache>/exports/<projectId>_<ts>/`. `ExportReport` = `{ files: string[], perSlideMs: number[], totalMs, width, height, fileBytes: number[], jpegQuality }`: `width`/`height` are the slide size in pixels, `fileBytes[i]` is the size of `files[i]`, `jpegQuality` is 92. |
| `make_reel` | `{ files: string[], seconds: number }` | `ReelResult` = `{ file, seconds, width, height, fileBytes, totalMs }` | Android only (rejects elsewhere). Pans a 9:16 window over exported slides, in order, and writes a silent H.264 MP4 beside them: `<cache>/exports/<projectId>_<ts>/reel_<ts>.mp4`, 1080×1920 at 30 fps and 12 Mbps (720×1280 if the phone's encoder can't do more). `seconds` is a whole number, 5 to 60. Written under a temporary name, then renamed; a failure or cancel leaves nothing. One at a time: a second call waits. |
| `reel_progress` | `{}` | `number` | How much of the reel being made is done, 0 to 1. |
| `cancel_reel` | `{}` | `null` | Stops the reel being made; its `make_reel` rejects with "cancelled". A cancel sent before the encoder starts can be lost, so the UI repeats it until `make_reel` settles. |
| `render_layer_preview` | `{ layer: Layer, scale: number }` | `string`: path to a PNG of the layer's local box at `scale` (1 = export size) | Text, sticker or fill only (others reject). Drawn by the export's own code (`render::layer_preview`), so the preview matches the export exactly; outline and shadow are inside the box. Text is cached as `<cache>/text/<h>.png`, sticker and fill as `<cache>/previews/<h>.png`. `<h>` hashes the layer's `kind`, `transform.width`/`height`, `mask`, `frame` and `scale`: moving, rotating or flipping a layer, or changing its opacity, blend, lock or visibility, reuses the file. A cache hit refreshes the file's mtime; a new file is written beside it and renamed into place, so a path is never half-written. `gc_sweep` empties both folders but for files written in the last minute. The UI keeps it ≤ 4 MP; the core refuses more than 32 MP. |
| `render_text_preview` | `{ layer: Layer, scale: number }` | `string` | Alias of `render_layer_preview` for text layers, kept for existing callers; rejects any other kind. |
| `render_image_preview` | `{ layer: Layer, longEdge: number }` | `string`: path to `<cache>/previews/img_<h>.png` | An image layer with `adjust` (others reject); its crop and transform play no part, and the UI draws the file the way it draws the proxy. The core (`adjust::image_preview`) applies the filter and blur to a proxy-sized decode of the original: long edge min(`longEdge`, the proxy's), or `blur_source_size` when `blur > 0`. `<h>` hashes `asset`, `adjust` and `longEdge` (a positive integer). Same cache rules as `render_layer_preview` (mtime refresh on a hit, write then rename, swept after a minute). A missing original rejects. |
| `measure_text` | `{ layer: Layer }` | `TextInk` = `{ lines: Rect[] }` | Where a text layer's ink is: per line, the union of its glyph images plus the outline and shadow margin, in local box px at scale 1. Empty when the text has no ink. Seam Safe checks these instead of the whole box. Rejects non-text layers. |
| `find_faces` | `{ asset: string }` | `FaceBox[]` = `{ x, y, w, h }[]` | Where the faces are in a stored photo, best first, as fractions of its oriented size (a box may poke out of 0..1). Found on the device by `detect` on the 1600 px proxy and remembered as `<cache>/proxies/<asset>_faces1.json`, which goes with the proxy. A missing original with no proxy rejects. |
| `list_fonts` | `{}` | `FontFamily[]` = `{ family: string, weights: number[] }[]` | The bundled families, sorted by family, weights ascending: Bebas Neue [400], Inter [400, 700], Pacifico [400], Playfair Display [400, 700], Space Mono [400, 700]. A text layer's `font` must be one of these names; an unknown name renders as Inter. A weight a family does not ship snaps like CSS (400–500 → nearest up to 500, else lighter; above 500 → heavier first). |
| `fit_text_box` | `{ layer: Layer, minWrapWidth: number }` | `TextFit` = `{ width, height, lines }` (world px) | The box the text layer needs, laid out by the core. With `m` = outline width (≤ 0.15·fontSize) + max(\|dx\|, \|dy\|) of the shadow (each ≤ 0.5·fontSize): `wrap = max(\|width\|, minWrapWidth) − 2m`, `width = min(wrap + 2m, ceil(longest line + 0.1·fontSize) + 2m)`, `height = ceil(lines·lineHeight·fontSize) + 2m`. The editor passes 0.9 × slide width and keeps the box centre. Rejects non-text layers and a negative or non-finite `minWrapWidth`. |
| `save_to_gallery` | `{ files: string[] }` | `string[]` (content URIs) | Android: MediaStore `Pictures/Carousel Studio`, in order, **all or nothing**: every slide is written hidden, then all are published; on any failure all of them are removed. A `.mp4` goes to `Movies/Carousel Studio`. Desktop: copy to `~/Pictures/Carousel Studio`. |
| `share_slides` | `{ files: string[] }` | `null` | Android: `ACTION_SEND_MULTIPLE` through the system share sheet (Instagram, WhatsApp, Telegram, …), slides in order. A single `.mp4` first in the list is sent alone as `video/mp4` (`ACTION_SEND`). Desktop: reveal the folder. |
| `gc_sweep` | `{}` | `GcReport` = `{ assetsDeleted, proxiesDeleted, exportsDeleted, thumbnailsDeleted, textPreviewsDeleted, previewsDeleted, bytesFreed }` | Called once at startup by the UI. `thumbnailsDeleted`: project thumbnails whose project folder is gone. `textPreviewsDeleted`: files in `<cache>/text/` older than one minute (text previews are re-rendered on demand; younger ones may be loading in the UI). `previewsDeleted`: the same for `<cache>/previews/` (sticker, fill and adjusted-photo previews). An asset stays alive while any project file names it under an `"asset"` key, including image layers with `adjust`. |
| `device_info` | `{}` | `{ platform: string, model: string, osVersion: string, totalRamMb: number }` | For Phase 0 result records. |

Errors: commands reject with a string (`Error::to_string()`), and the UI shows it.
Every command that takes a project id rejects ids other than 1–64 of `[A-Za-z0-9_-]`.

Project files: the background must be opaque (`a: 255`; slides are JPEG). `save_project` refuses
anything else; an older file with a translucent background is repaired to
`a: 255` when read (with a log warning), so it is never mistaken for a corrupt file.

Logging: every import and export also logs one line with the tag `CarouselStudio`
(`import <assetId> <format> <w>x<h> decode=<ms> total=<ms>` and `export slide=<i> ms=<ms>`), so P0-3, P0-5
and P0-6 can be measured from `adb logcat` without the UI. The Projects commands log
`list n=<n> ms=<ms>`, `rename id=<id> ms=<ms>`, `duplicate id=<id> new=<id> ms=<ms>`,
`delete id=<id> ms=<ms>` and `thumb id=<id> ms=<ms>` (plus `thumb <id> <w>x<h> ms=<ms>` from the core
when a thumbnail is actually rendered, not a cache hit).
