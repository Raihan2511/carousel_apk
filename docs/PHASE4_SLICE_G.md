# Phase 4, Slice G: Panorama Reel

After an export, **Make a Reel** turns the slides into one moving 9:16 video, on the phone. The spike behind it is in
[PHASE4_REEL_SPIKE.md](PHASE4_REEL_SPIKE.md).

## Decisions

| # | Decision | Why |
|---|---|---|
| G-1 | Pan over the exported slide files instead of rendering the canvas again | The video shows the same picture as the carousel, and only the slides in view are in memory |
| G-2 | Android's own encoder (`ReelEncoder.kt`), no library | Nothing to download, no permission, still offline |
| G-3 | 8, 15 or 30 seconds; the suggestion follows the number of slides | About a second and a half a slide |
| G-4 | The preview draws the slides with the same curve (`src/reel/pan.ts`) before anything is made | People can judge the speed at once. Both curves are tested against the same numbers |
| G-5 | Leaving the screen cancels | No work goes on that nobody can see |
| G-6 | A reel belongs to its export: an edit clears both | Never shares an older canvas |
| G-7 | Silent for now, and the screen says so | Instagram and TikTok add music when posting. Music from the user's own files comes later |

## Results (2026-12-24), `carousel_4gb` emulator, the real app, 5 slides

| Measure | Limit (15 s reel) | 15 s | 30 s |
|---|---|---|---|
| Time | ≤ 60 s | 6.2 s, 8.1 s while being measured | 12.5 s |
| Peak memory (app process PSS) | ≤ 350 MB | 142 MB, 67 samples | not measured over the whole run |
| File | – | 1080×1920, 450 frames, 13.2 MB | 900 frames, 37.3 MB |

- Preview, progress, Cancel, Back while making, playback in the app, Save (`Movies/Carousel Studio`) and the share
  sheet all worked. No crash.
- The memory figure leaves out the web view's separate renderer process.
- Checks: Rust, clippy, vitest (605), Playwright (29) and the Android unit tests (7) pass.

## Results (2026-12-24), realme RMX5116, Android 16, 10 slides of real photos

| Measure | Limit | Result |
|---|---|---|
| Time, 15 s reel | ≤ 60 s | about 8 s, read from screenshots while memory was being sampled |
| Peak memory, 15 s reel | ≤ 350 MB | 272 MB plain (80 samples), 289 MB with a blurred background (45 samples) |
| Peak memory, export | ≤ 350 MB | 280 MB plain; **353 MB with a blurred photo background (over)** |
| Peak memory, adding that background | ≤ 300 MB | **369 MB (over)** |

- One run each; app process PSS only. No crash. The background problem belongs to the editor, not the reel.

## Not tested
- Posting to Instagram or TikTok, and phones that only manage 720×1280.
- A full disk (the check is there; only its message is tested).

## Phone checklist
- [x] A 15 s reel of 10 slides takes ≤ 60 s and ≤ 350 MB
- [ ] It moves smoothly, with no line at the cuts and the right colours
- [ ] Instagram and TikTok accept it from the share sheet
