# Carousel Studio: a plan for a seamless Instagram carousel maker (Rust + Tauri 2, Android first)

## Context

You want your own seamless-carousel editor, in the same category as SCRL. You import photos, place them
on one long canvas, and export it as an ordered set of Instagram slides. You'll post from your phone, so
the **Android APK comes first**, and the app is **completely offline: no backend, no paid APIs,
no accounts**. The Mac app comes later from the same code. The repo `Raihan2511/carousel_apk` exists but
is empty. Working name: **Carousel Studio**. It has its own name and look; we copy the idea of seamless
carousels, not SCRL's branding.

**Approved architecture:** Rust, Tauri 2, React + TypeScript, Konva for the preview, and a standalone
`carousel-core` crate that doesn't depend on Tauri.
**Rule:** no full implementation until every Phase 0 feasibility test in §9 passes.

---

## 1. Architecture

```
┌──────────── Android / macOS app (Tauri 2) ───────────────────────────────┐
│ React UI + Konva preview ── uses carousel-wasm (same geometry as export) │
│        │ invoke                                                          │
│ src-tauri: thin commands, no logic ───► carousel-core (pure Rust)        │
│        │                                   ▲ platform traits:            │
│ Kotlin plugin android-media ───────────────┘ HeifDecoder, MediaSink      │
│  (Photo Picker, HEIC decode, MediaStore, share intent)                   │
└──────────────────────────────────────────────────────────────────────────┘
```

- **`crates/carousel-core`**: the document model, geometry, import, export, cache, autosave and
  asset GC. It takes paths and bytes in and gives bytes and paths out. Anything that needs the platform
  goes through **traits** (`HeifDecoder`, `MediaSink`, `Clock`), so it never depends on Tauri.
- **`crates/carousel-wasm`**: a thin `wasm-bindgen` wrapper over the core's geometry and mask math.
  The preview uses **the same transform code** as the export. This is what keeps them matching.
- **`src-tauri`**: commands that only translate arguments and call the core.
- **Fallback:** if Tauri fails Phase 0, put a Flutter UI on the same core via `flutter_rust_bridge`.
  The engine needs no changes.
- **Independence check (runs in CI and locally):** `cargo tree -p carousel-core -e normal | grep -Ei 'tauri|wry|tao'`
  must print nothing. `cargo build -p carousel-core --target aarch64-linux-android` must pass on its own.

## 2. Offline guarantee

- No network crates in the core. `cargo-deny` bans `reqwest`, `hyper`, `ureq` and `curl`.
- Tauri CSP: `default-src 'self' ipc: http://ipc.localhost; img-src 'self' asset: blob: data:`.
  No external origins and no remote fonts. Fonts are bundled.
- Android: try removing `android.permission.INTERNET` from the release manifest (Phase 0 test P0-10).
  If Tauri's local asset/IPC loading still needs it, keep the permission. CSP plus no network code
  then still guarantees no requests, and we write that down.
- Smart features later (palette, auto-layout, faces, cut-outs) use only on-device code or models: ML Kit bundled models and Apple Vision.

## 3. Image pipeline: formats, orientation, colour, memory

**Import** runs in the core, one photo at a time behind a semaphore:

1. **Sniff the format** from the file's bytes, not the extension: JPEG, PNG, HEIC/HEIF (WebP comes for free).
2. **Decode**:
   - JPEG/PNG: the `image` crate. JPEG uses DCT-scaled decoding (1/2, 1/4, 1/8) whenever the target is
     smaller (`mozjpeg`/`jpeg-decoder` scale), so 12 MP never sits fully in memory just to make a proxy.
   - **HEIC goes through the `HeifDecoder` trait.** On Android, Kotlin's `ImageDecoder` (API 28+) with
     `setTargetSize`; on macOS, ImageIO. Both return RGBA plus their ICC profile. This avoids
     cross-compiling libheif for Android. Fallback, tested in P0-4: `libheif-rs`.
3. **EXIF orientation:** read with `kamadak-exif` and apply all 8 orientations to the pixels. HEIC
   `irot`/`imir` come from the platform decoder. After this, no file anywhere relies on an orientation tag.
