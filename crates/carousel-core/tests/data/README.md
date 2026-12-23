# Test data

`DisplayP3-v2-micro.icc` (456 bytes) is from
[saucecontrol/Compact-ICC-Profiles](https://github.com/saucecontrol/Compact-ICC-Profiles),
`profiles/DisplayP3-v2-micro.icc`, released to the public domain under **CC0 1.0 Universal**.
Used by the P3 → sRGB colour test in `src/color.rs`. No image files live here: image fixtures are
generated at runtime by the tests.

SHA-256: `cdb9ed06df5cc3be0c24f097407a490daee8ffce764fa8ff1dd66c8b5a591eb7`

`v1_project.json` is `fixtures/projects/text.json` exactly as Slice A wrote it (schemaVersion 1: no
`locked`/`hidden`, no text `weight`/`outline`/`shadow`). Never regenerate it: `tests/migration.rs`
checks it migrates to, and renders exactly like, today's `text.json`.

`v2_project.json` is `fixtures/projects/hidden.json` exactly as Slice B wrote it (schemaVersion 2: no
layer `frame`, no image `adjust`). Never regenerate it: `tests/migration.rs` checks it migrates to, and
renders exactly like, today's `hidden.json`.
