//! Projects screen backend (Phase 1 Slice A, lane L1): summaries read from
//! the project folders, rename, duplicate, thumbnails, and the export
//! report's quality facts.
#![cfg(feature = "engine")]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use carousel_core::export::{JPEG_QUALITY, export_slides};
use carousel_core::model::{
    Aspect, AssetId, BlendMode, CropRect, Layer, LayerKind, Project, Rgba8, ShapeKind, Transform,
};
use carousel_core::platform::{AppDirs, ImageProvider};
use carousel_core::store::{
    MAX_NAME_CHARS, delete_project, duplicate_project, list_summaries, open_project, parse_project,
    read_summary, rename_project, save_project,
};
use carousel_core::text::FontSet;
use carousel_core::thumbs::{
    PROJECT_THUMB_WIDTH, project_thumbnail, remove_project_thumbnails, sweep_orphan_thumbnails,
};
use carousel_core::{Error, Result};

fn app_dirs(root: &Path) -> AppDirs {
    AppDirs { data: root.join("data"), cache: root.join("cache") }
}

/// Every test project is drawn from shapes only, so no asset is ever asked for.
struct NoImages;
impl ImageProvider for NoImages {
    fn image_for(&self, asset: &AssetId, _: u32, _: u32) -> Result<Arc<image::RgbaImage>> {
        Err(Error::MissingAsset(asset.0.clone()))
    }
}

fn transform(cx: f64, cy: f64, width: f64, height: f64) -> Transform {
    Transform { cx, cy, width, height, rotation_deg: 0.0, flip_x: false, flip_y: false }
}

fn shape(id: &str, t: Transform, fill: Rgba8) -> Layer {
    Layer {
        id: id.into(),
        kind: LayerKind::Shape { shape: ShapeKind::Rect, fill },
        transform: t,
        opacity: 1.0,
        blend: BlendMode::Normal,
        mask: None,
        locked: false,
        hidden: false,
        frame: None,
    }
}

fn project(id: &str, name: &str, aspect: Aspect, slides: u32) -> Project {
    let mut p = Project::new(id, aspect, slides);
    p.name = name.into();
    p.background = Rgba8 { r: 200, g: 0, b: 0, a: 255 };
    p.layers.push(shape("s1", transform(1080.0, 300.0, 400.0, 200.0), Rgba8 { r: 0, g: 0, b: 255, a: 255 }));
    p.layers.push(Layer {
        id: "img".into(),
        // Off every slide (y far below), so it is never rendered.
        kind: LayerKind::Image {
            asset: AssetId("ab".repeat(32)),
            src_width: 10,
            src_height: 10,
            crop: CropRect::FULL,
            adjust: None,
        },
        transform: transform(500.0, 90_000.0, 10.0, 10.0),
        opacity: 1.0,
        blend: BlendMode::Normal,
        mask: None,
        locked: false,
        hidden: false,
        frame: None,
    });
    p
}

fn dir_of(dirs: &AppDirs, id: &str) -> PathBuf {
    dirs.projects().join(id)
}

/// Every file under `dir`, with its mtime, sorted: what a read-only call must not change.
fn snapshot(dir: &Path) -> Vec<(String, SystemTime)> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        if path.is_dir() {
            for (name, t) in snapshot(&path) {
                out.push((format!("{}/{name}", entry.file_name().to_string_lossy()), t));
            }
        } else {
            out.push((entry.file_name().into_string().unwrap(), entry.metadata().unwrap().modified().unwrap()));
        }
    }
    out.sort();
    out
}

fn set_mtime(path: &Path, t: SystemTime) {
    fs::File::options().write(true).open(path).unwrap().set_modified(t).unwrap();
}

fn ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).unwrap().as_millis() as u64
}

fn thumbs_in(dirs: &AppDirs) -> Vec<String> {
    let mut v: Vec<String> = match fs::read_dir(dirs.project_thumbs()) {
        Ok(e) => e.map(|e| e.unwrap().file_name().into_string().unwrap()).collect(),
        Err(_) => Vec::new(),
    };
    v.sort();
    v
}