4. **Colour management:** read the embedded ICC profile (JPEG APP2, PNG `iCCP`/`sRGB`/`gAMA`, HEIC
   `colr`) and convert to **sRGB** with **`qcms`** (pure Rust, so it compiles for Android without trouble).
   Inside the app everything is 8-bit sRGB. The proxies are sRGB, so the WebView shows the same colours
   as the export. Exports are JPEG q92 with an **embedded sRGB ICC profile**. P3 photos from Pixel,
   Samsung or iPhone come out correct, not washed out.
5. **Privacy:** exports and proxies carry **no EXIF from the source photos**, GPS included. Exports
   get one minimal EXIF block with only a capture time (export time + i s), because Android's gallery
   orders photos by EXIF date and ignores one the app supplies (found in Phase 0, P0-8).
6. **Store:** the original goes to `assets/<blake3>.orig` (byte copy, content-addressed, so duplicates are
   free). Also write `proxies/<blake3>_1600.jpg` (sRGB, ≤1600 px long edge, already rotated) and a 256 px thumbnail.

**Bounded memory:**
- `DecodeCache`: an LRU keyed by `(asset, target_size)` with a **byte budget** (default 128 MB on Android,
  512 MB on macOS). Entries are evicted by size, not by count. A unit test asserts the budget is never exceeded.
- Export decodes only the layers that overlap the current slide, at **the resolution that slide needs**
  (on-slide size × 1.0, never the full original unless needed). A layer that crosses a seam stays cached
  for the next slide.
- Export runs **one slide at a time**. Only one 1080×1350 RGBA pixmap is alive (≈5.8 MB).
- The UI loads only proxies. Konva images off-screen are released. An app-wide proxy budget of 150 MB
  (byte-counted LRU in JS) caps the preview.
- Undo history stores commands, not bitmaps, and is capped at 200 steps.

## 4. Preview and export must match

| Feature | How it's kept identical |
|---|---|
| Transforms (move, scale, rotate, flip) | One 2D affine matrix per layer, computed by **`carousel-core::geometry`**. The preview calls it through `carousel-wasm` and passes the matrix straight to Konva (`setAttrs({transform})`). Export uses it in `tiny-skia`. |
| Crop | Stored as a normalised source rect in the model. Both sides use the same matrix plus source rect. |
| Masks | Shapes in the model: rect, rounded rect, ellipse, path. The core turns them into path commands (wasm). Konva `clipFunc` and the tiny-skia clip both draw those same path commands. |
| Text | **Laid out and rasterised only in Rust** (`cosmic-text`, bundled fonts). The preview shows a text bitmap the core renders at preview scale, re-rendered when the text changes. Line breaks and kerning can't drift. |
| Blend/opacity/background | Only modes both engines support (normal, multiply, screen, overlay), listed in the model. |

**Parity tests** (§8, T3) render fixture projects in both engines and compare them against measurable
limits.

## 5. Project storage: autosave, crash recovery, asset cleanup

```
<app-data>/projects/<id>/project.json     schema_version, layers, slides…
                         project.json.bak previous good snapshot
                         .session          exists only while the project is open
<app-data>/assets/  <app-cache>/proxies/  <app-cache>/exports/
```

- **Autosave:** 1 s after the last edit, and right away when the app goes to the background
  (`onPause`/visibility change). The write is **atomic**: write `project.json.tmp`, fsync, move the
  current file to `.bak`, rename tmp into place.
- **Crash recovery:** at launch, if `.session` is still there, the last run didn't close cleanly, so show
  "Restored your last edit". If `project.json` doesn't parse or fails schema validation, fall back to
  `.bak` and keep the broken file as `project.json.corrupt-<ts>` for debugging. `schema_version` comes
  with migration functions in the core.
- **Asset cleanup (mark and sweep in the core):** at launch and after a project is deleted, scan every
  project, collect the asset hashes they use, and delete unused `assets/*` older than **24 h** (grace
  period so undo still works). Proxies are a cache: they can be rebuilt from originals, are evicted
  oldest first above 500 MB, and the OS may clear them. Exports in `exports/` are deleted at the next
  launch, after the share has finished.

## 6. Android integration (Kotlin plugin `android-media`)

- **Photo Picker:** `PickMultipleVisualMedia(maxItems = 20)`. It's native on Android 13+, and the Play
  system update brings it back to Android 11–12. Older devices fall back to `ACTION_OPEN_DOCUMENT`.
  No storage permissions are requested.
