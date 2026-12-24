# Carousel Studio: start here

Read this first. It covers what we're building and why, how far we've got, what's left, how the app is
put together, and how we work. Each section links to the detailed document.

*Last updated 2026-12-22 · repo `Raihan2511/carousel_apk` · branch `main`*

---

## 1. The goal

> **Seamless carousels that never cut a face, never lose your work and never leave your phone.**

Carousel Studio is a **free, offline Android app** (macOS later) for making seamless Instagram carousels.
You place photos and text on one long canvas, and the app cuts it into slides that join perfectly when
someone swipes through the post. Later it also exports TikTok photo posts and a panning "Panorama Reel" video.

**Rules we don't break**

| Rule | Why |
|---|---|
| **100% free:** no ads, no watermark, no account, no in-app purchases | Paywalls and surprise charges are the #1 complaint about rival apps ([RESEARCH.md](RESEARCH.md) §4) |
| **Fully offline:** the app has **no internet permission** | Your photos never leave the phone; nothing to hack or leak |
| **Preview = export:** what you see is pixel-for-pixel what you post | Bad seams and quality loss are top complaints |
| **Never lose work:** autosave every second, crash recovery | "All my work is GONE" is a top complaint |
| **Our own name, look and designs:** we copy the *category*, not SCRL | "SCRL" is a registered trademark |
| **The engine (`carousel-core`) never depends on Tauri** | If Tauri fails on a phone, a Flutter UI can sit on the same engine |
| **No personal photos or signing keys in git** | The repo is public |

---

## 2. Where we are

```mermaid
flowchart LR
    P0["Phase 0<br/>Feasibility<br/>✅ emulator<br/>✅ phone speed"]:::now
    P1["Phase 1<br/>Editor MVP<br/>🔨 Slices A + B built"]:::now
    P2["Phase 2<br/>Collage kit<br/>🔨 built, phone check left"]:::now
    P3["Phase 3<br/>Templates +<br/>Seam Safe<br/>🔨 Slices E, F built"]:::now
    P4["Phase 4<br/>Every format<br/>(TikTok, Reel)"]:::todo
    P5["Phase 5<br/>Release<br/>(Play Store, Mac)"]:::todo
    P0 --> P1 --> P2 --> P3 --> P4 --> P5
    classDef done fill:#c8f7c5,stroke:#2e7d32,color:#000
    classDef now fill:#fff3b0,stroke:#b58900,color:#000
    classDef todo fill:#eeeeee,stroke:#999,color:#000
```

**Overall:** about **15%** of the way to a Play Store release. The hard, risky part is proven: the engine,
Android integration, memory and pixel-exact seams. Most of what's left is building the features on top of it.

| Phase | Status | Gate to move on |
|---|---|---|
| 0 · Feasibility | ✅ all 13 pass on the emulator; **speed, memory and smoothness pass on a real phone** (realme P4 Pro, Android 16). Open: Instagram composer order and the 3:4 crop check | Owner confirms the two Instagram checks |
| 1 · Editor MVP | **Slice A committed and pushed; Slice B built and passed on the emulator (2026-12-23), not yet on the phone.** Slice A ([PHASE1_SLICE_A.md](PHASE1_SLICE_A.md)): dark Projects / Editor / Export done screens, undo/redo, snapping, project thumbnails, quality report. Slice B ([PHASE1_SLICE_B.md](PHASE1_SLICE_B.md)): text tool with fonts, weight, outline and shadow; layers sheet (reorder, hide, lock); Seam Safe v1 with a one-tap fix and an export gate; Instagram-style swipe preview; schema v2. All free checks and the T3 parity test pass on the Mac. Neither slice has been run on the phone yet | §5 acceptance list |
| 2 · Collage kit | **Built and passed on the emulator (2026-12-23), not yet on the phone.** Engine and data model: [PHASE2_SLICE_C.md](PHASE2_SLICE_C.md). Screens: [PHASE2_SLICE_D.md](PHASE2_SLICE_D.md) | Its checklist in §4 |
| 3 · Templates + Smart | **Slice E built and passed on the emulator (2026-12-23), not yet on the phone:** Photo dump and 30 templates ([PHASE3_SLICE_E.md](PHASE3_SLICE_E.md)). **Slice F built and passed on the emulator, not yet on the phone:** Seam Safe for faces ([PHASE3_SLICE_F.md](PHASE3_SLICE_F.md)) | Its checklist in §4 |
| 4 · Every format | **Slice G built, passed on the emulator, within its limits on the phone (2026-12-24), not yet posted:** Panorama Reel ([PHASE4_SLICE_G.md](PHASE4_SLICE_G.md)). TikTok photo carousel not started | Its phone checklist |
| 5 · Release | Not started | Play listing live |