#[test]
fn summaries_are_newest_first_with_the_project_facts() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    assert!(list_summaries(&dirs).unwrap().is_empty(), "no projects dir yet");

    let base = SystemTime::now() - Duration::from_secs(3600);
    let specs = [("b", Aspect::Square, 2), ("c", Aspect::Portrait3x4, 5), ("a", Aspect::Portrait4x5, 20)];
    for (i, (id, aspect, slides)) in specs.iter().enumerate() {
        save_project(&dirs, &project(id, &format!("name {id}"), *aspect, *slides)).unwrap();
        set_mtime(&dir_of(&dirs, id).join("project.json"), base + Duration::from_secs(60 * i as u64));
    }
    fs::create_dir_all(dirs.projects().join("empty-dir")).unwrap();

    let list = list_summaries(&dirs).unwrap();
    let ids: Vec<&str> = list.iter().map(|s| s.id.as_str()).collect();
    assert_eq!(ids, ["a", "c", "b"], "empty-dir is not a project");
    let c = &list[1];
    assert_eq!((c.name.as_str(), c.aspect, c.slide_count, c.layer_count), ("name c", Aspect::Portrait3x4, 5, 2));
    assert_eq!(c.modified_ms, ms(base + Duration::from_secs(60)));
    assert!(!c.unclean_shutdown && !c.damaged);
    assert_eq!(read_summary(&dirs, "c").unwrap(), *c);
    assert!(read_summary(&dirs, "empty-dir").is_err());
    assert!(read_summary(&dirs, "nope").is_err());

    // A save moves a project to the top.
    save_project(&dirs, &project("b", "name b", Aspect::Square, 2)).unwrap();
    assert_eq!(list_summaries(&dirs).unwrap()[0].id, "b");

    // camelCase for the TypeScript side.
    let json = serde_json::to_value(c).unwrap();
    let mut keys: Vec<&str> = json.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        ["aspect", "damaged", "id", "layerCount", "modifiedMs", "name", "slideCount", "uncleanShutdown"]
    );
    assert_eq!(json["aspect"], "portrait3x4");
}

#[test]
fn damaged_and_unclean_are_flagged_and_listing_writes_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());

    // Both files broken: listed as damaged.
    save_project(&dirs, &project("broken", "Broken one", Aspect::Square, 2)).unwrap();
    save_project(&dirs, &project("broken", "Broken one", Aspect::Square, 2)).unwrap();
    let dir = dir_of(&dirs, "broken");
    fs::write(dir.join("project.json"), "{").unwrap();
    let bak = fs::read_to_string(dir.join("project.json.bak")).unwrap();
    // Still JSON but schema-invalid: the name is recovered best effort.
    fs::write(dir.join("project.json.bak"), bak.replace("\"slideCount\": 2", "\"slideCount\": 99")).unwrap();

    // Opened, never closed.
    save_project(&dirs, &project("unclean", "Was open", Aspect::Portrait4x5, 3)).unwrap();
    open_project(&dirs, "unclean").unwrap();

    // Crash between the renames of the first save: only a .tmp.
    save_project(&dirs, &project("crashed", "From tmp", Aspect::Portrait4x5, 3)).unwrap();
    let crashed = dir_of(&dirs, "crashed");
    fs::rename(crashed.join("project.json"), crashed.join("project.json.tmp")).unwrap();

    // project.json broken, .bak fine: not damaged, the .bak is read.
    save_project(&dirs, &project("recoverable", "Old name", Aspect::Portrait4x5, 3)).unwrap();
    save_project(&dirs, &project("recoverable", "New name", Aspect::Portrait4x5, 3)).unwrap();
    fs::write(dir_of(&dirs, "recoverable").join("project.json"), "not json").unwrap();

    let before = snapshot(&dirs.data);
    let list = list_summaries(&dirs).unwrap();
    for id in ["broken", "unclean", "crashed", "recoverable"] {
        read_summary(&dirs, id).unwrap();
    }
    assert_eq!(snapshot(&dirs.data), before, "listing created, renamed or touched a file");
    assert!(!dir.join(".session").exists() && !crashed.join(".session").exists());

    let get = |id: &str| list.iter().find(|s| s.id == id).unwrap_or_else(|| panic!("{id} not listed"));
    let broken = get("broken");
    assert!(broken.damaged && !broken.unclean_shutdown);
    assert_eq!((broken.name.as_str(), broken.aspect, broken.slide_count), ("Broken one", Aspect::Square, 99));
    let unclean = get("unclean");
    assert!(unclean.unclean_shutdown && !unclean.damaged);
    let from_tmp = get("crashed");
    assert!(!from_tmp.damaged);
    assert_eq!(from_tmp.name, "From tmp");
    let recoverable = get("recoverable");
    assert!(!recoverable.damaged);
    assert_eq!(recoverable.name, "Old name");

    // Nothing parseable and not even JSON: defaults.
    fs::write(dir.join("project.json.bak"), "").unwrap();
    let broken = read_summary(&dirs, "broken").unwrap();
    assert!(broken.damaged);
    assert_eq!((broken.name.as_str(), broken.slide_count, broken.layer_count), ("Untitled", 0, 0));
}