- **MediaStore save:** `Pictures/Carousel Studio/` with `IS_PENDING=1` → write → `IS_PENDING=0`. File
  names `carousel_<ts>_01.jpg…` keep the order.
- **Instagram share:** `ACTION_SEND_MULTIPLE` with `content://` URIs from `FileProvider`, `ClipData`
  and `FLAG_GRANT_READ_URI_PERMISSION`. It targets `com.instagram.android` when installed and otherwise
  opens the system share sheet.
- **HEIC decode** (`ImageDecoder`) is exposed to the core as the `HeifDecoder` implementation.

## 7. Repo hygiene: licence, secrets, personal images

- **`LICENSE`: MIT**, © 2026 Raihan2511.
- **`.gitignore` additions:**
  - Signing: `*.jks`, `*.keystore`, `*.p12`, `*.pem`, `key.properties`, `keystore.properties`, `**/release-signing.*`
  - **Images are ignored by default:** `*.jpg *.jpeg *.png *.heic *.heif *.webp *.dng` (in both cases).
    They're allowed back only in `!assets/**` (app icons, UI) and `!crates/**/tests/fixtures/**`.
    Fixtures are **synthetic only**: generated checkerboards, gradients and markers, made by a script.
  - Runtime folders: `exports/`, `samples/`, `*.carousel/`
- **`scripts/check-private.sh`** runs as a git pre-commit hook. It refuses staged key or signing files,
  and any image outside the allowed folders.

## 8. Tests

- **T1 unit (core):** geometry, all 8 EXIF orientations, ICC → sRGB (a P3 red fixture lands on the expected
  sRGB value within ΔE ≤ 2), budget enforcement, autosave atomicity, GC sweeps.
- **T2 golden seam test, done properly:** for each fixture project, render a **reference panorama** of the
  whole world (N×1080 × 1350) in one pass, using a test-only path that's allowed to use lots of memory. Then
  export the N slides with the production per-slide path and assert **slide *i* is pixel-identical to the
  reference crop `[i·1080, (i+1)·1080)`**. It should be exact, because both use integer translation.
  The fixtures include layers that cross seams, rotated images, masks and text that crosses a seam.
  We also keep **committed expected PNGs** for 3 fixtures, made once and checked by eye, so a renderer
  bug can't hide by being the same on both sides.
- **T3 preview/export parity:** fixture projects with high-contrast corner markers, rendered by Konva
  (Playwright, Chromium, at 1080 scale) and by the core. Pass when: **marker positions are within ±1 px**,
  the **mean absolute error is ≤ 2/255 per channel** on flat areas, and the **worst 32 px tile is ≤ 2/255**
  (added after negative controls: a whole-slide mean alone still passed with a text layer missing). Covers transforms, crop, masks and text.
- **T4 device:** the checklist in §9.

## 9. Phase 0: feasibility (must all pass before any feature work)

**Toolchain (your Mac has Node 26 and pnpm only):** install rustup with the Android targets, a JDK 17,
Android Studio with the SDK, NDK and platform-tools. `setup-runner` surveys first and installs only once you confirm.

**Spike scope:** a minimal Tauri app plus the real `carousel-core` import/export path plus the Kotlin
plugin. No editor UI beyond a drag-and-pinch test screen.

**Reference device:** your physical Android phone. We record its model, RAM and Android version. If it has
more than 6 GB RAM, also run on an emulator limited to 4 GB.

