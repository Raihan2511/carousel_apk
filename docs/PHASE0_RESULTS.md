# Phase 0 results: feasibility spike

**Date:** 2026-12-20 · **Build:** release APK, arm64, R8 + LTO, test-signed (local debug key)
**Reference device so far:** Android Emulator `carousel_4gb`. Pixel 8a profile, **Android 17 (API 37)**,
**4 GB RAM** (3914 MB visible), ARM64 system image on an Apple Silicon Mac.
**Physical phone:** realme P4 Pro 5G (RMX5116), **Android 16 (API 36)**, Snapdragon SM7750, 7.2 GB RAM visible.
Results in [Phone run](#phone-run-on-2026-12-21-realme-p4-pro-5g). Items still open are marked ⏳.

> **Caveat on speed numbers:** the emulator runs on an M-series Mac, so its CPU and GPU are faster than
> a mid-range phone's. Timings below are the *best case*. The phone run re-measures P0-1, 3, 5, 6 and 7.
> Memory numbers (PSS) carry over much better than timings.

Test photos are **synthetic** (generated, none are personal photos): 15 × 12 MP JPEG (4000×3000), 5 × 12 MP
HEIC, 3 × PNG (2400×1800), 8 × EXIF-orientation JPEGs, 1 P3-tagged JPEG and 1 P3-tagged HEIC.

## Results

| ID | Test | Limit | Emulator result | Status |
|---|---|---|---|---|
| P0-1 | Release APK builds and installs | builds; ≤ 30 MB; cold start ≤ 2.5 s | **13 MB** arm64; cold start **86–126 ms** (5 runs, `am start -W`) | ✅ emulator · ⏳ phone timing |
| P0-2 | Photo Picker | 20 mixed items, no storage prompt | System Photo Picker, `selectionLimit=20`, **no permission prompt**; 20 picked (HEIC + JPEG + PNG), copied in 161 ms | ✅ |
| P0-3 | Import speed | ≤ 1.0 s median, ≤ 2.5 s worst, batch ≤ 25 s | median **~71 ms**, worst **230 ms** (12 MP HEIC), batch **1.85 s** for 20 | ✅ emulator · ⏳ phone |
| P0-4 | HEIC, EXIF, colour | HEIC decodes; 8 orientations upright; P3 ΔE ≤ 2; sRGB ICC; no GPS | HEIC decodes via Android `ImageDecoder` (6 imported). Orientation images display upright. P3→sRGB ΔE test passes (core unit test). Exports: 1080×1350, **embedded sRGB ICC**, **no GPS**, no source metadata | ✅ |
| P0-5 | Peak memory | PSS ≤ 300 MB import, ≤ 350 MB export; cache ≤ 128 MB | import peak **125 MB**; 10-slide export peak **147 MB**; decode cache peak **15.2 MB / 128 MB** | ✅ |
| P0-6 | Export speed | 10 slides ≤ 8 s, ≤ 1.2 s/slide | **1.5 s** total, worst slide **432 ms** | ✅ emulator · ⏳ phone |
| P0-7 | Preview smoothness | ≥ 50 fps median, no frame > 100 ms | 36 layers while dragging: **60 fps, worst 17 ms** (in-app meter); `gfxinfo` p50 17 ms, p99 57 ms | ✅ drag · ⏳ pinch/twist by hand on a phone |
| P0-8 | MediaStore | 10 slides in order in `Pictures/Carousel Studio` | 10 saved in 89–119 ms, **DATE_TAKEN 1 s apart in slide order** (after the fix below) | ✅ |
| P0-9 | Instagram share | Composer opens with 10 slides in order | One `ACTION_SEND_MULTIPLE` with 10 content URIs in order. The share sheet shows "Sharing 10 images" and the seam is continuous across slides 1→2. Instagram is not installed on the emulator. | ⏳ **phone** |
| P0-10 | Offline | runs without INTERNET | Release manifest has **no INTERNET and no storage permission** (`aapt2 dump permissions`). The app runs fully: wasm, IPC, import, export, save, share. | ✅ |
| P0-11 | Crash recovery | ≤ 1 s of edits lost; truncated file → `.bak` | `am force-stop` during a 4 s drag: relaunch restored the project and lost **~0.4–0.7 s** of motion. Truncated-file → `.bak` is covered by core tests (`store`, 10 pass). | ✅ · ⏳ truncation on device (needs a debuggable build) |
| P0-12 | Seam and parity | T2 pixel-exact; T3 within limits | **T2: every slide pixel-identical** to the reference panorama on 4 fixtures, plus committed expected PNGs. **T3: MAE ≤ 0.071/255**, markers ±1 px, **worst 32 px tile ≤ 0.56/255** (limit 2) | ✅ |
| P0-13 | Core independence | no Tauri in deps; core builds alone for Android | `cargo tree` has no tauri/wry/tao; `cargo build -p carousel-core --release --target aarch64-linux-android` passes with **no NDK env** (`blake3` `pure`) | ✅ |

**Outcome:** every test that can run on the emulator passes, most of them with wide margins. Per the plan's
outcome rule, **Phase 1 starts after the ⏳ phone items pass**: Instagram composer (P0-9), real-phone
timings (P0-1, 3, 6, 7) and pinch/twist by hand. Nothing so far points towards the Flutter fallback.

## Re-run on 2026-12-21 (pushed code, clean install)

Release APK built from commit `308a114` with no local changes, the app uninstalled and installed fresh
(no data), same 4 GB emulator.

| Check | Result |
|---|---|
| Permissions held by the installed app | **none** |
| Cold start, first run | 217 ms; after the crash test 191 ms |
| Import of 6 photos, none cached (2 × 12 MP JPEG, 1 × 12 MP HEIC, 2 × PNG, 1 orientation JPEG) | batch **736 ms**; HEIC decode 371 ms; orientation image upright |
| Export of 3 slides (with text across a seam) | **380 ms**; decode cache peak 12.8 MB / 128 MB |
| Save to gallery / share | 21 ms / share sheet with 3 images in order |
| `am force-stop` after a move, then relaunch | "Restored your last edit", all 7 layers and the last move kept |
| Exported files | 1080×1350, sRGB ICC (736 B), EXIF only `DateTimeOriginal` + `OffsetTimeOriginal`, no GPS; placed edge to edge they join with no gap or shift |

## Phone run on 2026-12-21 (realme P4 Pro 5G)

Release APK with the code review fixes, test-signed, installed over **wireless debugging** (the USB cable
only charged). Photos: 20 real camera photos from the phone, 3072×3072 JPEG (~9 MP). They stay on the
phone and are **not** in the repo.

| ID | Limit | Phone result | Status |
|---|---|---|---|
| P0-1 | cold start ≤ 2.5 s | **299–596 ms** (5 runs, `am start -W`); APK 13.4 MB | ✅ |
| P0-2 | no storage prompt | Android 16 Photo Picker, **no permission prompt**; 20 picked, copied in 1.33 s | ✅ |
| P0-3 | ≤ 1.0 s median, ≤ 2.5 s worst, batch ≤ 25 s | median **322 ms** (decode 229 ms), worst **382 ms**; batch **7.6 s** incl. copy | ✅ |
| P0-4 | sRGB ICC, no GPS | 10 exports: 1080×1350, **736-byte sRGB ICC**, **no GPS** (sources were phone camera JPEGs) | ✅ |
| P0-5 | PSS ≤ 300 MB import, ≤ 350 MB export; cache ≤ 128 MB | import peak **230 MB**; export peak **269 MB**; decode cache peak **57 MB** | ✅ |
| P0-6 | 10 slides ≤ 8 s, ≤ 1.2 s/slide | **2.80 s** total, worst slide **323 ms** (re-run 2.86 s) | ✅ |
| P0-7 | ≥ 50 fps median, no frame > 100 ms | moving 20 photos by hand: `gfxinfo` 1,087 frames, p50 **11 ms**, p95 20 ms, **p99 34 ms**; in-app meter 60 fps | ✅ drag by hand · ⏳ pinch/twist report |
| P0-8 | 10 slides in order in the gallery | 10 saved in **625 ms**, DATE_TAKEN 1 s apart in slide order | ✅ |
| P0-9 | composer opens with slides in order | Share opens the system sheet "Share 10 images" with Instagram and WhatsApp listed | ⏳ owner to confirm the composer order |
| P0-10 | no INTERNET | zero dangerous permissions on the phone | ✅ |
| new | Instagram keeps 3:4 uncropped | — | ⏳ owner to check |

**Change made during the phone run:** Share used to open Instagram directly when it was installed. It now
always opens the **system share sheet**, so the slides can go to any app (Instagram, WhatsApp, Telegram,
Drive…). The `<queries>` entry for Instagram was removed, so the app no longer checks which apps are installed.

## Code review fixes (2026-12-21)

[PHASE0_CODE_REVIEW.md](PHASE0_CODE_REVIEW.md) reviewed commit `308a114`. Every finding was checked
against the code, confirmed, fixed and covered by a test that fails on the old code. Then all of them
were re-checked on the 4 GB emulator with a fresh APK.

| # | Finding | Fix | Test | Emulator |
|---|---|---|---|---|
| 1 | A failed autosave let **New** (or going to the background) drop unsaved edits | `flushAutosave` rejects on failure and retries every 3 s; New and background-close stop instead of discarding | `src/editor/actions.test.ts` (3 tests) | Storage filled to 0 bytes: "Autosave failed… Your edits are kept; retrying". New refused to replace the project. After freeing space the retry saved by itself, and a hard kill + relaunch kept the edit. |
| 2 | Enlarging text made export allocate the whole box (≈445 MiB at 10×) | Export rasterises only the part of the text box inside the layer raster, in 64-row bands; full-box renders are capped at 32 MP; the editor asks for ≤ 4 MP previews | `text.rs` (3 tests); `seam.rs` enlarged-text test at 10× and 20× rotated. **Peak memory 4.37 GB → 139 MB**, slides still pixel-identical to the panorama | covered by the tests (adb has one finger, so no pinch) |
| 3 | Save/Share could send an export older than the canvas | Any edit clears the export; an export overtaken by an edit is discarded; Save turns into "Saved ✓" so one export is saved once | `actions.test.ts` (2 tests) | After export + save, moving a photo disabled Save and Share |
| 4 | A gallery save failing mid-batch left part of the carousel and duplicated on retry | All slides are written hidden, then all are published; any failure removes every row of that attempt | `GallerySaveTest.kt` (4 JUnit tests, every failure point) | 3 slides saved, exactly 3 files, no duplicates |
| 5 | One unreadable photo cancelled the whole import | `import_files` returns `{ imported, failed }`; good photos are added, the bad one is named | `actions.test.ts` (1 test) | Good + corrupt PNG + good: 2 photos placed, "1 of 3 photos could not be imported" |
| — | No way to make a 3:4 project for the Instagram check | "New 3:4 ×3" button | — | Exports are 1080×1440, sRGB, no GPS, seamless |
| — | `mem-poll.sh` reported success with 0 samples, and its time limit never fired in the background (two copies were found still polling after 18 h) | Exits 1 with "INVALID RUN" on zero samples; the limit calls `finish` directly | manual: both cases | — |

Still open from the review: reopening a 20-photo project re-hashes every original (`proxy_info`).
Measure it on the phone before optimising. The import error shows the picker's copy name, not the original
file name, and the text is technical; Phase 1's UI will word it for people.

## Problems found and fixed during Phase 0

1. **CSP blocked WebAssembly** (found by lane B before the device run): added `script-src 'self' 'wasm-unsafe-eval'`.
2. **Gallery order (P0-8):** Android's media scanner **ignores an app-set `DATE_TAKEN`** and reads it from
   EXIF. Exports carried no EXIF, so all 10 slides had a NULL date and the same second, and gallery order was
   undefined. Fix: each export carries a minimal 83-byte EXIF block with **only** `DateTimeOriginal` (export
   time + *i* s, UTC) and `OffsetTimeOriginal`. Nothing from the source photos is written. Verified: dates 1 s
   apart in slide order. *This refines plan §3.5 from "no EXIF" to "no source EXIF".*
3. **tiny-skia rounding bug** (lane A1): `draw_pixmap` at negative x painted one extra column on every slide
   after a seam-crossing layer. Caught by T2.
4. **Transforms applied twice** (lane A1): flips cancelled and rotations doubled, identically in both render
   paths, so T2 alone couldn't see it. Caught by the committed expected PNGs, which is why the plan
   requires them.
5. **T3 limits too weak** (lane B): a whole missing text layer still passed the slide-wide mean. Added
   **worst 32 px tile ≤ 2/255** as a pass criterion (PLAN §8 updated).
6. **No way back from asset id to proxy after restart:** added the `proxy_info` command (docs/IPC.md). It
   also rebuilds proxies the OS cleared from the cache.
7. **Recovery JSON field was snake_case** (`kept_as`): now `keptAs` like every other field.

## Known gaps, carried into Phase 1

- **Transparent PNGs:** proxies are JPEG, so preview flattens alpha onto white while export keeps alpha.
  This only matters for PNGs with transparency. Fix: PNG proxies when the source has alpha.
- **Worst-case export not yet measured:** a single photo spanning *all* 10 slides is redrawn once per
  slide (~4 s for 10 slides on the Mac). Option, if the phone needs it: keep the drawn layer between slides
  (≈ 58 MB for 10 slides, about 10× less work).
- **Text:** `lineHeight` is a multiple of `fontSize`. Inter Bold is bundled, but the model has no weight
  field yet. Text that overflows its box is clipped.
- **Background must be opaque** (documented in `model.rs`); store validation doesn't enforce it yet.
- **Emulator quirk:** the Play Store image showed a Google "Sign in with ease" setup screen over the app
  mid-test. It was dismissed with Back; no account was used.

## How to reproduce

```bash
pnpm install && pnpm tauri android build --apk --target aarch64     # P0-1
cargo test -p carousel-core                                         # T1 + T2 (P0-12)
pnpm test:parity                                                    # T3 (P0-12)
scripts/phase0/mem-poll.sh 45                                       # P0-5, while importing / exporting
adb logcat -s CarouselStudio                                        # P0-3 / P0-6 timings
```
