# Phase 3 · Slice E: Photo dump and templates

Approved by the owner on 2026-12-23. Slice F (faces in Seam Safe) follows; see "Next".

## Decisions

- **E-1 A template is a recipe, not a saved thing.** `buildTemplate` turns plain data and photos into ordinary
  layers. No schema change, no placeholder layers, and every editor tool works on the result.
- **E-2 Photos come first.** The user picks a template, then photos; the project is made only once there are photos.
  With fewer photos than slots they repeat in order.
- **E-3 Every aspect.** Templates and dumps work at 3:4 (default), 4:5 and 1:1.
- **E-4 Checked by the core.** `pnpm check:templates` builds everything at every aspect. It must find no invalid
  project, no text on a cut, no wrapped line and no text cut off by its box.
- **E-5 Photo dump is rule-based** and not called AI. Photos keep their pick order, and every photo is used once.
- **E-6 All art and wording is our own.** No copied layouts, names or brand names.
- **E-7 Fresh ids on creation** (`adoptContent`): the preview cache is keyed by layer id.

## Contracts (frozen by E0)

- `src/templates/types.ts`: `TemplateSpec`, items, units, `DumpVariant`.
- `src/templates/build.ts`: `buildTemplate(spec, aspect, photos)`, `photoSlots(spec)`, `itemLayer(...)`,
  `draftProject(...)`, `withStableIds(...)`, `adoptContent(...)`.
- `src/templates/catalog/index.ts`: `FAMILIES`, `TEMPLATES`.
- `src/templates/dumpLayouts.ts`: `dumpVariants(photos, aspect, seed)`, `DUMP_MIN_PHOTOS`, `DUMP_MAX_PHOTOS`.
- `src/editor/actions.ts` `pickPhotos(sources, max)`: import with no project open.
- `src/projects/projects.ts` `createFromDraft(draft)`: saves, then opens the editor; false if it failed.
- `src/app/nav.ts`: screens `{ name: "templates" }` and `{ name: "dump" }`, both under Projects.

## Lanes

| Lane | Work | Files |
|---|---|---|
| E0 (lead) | contracts, builder, checker, navigation, `createFromDraft` | everything above |
| E1a | about 15 templates: dump, travel, panorama | `src/templates/catalog/{dump,travel,panorama}.ts` |
| E1b | about 15 templates: before/after, steps, minimal and film | `src/templates/catalog/{beforeAfter,steps,minimal}.ts` |
| E2 | Photo dump arrangements | `src/templates/dumpLayouts.ts`, `dumpLayouts.test.ts` |
| E3 | the two screens and the buttons on Projects | `src/create/*`, `src/projects/ProjectsScreen.tsx`, `src/ui/icons.tsx`, `App.css` (Projects buttons only) |

## Verification

- `pnpm typecheck`, `pnpm vitest run`, `pnpm check:templates`, `cargo test -p carousel-core`, `pnpm test:parity`
- One template of each family as a T3 parity fixture
- Emulator: a template and a photo dump, from pick to export

## Next: Slice F, faces

Research (2026-12-23): YuNet (232 KB, MIT) run by `tract` inside the Rust core. ML Kit and MediaPipe were rejected:
both merge the INTERNET permission and collect usage data. First a spike: APK growth, time and memory on the phone,
and recall on freely licensed group photos kept outside the repo. Fallback: `rustface`.

## Results / status

Built 2026-12-23: 30 templates in 6 families, 6 Photo dump arrangements, both screens and the buttons on Projects.

Mac checks: 198 Rust tests, 588 vitest tests, clippy (core), typecheck, 29 Playwright tests (6 new T3 fixtures,
one template per family), and `check:templates`: 216 projects, no problems.

### Emulator run (release APK, 15.6 MB, AVD `carousel_4gb`)

Passed: all 6 arrangements with 9 numbered photos, each used once and in order; Shuffle; changing the size; "Use
this one"; the gallery, the template preview and Android back; a template with 4 photos picked out of order; export
of its 5 slides in 1.2 s. App process 126 MB PSS on the Photo dump screen. No crash in the log.

Fixed along the way:
1. Pacifico text vanished in templates: its box had no room for the core's inset (`bottomRoom` in `build.ts`).
2. Three panorama templates cut an ordinary photo down to a thin strip. They now use fewer slides or two photos.
3. Film could show photo 2 above photo 1.
4. The picker did not promise the picking order. It now numbers the photos (`setOrderedSelection`); older pickers
   ignore this.
5. The parity test ran an unoptimised renderer (28 s for one template, now about 3 s): `opt-level = 2` for the
   core in dev builds.

6. Editing left- or right-aligned text moved it sideways, because the box shrank around its centre. The aligned
   edge now stays put (`fittedTransform`).

A second run after a cold start also passed: a 1:1 Travel template, editing its text, the message for fewer than
5 photos, export and save to the gallery (6 slides), and restore after a force stop. No crash in the log.

### Known limits

- Not run on a phone, and not judged with real photos yet.
- Templates with 7 or 8 slides look small in the gallery.
- Shuffle can now and then give the same Edge to edge layout again.
- Circles become ovals in some templates when the size changes.
- Photos picked but not used stay on disk until the next start.
