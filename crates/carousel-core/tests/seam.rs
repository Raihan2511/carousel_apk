//! T2, the golden seam test (plan §8), plus the export file checks.
//!
//! 1. For every fixture project, the reference panorama (whole world in one
//!    pass) cropped to `[i·W, (i+1)·W)` must be pixel-identical to slide `i`
//!    from the production per-slide path.
//! 2. Some panoramas must also match committed PNGs in `fixtures/expected/`,
//!    checked by eye once, so a bug common to both paths cannot hide.
//!    Regenerate with `UPDATE_EXPECTED=1 cargo test -p carousel-core --test seam`,
//!    then look at the PNGs before committing them.
//! 3. Exported JPEGs carry the sRGB ICC profile and no EXIF.
//!
//! Fixtures come from `cargo run -p carousel-core --example gen_fixtures`.

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use carousel_core::export::export_slides;
use carousel_core::geometry::{self, layer_world_bounds, slide_rect};
use carousel_core::model::{AssetId, LayerKind, Project};
use carousel_core::platform::ImageProvider;
use carousel_core::render::{pixmap_to_rgba, render_reference_panorama, render_slide};
use carousel_core::text::FontSet;
use carousel_core::{Error, Result};

/// Fixtures with committed expected renders.
const EXPECTED: &[&str] = &[
    "transforms",
    "crop",
    "masks",
    "text",
    "portrait3x4",
    "hidden",
    "text_styles",
    "collage",
    "frames",
    "fills",
    "stickers",
    "filters",
];

/// PNG is lossless, so this only absorbs cross-architecture float rounding.
const EXPECTED_TOLERANCE: u8 = 1;

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn load_projects() -> Vec<(String, Project)> {
    let mut paths: Vec<PathBuf> = fs::read_dir(fixtures().join("projects"))
        .expect("tests/fixtures/projects exists; run the gen_fixtures example")
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    paths.sort();
    assert!(paths.len() >= 4, "expected at least 4 fixture projects, found {}", paths.len());
    paths
        .iter()
        .map(|p| {
            let name = p.file_stem().unwrap().to_string_lossy().into_owned();
            let project = serde_json::from_str(&fs::read_to_string(p).unwrap())
                .unwrap_or_else(|e| panic!("{}: {e}", p.display()));
            (name, project)
        })
        .collect()
}

#[test]
fn every_slide_is_pixel_identical_to_its_panorama_crop() {
    let fonts = FontSet::bundled();
    for (name, project) in load_projects() {
        let images = DirImages::new(fixtures().join("images"));
        assert!(crosses_a_seam(&project), "{name}: fixture must have a layer straddling a seam");
        let panorama = render_reference_panorama(&project, &images, &fonts).unwrap();
        let (sw, sh) = project.aspect.slide_size();
        assert_eq!((panorama.width(), panorama.height()), (sw * project.slide_count, sh));
        let pano = panorama.data();
        let row = (panorama.width() * 4) as usize;
        for i in 0..project.slide_count {
            let slide = render_slide(&project, i, &images, &fonts).unwrap();
            assert_eq!((slide.width(), slide.height()), (sw, sh), "{name} slide {i}");
            let mut diffs = 0usize;
            let mut first = None;
            for y in 0..sh as usize {
                let off = y * row + (i * sw * 4) as usize;
                let want = &pano[off..off + (sw * 4) as usize];
                let got = &slide.data()[y * (sw * 4) as usize..(y + 1) * (sw * 4) as usize];
                for x in 0..sw as usize {
                    if want[x * 4..x * 4 + 4] != got[x * 4..x * 4 + 4] {
                        diffs += 1;
                        first.get_or_insert((x, y, &want[x * 4..x * 4 + 4], &got[x * 4..x * 4 + 4]));
                    }
                }
            }
            assert_eq!(diffs, 0, "{name} slide {i}: {diffs} pixels differ from the panorama crop; first {first:?}");
        }
    }
}

/// Review finding #2: a text box pinched to 10x (and further, rotated) hangs
/// far outside the world. Export must only rasterise the visible part (this
/// used to allocate ~445 MiB for 9720x2400) and seams must stay exact.
#[test]
fn enlarged_text_far_past_the_world_still_matches_the_panorama() {
    let fonts = FontSet::bundled();
    let images = DirImages::new(fixtures().join("images"));
    let (_, base) = load_projects().into_iter().find(|(n, _)| n == "text").expect("text fixture");
    for (scale, rotation) in [(10.0, None), (20.0, Some(17.0))] {
        let mut project = base.clone();
        for layer in project.layers.iter_mut() {
            if matches!(layer.kind, LayerKind::Text { .. }) {
                layer.transform.width *= scale;
                layer.transform.height *= scale;
                if let Some(r) = rotation {
                    layer.transform.rotation_deg = r;
                }
            }
        }
        let panorama = render_reference_panorama(&project, &images, &fonts).unwrap();
        let (sw, sh) = project.aspect.slide_size();
        let row = (panorama.width() * 4) as usize;
        for i in 0..project.slide_count {
            let slide = render_slide(&project, i, &images, &fonts).unwrap();
            let differs = (0..sh as usize).any(|y| {
                let off = y * row + (i * sw * 4) as usize;
                panorama.data()[off..off + (sw * 4) as usize]
                    != slide.data()[y * (sw * 4) as usize..(y + 1) * (sw * 4) as usize]
            });
            assert!(!differs, "x{scale} rotation {rotation:?}: slide {i} differs from the panorama crop");
        }
    }
}