#[test]
fn rename_is_atomic_and_checks_the_name() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let p = project("p1", "First", Aspect::Portrait3x4, 4);
    save_project(&dirs, &p).unwrap();
    let dir = dir_of(&dirs, "p1");

    let summary = rename_project(&dirs, "p1", "  Summer trip \u{1F334}  ").unwrap();
    assert_eq!(summary.name, "Summer trip \u{1F334}", "trimmed");
    assert_eq!(summary.layer_count, 2);
    let cur = parse_project(&fs::read_to_string(dir.join("project.json")).unwrap()).unwrap();
    let bak = parse_project(&fs::read_to_string(dir.join("project.json.bak")).unwrap()).unwrap();
    assert_eq!(cur.name, "Summer trip \u{1F334}");
    assert_eq!(cur.layers, p.layers, "only the name changes");
    assert_eq!(bak.name, "First", "the previous file is the backup, as for any save");
    assert!(!dir.join("project.json.tmp").exists());

    // Exactly the limit, counted in characters, not bytes.
    let longest = "\u{00E9}".repeat(MAX_NAME_CHARS);
    assert_eq!(rename_project(&dirs, "p1", &longest).unwrap().name, longest);

    let before = snapshot(&dir);
    for bad in ["", "   ", &"x".repeat(MAX_NAME_CHARS + 1), "line\nbreak", "tab\there", "nul\0"] {
        assert!(
            matches!(rename_project(&dirs, "p1", bad), Err(Error::InvalidProject(_))),
            "{bad:?} should be refused"
        );
    }
    assert!(rename_project(&dirs, "missing", "x").is_err());
    assert!(rename_project(&dirs, "..", "x").is_err());
    assert_eq!(snapshot(&dir), before, "a refused rename writes nothing");

    // project.json broken: refused, so the good .bak is not overwritten.
    fs::write(dir.join("project.json"), "{").unwrap();
    let before = snapshot(&dir);
    assert!(rename_project(&dirs, "p1", "Other").is_err());
    assert_eq!(snapshot(&dir), before);
}

#[test]
fn duplicate_gets_a_new_id_and_identical_layers() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let p = project("orig", "Trip", Aspect::Portrait3x4, 6);
    save_project(&dirs, &p).unwrap();
    open_project(&dirs, "orig").unwrap(); // its .session must not be copied

    let summary = duplicate_project(&dirs, "orig", "dup").unwrap();
    assert_eq!(summary.id, "dup");
    assert_eq!(summary.name, "Trip copy");
    assert!(!summary.unclean_shutdown && !summary.damaged);
    let opened = open_project(&dirs, "dup").unwrap();
    assert_eq!(opened.recovery, None);
    let copy = opened.project;
    assert_eq!(copy.id, "dup");
    assert_eq!((copy.aspect, copy.slide_count, copy.background), (p.aspect, p.slide_count, p.background));
    assert_eq!(copy.layers, p.layers);
    assert_eq!(list_summaries(&dirs).unwrap()[0].id, "dup", "newest first");

    // Never over an existing project; never from a missing one.
    assert!(duplicate_project(&dirs, "orig", "dup").is_err());
    assert!(duplicate_project(&dirs, "missing", "dup2").is_err());
    assert!(duplicate_project(&dirs, "orig", "../x").is_err());

    // A long name keeps " copy" and fits the limit.
    rename_project(&dirs, "orig", &"n".repeat(MAX_NAME_CHARS)).unwrap();
    let long = duplicate_project(&dirs, "orig", "dup2").unwrap();
    assert_eq!(long.name.chars().count(), MAX_NAME_CHARS);
    assert!(long.name.ends_with("n copy"), "{}", long.name);
}

