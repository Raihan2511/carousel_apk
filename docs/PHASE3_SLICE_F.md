# Phase 3, Slice F: Seam Safe for faces

The app now notices when a cut goes through someone's face, and moves it off with one tap. Photo dump and templates
keep faces off the cuts by themselves. Everything runs on the device; it finds faces, it does not recognise anyone.

## Decisions

| # | Decision | Why |
|---|---|---|
| F-1 | YuNet (MIT, 203 KB of weights) run by our own ~200 lines (`detect.rs`), not an inference library | `tract` gave a 15 MB test program; our runner matches its outputs within 3e-6 and adds no dependency. ML Kit and MediaPipe bring an internet permission |
| F-2 | Look at the photo at 320 and 640 px, score 0.70 and up | 320 finds faces that fill the photo. The one false hit on the test photos scored 0.62 |
| F-3 | The maths is in the core (`faces.rs`), shared through wasm | One rule for the badge, Export, Photo dump and templates |
| F-4 | A fix slides the photo in its box, then zooms up to 1.35×, then moves a photo that fits on one slide | The layout stays as it was made |
| F-5 | Leave room for hair (0.35 of the face's width), or 0.1 where people stand too close | The detector's box stops at the skin |
| F-6 | Not reported: small people in the background, faces under another photo, blurred or faded backdrops | A warning nobody agrees with gets ignored |
| F-7 | Faces are remembered next to the proxy (`_faces1.json`) and removed with the photo | A photo is looked at once |

## Results (2026-12-23)

- Spike, 8 freely licensed photos kept outside the repo: found faces with glasses, in profile, in silhouette, and more
  than 100 in a crowd (that one at 1280 px, which the app does not use). About 75 ms a photo on the Mac.
- 84 template and Photo dump layouts, one simulated face per photo: 24 photos with a face on a cut before, 0 after.
- Emulator, with drawn faces: 0.1 to 0.3 s a photo; all 6 Photo dump arrangements; the badge, Fix seam button, Export
  question, Fix all and Undo. 96 MB PSS, no crash, no internet permission.
- APK 16.3 MB (was 15.6 MB).

## Known limits

- Not run on a phone, and Photo dump not judged with real photos of people.
- Shadowed, turned-away or very small faces can be missed. Pets are not looked for.
- A close-up wider than a slide has no fix; Export says so and still lets you export.
- Zooming in to clear a face loses a little of the photo's edges.
