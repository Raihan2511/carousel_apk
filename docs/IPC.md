# IPC contract: React UI ⇄ Tauri commands (Phase 0 spike)

The UI (lane B, `src/`) and the shell (lane C, `src-tauri/`) both build against this file.
All payloads are JSON with camelCase keys, matching `carousel-core`'s serde types
(`crates/carousel-core/src/model.rs`, `import.rs`, `export.rs`, `store.rs`, `gc.rs`).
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
| `list_projects` | `{}` | `string[]` | Project ids, newest first. |
| `export_project` | `{ project: Project }` | `ExportResult` = `ExportReport & { cachePeakBytes: number, cacheBudgetBytes: number }` | Writes to `<cache>/exports/<projectId>_<ts>/`. |
| `render_text_preview` | `{ layer: Layer, scale: number }` | `string`: path to a PNG of the text layer's local box at `scale` | The preview draws this bitmap, so text matches the export exactly. The UI keeps it ≤ 4 MP; the core refuses more than 32 MP. |
| `save_to_gallery` | `{ files: string[] }` | `string[]` (content URIs) | Android: MediaStore `Pictures/Carousel Studio`, in order, **all or nothing**: every slide is written hidden, then all are published; on any failure all of them are removed. Desktop: copy to `~/Pictures/Carousel Studio`. |
| `share_slides` | `{ files: string[] }` | `null` | Android: `ACTION_SEND_MULTIPLE` through the system share sheet (Instagram, WhatsApp, Telegram, …), slides in order. Desktop: reveal the folder. |
| `gc_sweep` | `{}` | `GcReport` | Called once at startup by the UI. |
| `device_info` | `{}` | `{ platform: string, model: string, osVersion: string, totalRamMb: number }` | For Phase 0 result records. |

Errors: commands reject with a string (`Error::to_string()`), and the UI shows it.

Logging: every import and export also logs one line with the tag `CarouselStudio`
(`import <assetId> <format> <w>x<h> decode=<ms> total=<ms>` and `export slide=<i> ms=<ms>`), so P0-3, P0-5
and P0-6 can be measured from `adb logcat` without the UI.
