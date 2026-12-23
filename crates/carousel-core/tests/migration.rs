//! Schema migrations: a v1 (Slice A) or v2 (Slice B) file migrates to exactly
//! what the app writes today (v3, Slice C), a file from a newer app is
//! reported and left alone, and a hidden layer is drawn nowhere while a
//! locked one is drawn as usual.
#![cfg(feature = "engine")]

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use carousel_core::geometry::{layer_world_bounds, slide_rect};
use carousel_core::model::{AssetId, Project, SCHEMA_VERSION};
use carousel_core::platform::{AppDirs, ImageProvider};
use carousel_core::render::{render_reference_panorama, render_slide};
use carousel_core::store::{list_summaries, open_project, parse_project, save_project};
use carousel_core::text::FontSet;
use carousel_core::{Error, Result};

fn manifest() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn fixture(name: &str) -> (String, Project) {
    let json = fs::read_to_string(manifest().join("tests/fixtures/projects").join(format!("{name}.json"))).unwrap();
    let project = parse_project(&json).unwrap();
    (json, project)
}

/// Every slide and the reference panorama, as raw premultiplied bytes.
fn renders(project: &Project) -> Vec<Vec<u8>> {
    let fonts = FontSet::bundled();
    let images = DirImages::new(manifest().join("tests/fixtures/images"));
    let mut out: Vec<Vec<u8>> =
        (0..project.slide_count).map(|i| render_slide(project, i, &images, &fonts).unwrap().data().to_vec()).collect();
    out.push(render_reference_panorama(project, &images, &fonts).unwrap().data().to_vec());
    out
}

fn crosses_a_seam(project: &Project, id: &str) -> bool {
    let l = project.layers.iter().find(|l| l.id == id).unwrap();
    let b = layer_world_bounds(&l.transform);
    (1..project.slide_count).any(|s| {
        let seam = slide_rect(project.aspect, s).x;
        b.x < seam && seam < b.x + b.w
    })
}

#[test]
fn v1_file_migrates_to_the_regenerated_fixture_and_renders_the_same() {
    let v1 = fs::read_to_string(manifest().join("tests/data/v1_project.json")).unwrap();
    // The copy must stay a real Slice A file.
    assert!(v1.contains("\"schemaVersion\": 1"), "tests/data/v1_project.json is no longer v1");
    for field in ["locked", "hidden", "weight", "outline", "shadow", "frame", "adjust"] {
        assert!(!v1.contains(&format!("\"{field}\"")), "v1 file already has `{field}`");
    }

    let migrated = parse_project(&v1).unwrap();
    assert_eq!(migrated.schema_version, SCHEMA_VERSION);
    let (current_json, current) = fixture("text");
    assert_eq!(migrated, current);
    // Byte for byte the JSON gen_fixtures (and the app) writes: every current field explicit.
    assert_eq!(serde_json::to_string_pretty(&migrated).unwrap() + "\n", current_json);

    assert!(renders(&migrated) == renders(&current), "migrated v1 project renders differently from text.json");
}

#[test]
fn v2_file_migrates_to_the_regenerated_fixture_and_renders_the_same() {
    let v2 = fs::read_to_string(manifest().join("tests/data/v2_project.json")).unwrap();
    // The copy must stay a real Slice B file, with images, text and both flags.
    assert!(v2.contains("\"schemaVersion\": 2"), "tests/data/v2_project.json is no longer v2");
    for field in ["frame", "adjust"] {
        assert!(!v2.contains(&format!("\"{field}\"")), "v2 file already has `{field}`");
    }
    for kind in ["image", "shape", "text"] {
        assert!(v2.contains(&format!("\"type\": \"{kind}\"")), "v2 file has no {kind} layer");
    }

    let migrated = parse_project(&v2).unwrap();
    assert_eq!(migrated.schema_version, SCHEMA_VERSION);
    let (current_json, current) = fixture("hidden");
    assert_eq!(migrated, current);
    // Byte for byte: every layer gains `"frame": null`, every image kind `"adjust": null`.
    assert_eq!(serde_json::to_string_pretty(&migrated).unwrap() + "\n", current_json);

    assert!(renders(&migrated) == renders(&current), "migrated v2 project renders differently from hidden.json");
}

#[test]
fn a_v3_field_already_present_in_a_v2_file_is_kept() {
    let v2 = fs::read_to_string(manifest().join("tests/data/v2_project.json")).unwrap();
    let frame = r#""frame": {"style": "thin", "color": {"r": 1, "g": 2, "b": 3, "a": 255}, "size": 0.05}"#;
    let with_frame = v2.replacen("\"hidden\": false", &format!("\"hidden\": false, {frame}"), 1);
    assert_ne!(with_frame, v2);
    let p = parse_project(&with_frame).unwrap();
    let frame = p.layers[0].frame.expect("frame kept");
    assert_eq!((frame.color.b, frame.size), (3, 0.05));
    assert!(p.layers[1..].iter().all(|l| l.frame.is_none()));
}