### Checkpoints so far

| Date | Checkpoint | Commit(s) |
|---|---|---|
| 2026-12-20 | Repo created (public), claude-kit set up, `.gitignore` for keys and photos | `3553659` |
| 2026-12-20 | Plan approved, MIT licence | `28e0639` |
| 2026-12-20 | Toolchain installed (Rust, Android Studio, SDK/NDK), Tauri 2 + React scaffold builds an APK | `83654bf` |
| 2026-12-20 | **Phase 0 spike built and tested on the 4 GB emulator** (engine, Android plugin, preview, tests) | `41568db` `ad5f884` `61e0ac8` `ab9853c` `0d266f3` |
| 2026-12-20 | Market research done; phases 1–5 and decisions written down | `308a114` |
| 2026-12-21 | Clean reinstall of the pushed code, full flow re-tested on the emulator: all pass | (this doc) |
| 2026-12-21 | Code review: 5 bugs + 2 test-tool problems fixed, each with a test, all re-checked on the emulator | (this doc) |
| 2026-12-21 | **Phase 0 on a real phone** (realme P4 Pro 5G, Android 16): every speed and memory limit passes; Share now opens the system sheet (any app) | (this doc) |
| 2026-12-22 | Phase 1 Slice A planned and approved ([PHASE1_SLICE_A.md](PHASE1_SLICE_A.md)) | — |
| 2026-12-22 | Phase 1 Slice A built: Projects, Editor and Export done screens, undo, snapping; free checks and parity green on the Mac; committed and pushed | `8e72b45` … `2715829` |
| 2026-12-23 | Phase 1 Slice B built ([PHASE1_SLICE_B.md](PHASE1_SLICE_B.md)): text tool, layers sheet, Seam Safe v1, swipe preview, schema v2; free checks and parity green on the Mac; emulator run passed after 3 fixes (double tap, compact text sheet, view follows a seam fix) | (this doc) |
| next | Slices A + B on the emulator (script in PHASE1_SLICE_B.md), then the phone (memory, typing latency); owner checks the Instagram composer and 3:4 crop | — |

---

## 3. Phase 0 checklist (feasibility)

Full numbers are in [PHASE0_RESULTS.md](PHASE0_RESULTS.md); test definitions are in [PLAN.md](PLAN.md) §9.