#[test]
fn panoramas_match_committed_expected_renders() {
    let update = std::env::var_os("UPDATE_EXPECTED").is_some_and(|v| v == "1");
    let fonts = FontSet::bundled();
    let images = DirImages::new(fixtures().join("images"));
    let dir = fixtures().join("expected");
    for (name, project) in load_projects().into_iter().filter(|(n, _)| EXPECTED.contains(&n.as_str())) {
        let actual = pixmap_to_rgba(&render_reference_panorama(&project, &images, &fonts).unwrap());
        let path = dir.join(format!("{name}.png"));
        if update {
            fs::create_dir_all(&dir).unwrap();
            actual.save(&path).unwrap();
            eprintln!("UPDATE_EXPECTED: wrote {}; check it by eye before committing", path.display());
            continue;
        }
        let expected = image::open(&path)
            .unwrap_or_else(|e| panic!("{}: {e}; generate with UPDATE_EXPECTED=1", path.display()))
            .to_rgba8();
        assert_eq!(expected.dimensions(), actual.dimensions(), "{name}");
        let mut worst = 0u8;
        let mut over = 0usize;
        for (e, a) in expected.as_raw().iter().zip(actual.as_raw()) {
            let d = e.abs_diff(*a);
            worst = worst.max(d);
            over += usize::from(d > EXPECTED_TOLERANCE);
        }
        assert_eq!(over, 0, "{name}: {over} channels differ by more than {EXPECTED_TOLERANCE} (worst {worst})");
    }
}

#[test]
fn a_slide_decodes_only_its_own_layers_at_the_required_size() {
    let fonts = FontSet::bundled();
    for (name, project) in load_projects() {
        for i in 0..project.slide_count {
            let images = DirImages::new(fixtures().join("images"));
            render_slide(&project, i, &images, &fonts).unwrap();
            let want: BTreeSet<(String, u32, u32)> = geometry::layers_on_slide(&project, i)
                .into_iter()
                .filter_map(|l| match &project.layers[l].kind {
                    LayerKind::Image { asset, .. } => {
                        let (w, h) = geometry::layer_decode_size(&project.layers[l])?;
                        Some((asset.0.clone(), w, h))
                    }
                    _ => None,
                })
                .collect();
            let got: BTreeSet<_> = images.requests.lock().unwrap().iter().cloned().collect();
            assert_eq!(got, want, "{name} slide {i}");
        }
    }
}

/// P4: a blurred background covering the canvas is decoded at its blur
/// source size, well below what its box would need sharp.
#[test]
fn a_blurred_image_decodes_below_its_required_size() {
    let fonts = FontSet::bundled();
    let images = DirImages::new(fixtures().join("images"));
    let (_, project) = load_projects().into_iter().find(|(n, _)| n == "filters").expect("filters fixture");
    let (layer, asset, required, blur_size) = project
        .layers
        .iter()
        .find_map(|l| match &l.kind {
            LayerKind::Image { asset, src_width, src_height, crop, adjust: Some(a) } if a.blur > 0.0 => Some((
                l,
                asset,
                geometry::required_decode_size(&l.transform, crop, *src_width, *src_height),
                geometry::blur_source_size(*src_width, *src_height, a.blur),
            )),
            _ => None,
        })
        .expect("filters fixture has a blurred image");
    let decode = geometry::layer_decode_size(layer).unwrap();
    assert_eq!(decode, blur_size, "{}", layer.id);
    assert!(decode.0 < required.0 && decode.1 < required.1, "{}: decodes {decode:?}, needs {required:?} sharp", layer.id);
    render_slide(&project, 0, &images, &fonts).unwrap();
    let requests = images.requests.lock().unwrap();
    assert!(requests.contains(&(asset.0.clone(), decode.0, decode.1)), "{}: requests {requests:?}", layer.id);
    assert!(!requests.contains(&(asset.0.clone(), required.0, required.1)), "{}: decoded sharp size", layer.id);
}