#[test]
fn a_v4_file_is_newer_schema_and_left_untouched() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = AppDirs { data: tmp.path().join("data"), cache: tmp.path().join("cache") };
    let (current_json, _) = fixture("hidden");
    let v4 = current_json.replace(&format!("\"schemaVersion\": {SCHEMA_VERSION}"), "\"schemaVersion\": 4");
    assert_eq!(SCHEMA_VERSION, 3, "update this test's version literal");
    assert_ne!(v4, current_json);
    let dir = dirs.projects().join("hidden");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("project.json");
    fs::write(&path, &v4).unwrap();

    assert!(matches!(parse_project(&v4), Err(Error::NewerSchema { found: 4, supported: 3 })));
    match open_project(&dirs, "hidden") {
        Err(Error::NewerSchema { found: 4, supported: 3 }) => {}
        other => panic!("expected NewerSchema, got {other:?}"),
    }
    // Not renamed to `.corrupt-*`, no `.session`, content unchanged.
    let names: Vec<String> =
        fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    assert_eq!(names, ["project.json"]);
    assert_eq!(fs::read_to_string(&path).unwrap(), v4);
}

#[test]
fn a_newer_schema_is_reported_and_never_renamed_or_replaced_by_its_backup() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = AppDirs { data: tmp.path().join("data"), cache: tmp.path().join("cache") };
    let (_, mut p) = fixture("text");
    p.id = "p1".into();
    p.name = "older".into();
    save_project(&dirs, &p).unwrap();
    p.name = "newer".into();
    save_project(&dirs, &p).unwrap();

    let dir = dirs.projects().join("p1");
    let path = dir.join("project.json");
    let current = fs::read_to_string(&path).unwrap();
    let future = current.replace(&format!("\"schemaVersion\": {SCHEMA_VERSION}"), "\"schemaVersion\": 99");
    assert_ne!(future, current);
    fs::write(&path, &future).unwrap();
    let names = || {
        let mut v: Vec<String> =
            fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        v.sort();
        v
    };
    let before = names();

    match open_project(&dirs, "p1") {
        Err(Error::NewerSchema { found: 99, supported }) => assert_eq!(supported, SCHEMA_VERSION),
        other => panic!("expected NewerSchema, got {other:?}"),
    }
    // No `.corrupt-*`, no `.session`, the .bak untouched and not loaded.
    assert_eq!(names(), before);
    assert_eq!(before, ["project.json", "project.json.bak"]);
    assert_eq!(fs::read_to_string(&path).unwrap(), future);

    // Same in .tmp position (crash between the renames of a newer app's save).
    fs::rename(&path, dir.join("project.json.tmp")).unwrap();
    assert!(matches!(open_project(&dirs, "p1"), Err(Error::NewerSchema { found: 99, .. })));
    assert_eq!(names(), ["project.json.bak", "project.json.tmp"]);
    fs::rename(dir.join("project.json.tmp"), &path).unwrap();

    // The Projects screen does not show the older backup as if it were current.
    let summaries = list_summaries(&dirs).unwrap();
    assert_eq!(summaries.len(), 1);
    assert!(summaries[0].damaged, "{:?}", summaries[0]);
    assert_eq!(names(), before);
}

#[test]
fn hidden_layers_draw_nowhere_and_locked_layers_draw_as_usual() {
    let (_, project) = fixture("hidden");
    let hidden: Vec<&str> = project.layers.iter().filter(|l| l.hidden).map(|l| l.id.as_str()).collect();
    assert_eq!(hidden, ["hidden-magenta", "hidden-caption"]);
    assert!(hidden.iter().all(|id| crosses_a_seam(&project, id)), "hidden layers must sit over a seam");
    assert!(project.layers.iter().any(|l| l.locked && !l.hidden && crosses_a_seam(&project, &l.id)));

    let mut without_hidden = project.clone();
    without_hidden.layers.retain(|l| !l.hidden);
    let got = renders(&project);
    assert!(got == renders(&without_hidden), "a hidden layer changed the render");

    // Negative controls: shown, the hidden layers would change it; locked is drawn.
    let mut shown = project.clone();
    shown.layers.iter_mut().for_each(|l| l.hidden = false);
    assert!(got != renders(&shown), "unhiding changed nothing: the fixture does not test hiding");
    let mut without_locked = project.clone();
    without_locked.layers.retain(|l| !l.locked);
    assert!(got != renders(&without_locked), "the locked layer is not drawn");
}

/// `<dir>/<assetId>.png`, decoded once, resized down to the requested size
/// (never up). Kept in step with the copies in `tests/seam.rs` and
/// `examples/render_fixture.rs`.
struct DirImages {
    dir: PathBuf,
    decoded: Mutex<HashMap<AssetId, Arc<image::RgbaImage>>>,
}

impl DirImages {
    fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into(), decoded: Mutex::new(HashMap::new()) }
    }
}

impl ImageProvider for DirImages {
    fn image_for(&self, asset: &AssetId, min_width: u32, min_height: u32) -> Result<Arc<image::RgbaImage>> {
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