| ID | Test | Emulator | Phone |
|---|---|---|---|
| P0-1 | Release APK builds, ≤ 30 MB, cold start ≤ 2.5 s | ✅ 13 MB, 0.09–0.22 s | ✅ 0.30–0.60 s |
| P0-2 | Photo Picker, 20 mixed photos, no permission prompt | ✅ | — |
| P0-3 | Import speed (≤ 1 s median per photo) | ✅ 71 ms median | ✅ 322 ms median |
| P0-4 | HEIC, EXIF orientation, colour (sRGB), no GPS in exports | ✅ | — |
| P0-5 | Peak memory ≤ 300 MB import / ≤ 350 MB export | ✅ 125 / 147 MB | ✅ 230 / 269 MB |
| P0-6 | Export 10 slides ≤ 8 s | ✅ 1.5 s | ✅ 2.8 s |
| P0-7 | Smooth preview ≥ 50 fps | ✅ 60 fps drag | ✅ drag by hand (p99 34 ms) · ⏳ pinch report |
| P0-8 | Slides land in the gallery in order | ✅ | — |
| P0-9 | **Instagram composer opens with all slides in order** | share sheet ✅ | ⏳ owner to confirm in Instagram |
| P0-10 | Works with no internet permission | ✅ zero permissions | — |
| P0-11 | Crash recovery, ≤ 1 s of work lost | ✅ | ⏳ truncated-file test (optional) |
| P0-12 | Seam test pixel-exact + preview/export parity | ✅ | — |
| P0-13 | Engine builds without Tauri | ✅ | — |
| new | **Instagram keeps 3:4 (1080×1440) uncropped**: decides the default size | — | ⏳ |

---

## 4. All phases at a glance

Each phase ends with a **working APK on the phone**, all tests green, and a push to GitHub.

### Phase 1 · Editor MVP: "a real app you can use"
The full spec is in §5 below.
Slices A and B are built but not yet tried on the phone, so nothing below is ticked yet (a tick means it
works on the phone). 🔨 = built (Slice A or B), waiting for the emulator and phone runs.
- [ ] 🔨 Projects screen (list, new, open, duplicate, rename, delete with undo)
- [ ] 🔨 Slide editor: zoom into one slide, swipe between slides, whole-panorama overview
- [ ] 🔨 Move / resize / rotate with handles; snapping to seams, centres, edges
- [ ] 🔨 Layers list (reorder, lock, hide, delete, duplicate): Slice B Layers sheet
- [ ] 🔨 Undo / redo
- [ ] 🔨 Text tool: your own words, font, weight, size, colour, alignment (Slice B; plus outline and shadow)
- [ ] 🔨 Choose size (3:4 default, 4:5, 1:1) and 2–20 slides
- [ ] 🔨 Instagram-style swipe preview (Slice B)
- [ ] 🔨 Seam Safe v1: warns when text sits on a cut, one-tap fix, export gate (Slice B)
- [ ] 🔨 Export quality report
- [ ] 🔨 Clean mobile design (replaces the Phase 0 test screen): dark Projects, Editor and Export done in Slice A; text, layers and Seam Safe sheets and the preview in Slice B

### Phase 2 · Collage kit (your first pick after the editor)
- [ ] 🔨 Grid layouts inside a slide and across slides (2, 3, 4-up, mosaic)
- [ ] 🔨 Crop and pan a photo inside its frame
- [ ] 🔨 Masks: rounded, circle, arch, blob
- [ ] 🔨 Borders and frames: thin, film strip, polaroid, torn edge (our own designs)
- [ ] 🔨 Backgrounds: colour, gradient, blurred photo, paper texture
- [ ] 🔨 Stickers and shapes (our own SVG set)
- [ ] 🔨 8–12 filters (warm, film, faded, B&W, vivid…), identical in preview and export

### Phase 3 · Templates + Smart
- [ ] 🔨 About 30 templates in 6 families (photo dump, travel, panorama reveal, before/after, step-by-step text, minimal/film)
- [ ] 🔨 "Photo dump in one tap": pick 5–20 photos, swipe through ready layouts
- [ ] 🔨 Seam Safe v2: on-device face detection, "move off the seam" in one tap
- [ ] 🔨 Instagram profile-grid thumbnail preview (built in Phase 2)

### Phase 4 · Every format
- [ ] Spike first: 15 s 1080×1920 reel renders in ≤ 60 s and ≤ 350 MB on the phone
- [ ] TikTok photo carousel export (9:16, up to 35)
- [ ] 🔨 **Panorama Reel** MP4: the panorama pans across a 9:16 video
- [ ] Optional music for the Reel from your own files