| ID | Test | Pass criterion | How measured |
|---|---|---|---|
| P0-1 | Release APK builds and installs | `pnpm tauri android build --apk` succeeds; arm64 APK **≤ 30 MB**; cold start to first screen **≤ 2.5 s** | `ls -lh`, `adb shell am start -W` |
| P0-2 | Photo Picker | Picks 20 items (JPEG, PNG, HEIC mixed) with **no storage permission prompt** | on device |
| P0-3 | Import speed | 20 photos (12 MP JPEG plus HEIC): proxy for each **≤ 1.0 s median, ≤ 2.5 s worst**; whole batch **≤ 25 s**; UI never frozen > 200 ms | core timing logs |
| P0-4 | HEIC, EXIF, colour | HEIC decodes; all 8 EXIF orientation fixtures display upright; P3 fixture matches its sRGB reference (ΔE ≤ 2); exports have an embedded sRGB ICC profile and **no GPS EXIF** | `exiftool` on pulled files |
| P0-5 | Peak memory | PSS **≤ 300 MB** during import and **≤ 350 MB** during a 10-slide export; `DecodeCache` never above its 128 MB budget | `adb shell dumpsys meminfo <pkg>` polled every 250 ms |
| P0-6 | Export speed | 10 slides, 4:5, from 12 MP sources: **≤ 8 s total**, ≤ 1.2 s per slide | core timing logs |
| P0-7 | Preview smoothness | 15 proxies on the canvas; drag, pinch and rotate run at **≥ 50 fps median, no frame > 100 ms** | Chrome remote DevTools Performance |
| P0-8 | MediaStore | 10 slides appear in Google Photos / Gallery **in order**, in `Pictures/Carousel Studio` | on device |
| P0-9 | Instagram share | One share opens Instagram's composer with **all 10 slides in order**. Checked, not posted. | on device |
| P0-10 | Offline | Release manifest without `INTERNET` still runs (or the documented CSP fallback); no network requests in DevTools | `aapt dump permissions`, DevTools Network |
| P0-11 | Crash recovery | `adb shell am force-stop` mid-edit: relaunch restores the project, **≤ 1 s of edits lost**; truncated `project.json` falls back to `.bak` | scripted on device |
| P0-12 | Seam and parity | T2 is pixel-exact; T3 is within the §8 limits | `cargo test`, Playwright |
| P0-13 | Core independence | §1 check: `cargo tree` has no Tauri; the core builds alone for `aarch64-linux-android` | CI script |

**Outcome rule:** everything passes, so Phase 1 starts. If P0-2, 7, 8 or 9 fails *because of Tauri*, run the
Flutter + `flutter_rust_bridge` spike against the same core and re-test. If P0-3, 5 or 6 fails, `diagnostician`
finds the root cause before any redesign. Results go in `docs/PHASE0_RESULTS.md` with the numbers measured.

## 10. Later phases (only after Phase 0 passes)

Revised on 2026-12-20 after the market research in [RESEARCH.md](RESEARCH.md).

**Decisions**
- **100% free.** No ads, no watermark, no account, no in-app purchase, and no billing library, so the app
  keeps no internet permission.
- **New projects default to 3:4 (1080×1440).** 4:5 and 1:1 stay available. If the phone check shows
  Instagram crops 3:4 carousels, the default goes back to 4:5.
- **Positioning:** *"Seamless carousels that never cut a face, never lose your work and never leave your
  phone."* Built on four ideas:
  - **Seam Safe:** warns when a face or text sits on a cut, and previews Instagram's crops.
  - **One canvas, every format:** Instagram, TikTok 9:16, and a panning Panorama Reel MP4.
  - **Photo dump in one tap:** rule-based layouts, not branded as AI.
  - **Trust by design:** autosave, undo, a quality report, offline.
- We copy the idea of the category, never SCRL's name (a registered trademark), look or templates. All
  templates, stickers, frames and filters are our own.

