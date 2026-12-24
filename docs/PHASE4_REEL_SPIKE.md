# Phase 4 spike: Panorama Reel (2026-12-24)

**Question:** can the phone make a 15 s, 1080×1920, 30 fps reel in ≤ 60 s and ≤ 350 MB?
**Status:** passes on the emulator. **Not yet run on the phone, so the spike is still open.** The feature built on it: [PHASE4_SLICE_G.md](PHASE4_SLICE_G.md).

## How it works
- Pans a 9:16 window over the slides the app already exports, so the video shows the same pixels.
- OpenGL draws each frame straight into Android's own H.264 encoder (`MediaCodec` input surface,
  `MediaMuxer`). No library, no permission, no network.
- Only the slides in view are held as textures (2 at most in both runs).
- Each texture carries one pixel column from each neighbour, so smoothing never sees an edge at a cut.
- The pan rests 0.6 s at each end, and starts and stops softly.

## Results: `carousel_4gb` emulator, standalone test app
| Measure | Limit (15 s) | 10 slides, 15 s | 20 slides, 30 s |
|---|---|---|---|
| Time | ≤ 60 s | 4.4 s first run, 3.8 s second | 8.1 s |
| Peak memory (PSS) | ≤ 350 MB | 101 MB (test app alone; 21 MB before) | 123 MB |
| Frames | 450 | 450 | 900 |
| File size | – | 21.8 MB at 12 Mbps | 44.4 MB |

Ten decoded frames of the 15 s run matched the reference panorama at 34–37 dB PSNR. Error beside the cuts was
about the same as across the whole frame. Colours came out about 1–4 levels (of 255) darker.

## Not covered
- The phone's hardware encoder, and memory inside the real app with its web view open.
- Rendering the slides first: the time above starts from finished slide files.
- Sound, cancelling, saving to the gallery, sharing, and posting to Instagram.
- 3:4 slides are enlarged 1.33× to fill 1920 px, so they are a little softer than the carousel.