### Phase 5 · Release
- [ ] Onboarding, app icon, store screenshots
- [ ] Release signing (key kept outside the repo)
- [ ] Google Play listing: "100% free · offline · no account · no watermark"
- [ ] macOS build from the same code

---

## 5. Phase 1 specification (draft)

This is a draft. The `architect` agent turns it into work lanes before any code is written, and you
approve the screen designs first.

### Screens

```mermaid
flowchart LR
    A[Projects] -->|New: size + slides| B[Editor]
    A -->|Open| B
    B -->|Add photos| P[Android Photo Picker] --> B
    B -->|Preview| C[Instagram preview<br/>swipe the slides]
    C -->|Back| B
    B -->|Export| D[Export done<br/>quality report]
    D -->|Save| G[(Gallery)]
    D -->|Share| I[Instagram / other apps]
    D -->|Back| B
```

| Screen | Must do |
|---|---|
| **Projects** | Grid of projects with a thumbnail of slide 1, newest first. New project asks for size (3:4 / 4:5 / 1:1) and slide count (2–20). Long-press: duplicate, rename, delete (with undo snackbar). |
| **Editor** | One slide fills the screen, with the neighbouring slides peeking at the edges so you see the seam. Swipe or tap the overview strip to move between slides. Pinch on empty canvas zooms the view; pinch on a photo resizes it. Bottom toolbar: Photos · Text · Layers · Preview · Export. Undo/redo at the top. |
| **Layers sheet** | List, top layer first, with thumbnails. Drag to reorder. Lock, hide, duplicate, delete. |
| **Text sheet** | Edit the text, font (bundled), weight (regular/bold), size, colour, alignment. |
| **Instagram preview** | Swipe through the slides exactly as Instagram shows them, at the chosen size, with dots. |
| **Export done** | Thumbnails of the slides, the quality report (size, pixels, colour profile, "no location data"), and Save / Share. |

### Behaviour

| Feature | Rule |
|---|---|
| Snapping | Layer edges and centres snap to slide seams, slide centres and canvas edges within 8 screen px. A guide line shows while snapped. |
| Undo/redo | Every change is a command. 200 steps, kept per project while the app is open. |
| Seam Safe v1 | A text layer crossing a seam gets a warning badge. Tap it to nudge the text fully onto the nearer slide. |
| Autosave | Unchanged from Phase 0: ≤ 1 s after an edit, and when the app goes to the background. |
| Default size | 3:4 (1080×1440), unless the Phase 0 phone check shows Instagram crops it; then 4:5. |