| Phase | Work | Agents |
|---|---|---|
| 0 · finish | On a real phone: speed, pinch by hand, Instagram composer with 10 slides in order, and **a real 3:4 carousel post to confirm Instagram keeps 3:4** | `harness-runner` |
| 1 · Editor MVP | Projects screen; slide editor (zoom, swipe, whole-panorama overview); layers list (reorder, lock, hide, delete, duplicate); undo/redo; snapping to seams, centres and edges; aspect and slide-count choice (3:4 default); real text tool (fonts, weight); Instagram swipe preview; export/save/share; **Seam Safe v1** (seam lines, snapping, warning when text sits on a cut); export quality report | `architect`, then parallel `builder` lanes (UI shell · editor · core text/model · Kotlin), then `integrator` and `review-gate` |
| 2 · Collage kit | Grid layouts inside and across slides (image layers + masks + crop); crop-in-frame; masks (rounded, circle, arch, blob); borders and frames (thin, film, polaroid, torn edge); backgrounds (colour, gradient, blurred photo, paper); our own SVG stickers and shapes; 8–12 LUT filters with previews rendered by the core | `builder` lanes |
| 3 · Templates + Smart | About 30 of our own JSON templates (photo dump, travel, panorama reveal, before/after, step-by-step text, minimal/film); "photo dump in one tap" layouts; **Seam Safe v2** with on-device face detection (ML Kit, bundled model); profile grid thumbnail preview | `scout-web`, `builder` |
| 4 · Every format | TikTok 9:16 export (up to 35); **Panorama Reel** MP4 (H.264 1080×1920 30 fps, 5–30 s, eased pan, optional audio from the user's own files) via MediaCodec. Spike first: a 15 s reel in ≤ 60 s and ≤ 350 MB on the phone | `builder`, `harness-runner` |
| 5 · Release | Onboarding, icon, Play listing ("100% free · offline · no account · no watermark"), release signing (key outside the repo), macOS build | `setup-runner`, `scribe`, `committer` |

Phase 1 is built in two slices. **Slice A** ([PHASE1_SLICE_A.md](PHASE1_SLICE_A.md)): Projects screen,
slide editor with overview strip, undo/redo, move snapping, export quality report and the dark design.
Built 2026-12-22, committed and pushed, not yet run on the phone. **Slice B**
([PHASE1_SLICE_B.md](PHASE1_SLICE_B.md)): text tool with weight, outline and shadow, layers sheet (hide,
lock, reorder), schema v2, Seam Safe v1 and the Instagram swipe preview. Done 2026-12-23: committed and
passed on the emulator; not yet run on the phone.

Phase 2 starts with **Slice C** ([PHASE2_SLICE_C.md](PHASE2_SLICE_C.md)): the Phase 1 finish (keyboard
reveal, Seam Safe on ink, Grid tab, add and remove slides) and the collage core (schema v3, layouts,
crop-in-frame, arch and blob masks, frames, fills, stickers, filters and blur), with preview parity. Built
2026-12-23 with every free check and the T3 parity test green on the Mac (12 fixtures); passed on the
emulator the same day after one fix; not yet run on the phone. The collage UI is
**Slice D** ([PHASE2_SLICE_D.md](PHASE2_SLICE_D.md)): built and passed on the emulator 2026-12-23; not yet
run on the phone.

**Left out on purpose:** cloud sync, accounts, stock photo or music libraries (licensing, and they need
the network), generative AI, and the 3×3 square "puzzle feed", which broke when Instagram's grid went tall.

Every phase keeps the Phase 0 guarantees. The T2 seam test and the T3 parity test stay green, and new
features get fixtures. The memory budgets hold, and nothing needs the network.

Commits go through `committer` once you confirm. Pushes go to `Raihan2511/carousel_apk`. After Phase 0,
`/port-setup` refreshes `CLAUDE.md` with the real commands.

## 11. Repo layout

```
carousel_apk/
  crates/carousel-core/        model, geometry, import, colour, cache, export, autosave, gc
  crates/carousel-core/tests/fixtures/   synthetic only, produced by scripts/gen-fixtures
  crates/carousel-wasm/        geometry and masks for the preview
  src-tauri/                   thin commands; plugins/android-media (Kotlin)
  src/                         React: editor/, projects/, gestures/, parity-tests/
  assets/fonts/                bundled fonts (OFL), shared by text rendering
  scripts/check-private.sh     pre-commit guard
  docs/PLAN.md  docs/RESEARCH.md  LICENSE (MIT)
```

## 12. What happens on approval (this step only)

1. Write `docs/PLAN.md` (this document), `LICENSE` (MIT), the extended `.gitignore` (§7), and a README section
   linking to the plan.
2. Commit "Add project plan, MIT licence, private-file ignores" and push to `Raihan2511/carousel_apk` (public).
3. Then start **Phase 0** with `setup-runner` in survey-only mode. Nothing is installed and no feature code is written until you confirm.

## 13. Verification of this step

- `git check-ignore` confirms that a sample `x.jks`, `photo.HEIC`, `samples/a.jpg` and `key.properties` are
  ignored, and that `crates/carousel-core/tests/fixtures/a.png` and `assets/icon.png` are not.
- `gh repo view Raihan2511/carousel_apk --json visibility` shows PUBLIC, and the licence shows as MIT on GitHub.