#[test]
fn thumbnail_is_cached_by_modified_time_and_cleaned_up() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let fonts = FontSet::bundled();
    let base = SystemTime::now() - Duration::from_secs(3600);
    save_project(&dirs, &project("tall", "Tall", Aspect::Portrait3x4, 3)).unwrap();
    set_mtime(&dir_of(&dirs, "tall").join("project.json"), base);
    save_project(&dirs, &project("sq", "Square", Aspect::Square, 2)).unwrap();

    let path = project_thumbnail(&dirs, "tall", &NoImages, &fonts).unwrap();
    assert_eq!(path, dirs.project_thumbs().join(format!("tall_{}.jpg", ms(base))));
    let img = image::open(&path).unwrap().to_rgb8();
    assert_eq!(img.dimensions(), (PROJECT_THUMB_WIDTH, 480), "3:4 at 360 wide");
    // Slide 0 really was drawn: background red, the blue shape near the right edge.
    let red = img.get_pixel(20, 300).0;
    assert!(red[0] > 180 && red[1] < 30 && red[2] < 30, "{red:?}");
    let blue = img.get_pixel(340, 100).0;
    assert!(blue[2] > 200 && blue[0] < 40, "{blue:?}");
    let sq = project_thumbnail(&dirs, "sq", &NoImages, &fonts).unwrap();
    assert_eq!(image::image_dimensions(&sq).unwrap(), (PROJECT_THUMB_WIDTH, PROJECT_THUMB_WIDTH));

    // Second call is a cache hit: the file is not rewritten.
    fs::write(&path, b"cached").unwrap();
    assert_eq!(project_thumbnail(&dirs, "tall", &NoImages, &fonts).unwrap(), path);
    assert_eq!(fs::read(&path).unwrap(), b"cached");

    // A save changes the key: a new thumbnail, and the old one is removed.
    save_project(&dirs, &project("tall", "Tall 2", Aspect::Portrait3x4, 3)).unwrap();
    let later = base + Duration::from_secs(60);
    set_mtime(&dir_of(&dirs, "tall").join("project.json"), later);
    let fresh = project_thumbnail(&dirs, "tall", &NoImages, &fonts).unwrap();
    assert_eq!(fresh, dirs.project_thumbs().join(format!("tall_{}.jpg", ms(later))));
    assert!(!path.exists(), "stale thumbnail removed");
    assert_eq!(image::image_dimensions(&fresh).unwrap(), (PROJECT_THUMB_WIDTH, 480));
    assert!(sq.exists(), "other projects' thumbnails untouched");

    // Ids that share a prefix are told apart.
    fs::write(dirs.project_thumbs().join("tall_x_5.jpg"), b"other id").unwrap();
    assert!(remove_project_thumbnails(&dirs, "tall").unwrap() > 0);
    let sq_name = sq.file_name().unwrap().to_str().unwrap().to_owned();
    assert_eq!(thumbs_in(&dirs), [sq_name, "tall_x_5.jpg".into()]);
    assert!(remove_project_thumbnails(&dirs, "..").is_err());

    // Orphans: thumbnails whose project directory is gone.
    fs::write(dirs.project_thumbs().join("sq_1.jpg.tmp"), b"mid-write").unwrap();
    let freed = sweep_orphan_thumbnails(&dirs).unwrap();
    assert_eq!(freed, "other id".len() as u64, "only tall_x has no project");
    assert!(sq.exists());
    delete_project(&dirs, "sq").unwrap();
    assert!(sweep_orphan_thumbnails(&dirs).unwrap() > 0);
    assert_eq!(thumbs_in(&dirs), ["sq_1.jpg.tmp"], "files that are not thumbnails are left alone");

    // A damaged project has no thumbnail, and says why.
    save_project(&dirs, &project("bad", "Bad", Aspect::Square, 2)).unwrap();
    fs::write(dir_of(&dirs, "bad").join("project.json"), "{").unwrap();
    assert!(matches!(project_thumbnail(&dirs, "bad", &NoImages, &fonts), Err(Error::InvalidProject(_))));
    assert!(project_thumbnail(&dirs, "missing", &NoImages, &fonts).is_err());
}

#[test]
fn export_report_has_size_file_bytes_and_quality() {
    let tmp = tempfile::tempdir().unwrap();
    let fonts = FontSet::bundled();
    for (aspect, w, h) in [(Aspect::Portrait3x4, 1080, 1440), (Aspect::Square, 1080, 1080)] {
        let p = project("exp", "Export", aspect, 2);
        let out = tmp.path().join(format!("{aspect:?}"));
        let report = export_slides(&p, &NoImages, &fonts, &out, "carousel").unwrap();
        assert_eq!((report.width, report.height), (w, h));
        assert_eq!(report.jpeg_quality, JPEG_QUALITY);
        assert_eq!(report.file_bytes.len(), report.files.len());
        for (file, bytes) in report.files.iter().zip(&report.file_bytes) {
            assert_eq!(fs::metadata(file).unwrap().len(), *bytes);
            assert_eq!(image::image_dimensions(file).unwrap(), (w, h));
        }
        let json = serde_json::to_value(&report).unwrap();
        for key in ["files", "perSlideMs", "totalMs", "width", "height", "fileBytes", "jpegQuality"] {
            assert!(json.get(key).is_some(), "missing {key} in {json}");
        }
    }
}