### Fix the Phase 0 known gaps
- PNG proxies for photos with transparency (preview currently flattens to white). Cut from Slice A (its first cut item); still open
- Text weight field in the model (Bold is bundled but can't be selected). Built in Slice B (schema v2, one v1→v2 migration); waiting for the phone run
- Check that the background is opaque when a project is loaded. Done in Slice A: `save_project` refuses a translucent background, an older file is repaired when read

### Acceptance (Phase 1 is done when)
1. Every item in the Phase 1 checklist works on the phone.
2. `cargo test`, `pnpm test`, `pnpm test:parity` and `pnpm typecheck` all pass, with new fixtures for text weight and 3:4.
3. Phase 0 limits still hold: memory ≤ 350 MB, 10-slide export ≤ 8 s, ≥ 50 fps.
4. Emulator run recorded (like the Phase 0 demo) and a real post made from the phone.
5. Docs updated: this file, PLAN.md, IPC.md (new commands).

---

## 6. Architecture

### The pieces

```mermaid
flowchart TB
    subgraph APP["Android app (APK) · later also macOS"]
        direction TB
        subgraph UI["WebView UI: React + TypeScript (src/)"]
            ED["Editor · Konva canvas<br/>src/editor/"]
            WASM["carousel-wasm<br/>same geometry as export"]
            ED --> WASM
        end
        SHELL["Tauri 2 shell (src-tauri/)<br/>thin commands, no logic"]
        subgraph CORE["carousel-core: pure Rust engine (crates/carousel-core/)"]
            direction LR
            M[model + geometry]
            IMP[import<br/>HEIC · EXIF · colour]
            R[render + export<br/>slide by slide]
            S[store<br/>autosave · recovery]
            G[gc<br/>asset cleanup]
            C[decode cache<br/>128 MB budget]
        end
        KT["Kotlin plugin android-media<br/>Photo Picker · HEIC decode<br/>MediaStore · share intent"]
        UI -- "invoke (docs/IPC.md)" --> SHELL
        SHELL --> CORE
        CORE -.->|"platform traits: HeifDecoder, MediaSink"| KT
        SHELL --> KT
    end
    KT --> PICK[[Android Photo Picker]]
    KT --> GAL[("Gallery / MediaStore")]
    KT --> IG[[Instagram / share sheet]]
```

- **`carousel-core`** does all the real work, in pure Rust with no Tauri dependency. It can be tested on the
  Mac and reused under a Flutter UI if ever needed.
- **`carousel-wasm`** gives the preview **the same maths** as the export. That's why the preview and the
  exported slides match pixel for pixel.
- **`src-tauri`** only passes arguments through. **The Kotlin plugin** does the Android-only jobs.
- Text is laid out and drawn **only in Rust**, for both the preview and the export, so line breaks can't differ.

### What happens when you make a carousel

```mermaid
sequenceDiagram
    actor You
    participant UI as Editor (React/Konva)
    participant Core as carousel-core (Rust)
    participant And as Android (Kotlin)
    You->>UI: Import photos
    UI->>And: Photo Picker (no permissions)
    And-->>UI: copies of picked files
    UI->>Core: import_files
    Core->>Core: detect format, decode (HEIC via Android),<br/>rotate upright, convert to sRGB,<br/>dedupe by hash, make 1600 px proxy
    Core-->>UI: proxies
    You->>UI: move / scale / rotate / add text
    UI->>Core: save_project (≤ 1 s after each edit, atomic)
    You->>UI: Export
    UI->>Core: export_project
    loop each slide (one at a time, bounded memory)
        Core->>Core: draw only the layers on this slide → 1080 px JPEG + sRGB profile
    end
    Core-->>UI: slide files
    You->>UI: Save / Share
    UI->>And: MediaStore save (in order) / share to Instagram
```

### Where data lives on the phone

```mermaid
flowchart LR
    subgraph DATA["App data (kept)"]
        PJ["projects/ID/project.json<br/>+ .bak (last good copy)<br/>+ .session (open = crash marker)"]
        AS["assets/HASH.orig<br/>original photos"]
    end
    subgraph CACHE["App cache (rebuildable)"]
        PX["proxies/ 1600 px + 256 px thumbs"]
        EX["exports/ finished slides"]
    end
    PJ -- refers to --> AS
    AS -- rebuilt on demand --> PX
    GC{{"gc: delete unused assets<br/>older than 24 h"}} --> AS
```

Full detail: [PLAN.md](PLAN.md) §1–§6.

---

## 7. How we work

```mermaid
flowchart LR
    Q[Your idea /<br/>request] --> R[Research<br/>scout agents]
    R --> PL[Plan<br/>architect · you approve]
    PL --> B[Build in parallel<br/>builder lanes]
    B --> IN[Integrate<br/>+ fix the seams]
    IN --> T[Free checks<br/>cargo test · vitest · parity]
    T --> E[Emulator run<br/>screenshots + video]
    E --> PH[Phone run<br/>you hold the phone]
    PH --> CM[Commit + push<br/>only after you say yes]
    CM --> DOC[Update docs<br/>this file + results]
    DOC --> Q
```

- **Nothing is committed or pushed without your yes.** Force-push and hard reset are blocked.
- **No phase starts before the previous one passes its gate.**
- Every claim in the docs comes with a measured number or a test.

### Tests that guard quality

| Test | What it proves | Command |
|---|---|---|
| T1 unit | Geometry, EXIF orientations, colour, memory budget, autosave, cleanup | `cargo test -p carousel-core` |
| T2 seam | Every slide is **pixel-identical** to the same crop of the full panorama | `cargo test -p carousel-core --test seam` |
| T3 parity | The preview matches the export (±1 px, ≤ 2/255 colour error) | `pnpm test:parity` |
| UI unit | Store, caches, IPC types, autosave/export/import flows | `pnpm test` · `pnpm typecheck` |
| Android unit | All-or-nothing gallery save | `cd src-tauri/gen/android && ./gradlew :tauri-plugin-android-media:testDebugUnitTest` |
| Device | The Phase 0 checklist on the emulator and the phone | see [PHASE0_RESULTS.md](PHASE0_RESULTS.md) |

---

## 8. Document map

| Document | What it's for |
|---|---|
| **docs/OVERVIEW.md** (this file) | Goal, progress, checklists, diagrams. **Start here.** |
| [docs/PLAN.md](PLAN.md) | Full technical plan: architecture, image pipeline, storage, Android, tests, Phase 0 limits, phases |
| [docs/PHASE0_RESULTS.md](PHASE0_RESULTS.md) | Measured Phase 0 results, problems fixed, known gaps, how to reproduce |
| [docs/IPC.md](IPC.md) | The contract between the UI and the Rust side (every command) |
| [docs/PHASE1_SLICE_A.md](PHASE1_SLICE_A.md) | Phase 1 Slice A: decisions, contracts, lanes and how it is verified |
| [docs/PHASE1_SLICE_B.md](PHASE1_SLICE_B.md) | Phase 1 Slice B: text tool, layers, Seam Safe v1, preview; decisions, contracts, results and known issues |
| [docs/PHASE0_CODE_REVIEW.md](PHASE0_CODE_REVIEW.md) | Independent review of the Phase 0 code; all findings fixed (see PHASE0_RESULTS) |
| [docs/RESEARCH.md](RESEARCH.md) | Market, platform rules, engagement data, user complaints, with sources |
| [README.md](../README.md) | One-paragraph summary for visitors |
| [LICENSE](../LICENSE) | MIT |

---

## 9. Open items and promises not yet kept

Things the plan promised that aren't done yet. They aren't hidden; each one is scheduled.

| Item | Promised in | When |
|---|---|---|
| Physical-phone checks (P0-1/3/5/6/7 timings, P0-9 Instagram, 3:4 check) | PLAN §9 | **Next** |
| `scripts/check-private.sh` pre-commit guard (blocks keys and personal photos) | PLAN §7 | Start of Phase 1. `.gitignore` already blocks them. |
| `cargo-deny` ban on network crates | PLAN §2 | Start of Phase 1. The app already has no internet permission. |
| CI (GitHub Actions) running the free checks on every push | PLAN §1 | Phase 1 |
| Refresh the local `CLAUDE.md` with real commands (`/port-setup`) | PLAN §10 | Before Phase 1 |
| Known gaps: PNG transparency in preview, text weight, opaque-background check, worst-case export time | PHASE0_RESULTS | Phase 1 (text weight built in Slice B, opaque background done in Slice A) |
| Slice B known issues: box-based Seam Safe, picker labels in stand-in faces, no downgrade to a Slice A APK (see [PHASE1_SLICE_B.md](PHASE1_SLICE_B.md) "Results / status") | PHASE1_SLICE_B | Emulator / phone run, then Phase 3 for ink-based Seam Safe |
| Reopening a big project re-hashes every original photo (`proxy_info`): measure on the phone first | PHASE0_CODE_REVIEW | Phone run, then Phase 1 if slow |
| Friendly import error text (shows the picker's copy name today) | PHASE0_RESULTS | Done in Slice A ("2 of 5 photos couldn't be added"; other failures in plain words, raw text in the log only). Autosave and preview errors are in plain words too since Slice B (raw text in the log only) |
