# Carousel APK · Phase Zero code review

**Reviewed 2026-12-21 against commit `308a114` and the working-tree documentation.** Two findings deserve attention before Phase Zero sign-off. A failed autosave can discard the current draft when switching projects, and a normal text-resize gesture can make export exceed the phone memory budget. Both follow from the code paths below. The recorded emulator results remain evidence for the cases actually exercised.

## High priority

### 1. A failed autosave still allows the current project to close

If a save fails, for example because storage is full, `flushAutosave` displays an error and resolves successfully. Tapping **New** then closes the old session and replaces the in-memory project. The old project reopens at its last successful save. Backgrounding the app also clears the session marker after a failed save. With no further edit, the autosave timer schedules no retry. [Autosave and visibility handling](../src/editor/autosave.ts#L24) · [Project switch](../src/editor/actions.ts#L86)

**Acceptance check:** Make the save operation reject after an edit, then request a new project. The draft should remain available, the session should stay open, and a later successful save should preserve the edit. The existing Rust recovery tests exercise files already on disk. This case needs coverage at the editor/IPC boundary.

### 2. Enlarging a text box can exhaust memory during export

The spike creates a 972 × 240 text box. A 10× enlargement in each dimension produces 9,720 × 2,400 pixels. Export rasterizes the entire box at scale 1, including the portion outside the slide. Its four-channel floating-point accumulator alone requires **356 MiB**. The output RGBA buffer adds another **89 MiB** while that accumulator is live. Those two allocations already exceed the P0-5 export limit of 350 MB, and neither is charged to the decode cache. These are calculated buffer sizes. Actual phone PSS and the point at which a device terminates the process remain unmeasured. [Text preset](../src/editor/actions.ts#L145) · [Pinch handler](../src/editor/Canvas.tsx#L100) · [Export rasterization](../crates/carousel-core/src/render.rs#L218) · [Accumulator and output](../crates/carousel-core/src/text.rs#L109)

**Acceptance check:** Cover a large, partly off-canvas text layer. Bound the raster allocation before creating it, or render the visible portion while preserving layout. Verify the memory limit and the existing text seam fixture.

## Medium priority

| Finding | User-visible effect | Suggested acceptance check |
|---|---|---|
| **3. Save and Share can use an outdated export.** Layer edits increment `editSeq` but preserve `exportResult`. Both buttons remain enabled whenever that result contains files. [Editor state](../src/editor/store.ts#L49) · [Button conditions](../src/App.tsx#L19) · [Export and share](../src/editor/actions.ts#L169) | Export, move a photo across a seam, then tap Share. The recipient gets the previous arrangement. A gesture during an in-flight export can also leave the returned files behind the visible revision. | Associate files with their project revision. After either sequence, sharing should use the current revision or clearly require another export. |
| **4. A gallery save can publish only part of the carousel.** The Android plugin clears each row’s pending flag individually. A later failure deletes only the failing row, and the whole IPC call rejects. [MediaStore batch](../src-tauri/plugins/tauri-plugin-android-media/android/src/main/java/com/raihan2511/carouselstudio/media/AndroidMediaPlugin.kt#L304) | If slide 6 fails, slides 1–5 remain visible. Retrying the same export inserts those slides again. | Simulate a mid-batch write failure and retry. The final gallery should contain exactly one complete ordered set. Check the affected-row count when publishing each entry. |
| **5. A mixed import loses all progress in the editor when one file fails.** Rust stores each successful original and deletes its picker copy, then returns an error on the first failed item. React adds layers only after the entire call succeeds. [Import loop](../src-tauri/src/commands.rs#L71) · [Editor import](../src/editor/actions.ts#L99) | Picking a valid JPEG followed by an unreadable image leaves the canvas unchanged. The first original occupies private storage until reused or collected, and the user has to pick again. | Import a valid, unreadable, and valid image together. Surface per-file outcomes and retain successful layers, or explicitly roll back the batch. |

## Phone validation and test coverage

- **3:4 needs a test input prepared in advance.** The overview calls for an Instagram crop check at 1080 × 1440. The core supports that size, but both creation paths in the spike request 4:5. A 4:5 export cannot answer the crop question. A known 3:4 fixture with visible edge markers can answer the platform question without waiting for the Phase One aspect selector. [Phone checklist](OVERVIEW.md) · [Creation paths](../src/editor/actions.ts#L78) · [Core aspect sizes](../crates/carousel-core/src/model.rs#L54)
- **A memory run with zero samples can look successful.** The polling script suppresses ADB errors, ignores unparseable output, then exits successfully even with `samples=0 peak_pss_mb=0`. Treat zero samples as an invalid run. For P0-3 use the per-file `totalMs` logs for the selected batch. The on-screen median uses `decodeMs` accumulated across imports, and a cache hit can report zero decode time. For P0-7 retain a full gesture trace since the FPS overlay forgets stalls after two seconds. [PSS sampler](../scripts/phase0/mem-poll.sh#L7) · [Import stats](../src/App.tsx#L89) · [FPS window](../src/editor/FpsMeter.tsx#L5)
- **T3 verifies drawing geometry but bypasses the production proxy path.** The harness feeds fixture PNGs and Rust-rendered text PNGs directly to the preview. It can pass while a transparent imported PNG previews with a white background and exports with transparency composited against the underlying layer. This discrepancy is already recorded. A transparent image over a coloured layer would make a focused import-to-preview regression case. [Parity inputs](../e2e/parity.spec.ts#L71) · [Known gaps](PHASE0_RESULTS.md)
- **Record the reference phone’s Android version.** The app declares API 24 as its minimum. Its Android plugin rejects HEIC decoding below API 28 and gallery saving below API 29. An API 29+ pass establishes those flows on the reference device. Older installable devices still have feature limitations worth documenting. [Gradle minimum](../src-tauri/gen/android/app/build.gradle.kts#L23) · [Plugin version checks](../src-tauri/plugins/tauri-plugin-android-media/android/src/main/java/com/raihan2511/carouselstudio/media/AndroidMediaPlugin.kt#L139)

## Optimization worth measuring

**Reopening a photo-heavy project reads and hashes every referenced original before displaying it.** The UI awaits `proxyInfo` before loading the project. For each asset, that command calls the regular importer, which reads and hashes the entire file before checking for cached previews. Even a completely warm proxy cache incurs I/O proportional to the original photos’ combined size. Measure time to an editable canvas for a saved 20-photo project separately from activity launch. If material, resolve existing proxies by their known IDs and saved source dimensions, rebuilding only missing derivatives. [Startup](../src/editor/actions.ts#L62) · [Proxy lookup](../src-tauri/src/commands.rs#L96) · [Importer](../crates/carousel-core/src/import.rs#L83)

## Verification and scope

Reviewed the project overview, plan, research, IPC contract and Phase Zero results alongside the React editor, WASM geometry bridge, Rust import/render/export and storage paths, Tauri commands, Android media plugin, manifests, build configuration, fixtures and test harnesses. Later-phase features were outside the acceptance criteria.

| Check run during this review | Result |
|---|---|
| `cargo test --locked --offline -p carousel-core -p carousel-wasm --quiet` | 71 tests passed, including storage recovery and seam fixtures |
| `pnpm test` | 21 tests passed |
| `pnpm typecheck` | Passed |

The findings above come from source inspection and allocation arithmetic. Browser parity, APK build/install, emulator timings and physical-phone checks were not rerun for this review. The physical-device gate remains open, including Instagram composer order, pinch/twist smoothness, device timings and memory, and the recovery check in PLAN §9. This report is the only repository change made for the review.
