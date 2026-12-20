# Phase 0 results: feasibility spike

**Date:** 2026-12-20 · **Build:** release APK, arm64, R8 + LTO, test-signed (local debug key)
**Reference device so far:** Android Emulator `carousel_4gb`. Pixel 8a profile, **Android 17 (API 37)**,
**4 GB RAM** (3914 MB visible), ARM64 system image on an Apple Silicon Mac.
**Physical phone:** not yet run. Items that need it are marked ⏳.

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