#[test]
fn export_writes_ordered_jpegs_with_srgb_icc_and_only_a_capture_time() {
    let (_, project) = load_projects().into_iter().find(|(n, _)| n == "crop").expect("crop fixture");
    let images = DirImages::new(fixtures().join("images"));
    let fonts = FontSet::bundled();
    let out = tempfile::tempdir().unwrap();
    let report = export_slides(&project, &images, &fonts, out.path(), "carousel_test").unwrap();

    let names: Vec<String> =
        report.files.iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
    assert_eq!(names, ["carousel_test_01.jpg", "carousel_test_02.jpg", "carousel_test_03.jpg"]);
    assert_eq!(report.per_slide_ms.len(), 3);
    assert!(report.total_ms >= report.per_slide_ms.iter().sum::<u64>());

    let mut taken = Vec::new();
    for (i, file) in report.files.iter().enumerate() {
        let bytes = fs::read(file).unwrap();
        let segments = jpeg_segments(&bytes);
        // Exactly one APP1: our 83-byte EXIF with only DateTimeOriginal +
        // OffsetTimeOriginal (for gallery ordering). Nothing from the sources.
        let app1: Vec<&[u8]> = segments.iter().filter(|(m, _)| *m == 0xE1).map(|(_, p)| *p).collect();
        assert_eq!(app1.len(), 1, "{}: expected one APP1", file.display());
        assert!(app1[0].starts_with(b"Exif\0\0"), "{}: APP1 is not EXIF", file.display());
        let exif = exif::Reader::new().read_raw(app1[0][6..].to_vec()).expect("EXIF parses");
        let tags: Vec<_> = exif.fields().map(|f| f.tag).collect();
        assert_eq!(tags, vec![exif::Tag::DateTimeOriginal, exif::Tag::OffsetTimeOriginal], "{}", file.display());
        taken.push(exif.get_field(exif::Tag::DateTimeOriginal, exif::In::PRIMARY).unwrap().display_value().to_string());
        let icc: Vec<u8> = segments
            .iter()
            .filter(|(m, p)| *m == 0xE2 && p.starts_with(b"ICC_PROFILE\0"))
            .flat_map(|(_, p)| p[14..].to_vec())
            .collect();
        assert_eq!(icc, carousel_core::color::srgb_icc_profile(), "{}: embedded ICC is not sRGB", file.display());

        // Same pixels as the slide, up to JPEG q92 loss.
        let jpeg = image::load_from_memory(&bytes).unwrap().to_rgb8();
        let png = pixmap_to_rgba(&render_slide(&project, i as u32, &images, &fonts).unwrap());
        assert_eq!(jpeg.dimensions(), png.dimensions());
        let total: u64 =
            jpeg.pixels().zip(png.pixels()).map(|(j, p)| (0..3).map(|c| j[c].abs_diff(p[c]) as u64).sum::<u64>()).sum();
        let mae = total as f64 / (jpeg.width() * jpeg.height() * 3) as f64;
        assert!(mae < 2.0, "{}: mean abs error {mae:.2} vs the rendered slide", file.display());
    }
    // One second apart, in slide order, so galleries sort them correctly.
    let mut sorted = taken.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(sorted, taken, "capture times must be strictly increasing");
}

/// (marker, payload) for every segment before the scan.
fn jpeg_segments(bytes: &[u8]) -> Vec<(u8, &[u8])> {
    assert_eq!(&bytes[..2], [0xFF, 0xD8], "not a JPEG");
    let mut out = Vec::new();
    let mut i = 2;
    while i + 4 <= bytes.len() && bytes[i] == 0xFF {
        let marker = bytes[i + 1];
        if marker == 0xDA {
            break;
        }
        let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
        out.push((marker, &bytes[i + 4..i + 2 + len]));
        i += 2 + len;
    }
    out
}

fn crosses_a_seam(project: &Project) -> bool {
    project.layers.iter().any(|l| {
        let b = layer_world_bounds(&l.transform);
        (1..project.slide_count).any(|s| {
            let seam = slide_rect(project.aspect, s).x;
            b.x < seam && seam < b.x + b.w
        })
    })
}

/// `<dir>/<assetId>.png`, decoded once, resized down to the requested size
/// (never up). Kept in step with the copies in `examples/render_fixture.rs`
/// and `tests/migration.rs`; also records every request.
struct DirImages {
    dir: PathBuf,
    decoded: Mutex<HashMap<AssetId, Arc<image::RgbaImage>>>,
    requests: Mutex<Vec<(String, u32, u32)>>,
}

impl DirImages {
    fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into(), decoded: Mutex::new(HashMap::new()), requests: Mutex::new(Vec::new()) }
    }
}

impl ImageProvider for DirImages {
    fn image_for(&self, asset: &AssetId, min_width: u32, min_height: u32) -> Result<Arc<image::RgbaImage>> {
        self.requests.lock().unwrap().push((asset.0.clone(), min_width, min_height));
        let mut decoded = self.decoded.lock().unwrap_or_else(|p| p.into_inner());
        let full = match decoded.get(asset) {
            Some(img) => img.clone(),
            None => {
                let path = self.dir.join(format!("{}.png", asset.0));
                let img = image::open(&path).map_err(|e| Error::MissingAsset(format!("{}: {e}", path.display())))?;
                let img = Arc::new(img.to_rgba8());
                decoded.insert(asset.clone(), img.clone());
                img
            }
        };
        if min_width >= full.width() && min_height >= full.height() {
            return Ok(full);
        }
        let (w, h) = (min_width.clamp(1, full.width()), min_height.clamp(1, full.height()));
        Ok(Arc::new(image::imageops::resize(&*full, w, h, image::imageops::FilterType::Triangle)))
    }
}
