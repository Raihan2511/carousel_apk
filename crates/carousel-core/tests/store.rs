//! Project storage (lane A2): atomic autosave, .bak fallback, crash
//! detection, migration, listing and deletion.
#![cfg(feature = "engine")]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use carousel_core::Error;
use carousel_core::model::{
    Aspect, AssetId, BlendMode, CropRect, Fill, FilterId, Frame, FrameStyle, ImageAdjust, Layer, LayerKind, Mask,
    Project, Rgba8, SCHEMA_VERSION, TextAlign, TextOutline, TextShadow, Transform,
};
use carousel_core::platform::AppDirs;
use carousel_core::store::{
    Recovery, close_project, delete_project, list_projects, open_project, parse_project, save_project,
};

fn app_dirs(root: &Path) -> AppDirs {
    AppDirs { data: root.join("data"), cache: root.join("cache") }
}

fn project(id: &str, name: &str) -> Project {
    let mut p = Project::new(id, Aspect::Portrait4x5, 3);
    p.name = name.into();
    p.layers.push(Layer {
        id: "l1".into(),
        kind: LayerKind::Image {
            asset: AssetId("ab".repeat(32)),
            src_width: 4000,
            src_height: 3000,
            crop: CropRect::FULL,
            adjust: None,
        },
        transform: Transform {
            cx: 1080.0,
            cy: 675.0,
            width: 1600.0,
            height: 1200.0,
            rotation_deg: 12.5,
            flip_x: true,
            flip_y: false,
        },
        opacity: 0.8,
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

fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> =
        fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    v.sort();
    v
}

#[test]
fn save_open_close_round_trip() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let p = project("p1", "Trip");
    save_project(&dirs, &p).unwrap();
    let opened = open_project(&dirs, "p1").unwrap();
    assert_eq!(opened.project, p);
    assert_eq!(opened.recovery, None);
    assert!(dir_of(&dirs, "p1").join(".session").is_file());
    close_project(&dirs, "p1").unwrap();
    assert!(!dir_of(&dirs, "p1").join(".session").exists());
    close_project(&dirs, "p1").unwrap(); // idempotent
    // JSON is camelCase for the TypeScript side.
    let json = fs::read_to_string(dir_of(&dirs, "p1").join("project.json")).unwrap();
    let version = format!("\"schemaVersion\": {SCHEMA_VERSION}");
    assert!(json.contains(&version) && json.contains("\"slideCount\": 3"), "{json}");
}

#[test]
fn atomic_save_keeps_previous_as_bak_and_leaves_no_tmp() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    save_project(&dirs, &project("p1", "first")).unwrap();
    assert_eq!(names(&dir_of(&dirs, "p1")), ["project.json"]);
    save_project(&dirs, &project("p1", "second")).unwrap();
    save_project(&dirs, &project("p1", "third")).unwrap();
    let dir = dir_of(&dirs, "p1");
    assert_eq!(names(&dir), ["project.json", "project.json.bak"]);
    let cur = parse_project(&fs::read_to_string(dir.join("project.json")).unwrap()).unwrap();
    let bak = parse_project(&fs::read_to_string(dir.join("project.json.bak")).unwrap()).unwrap();
    assert_eq!(cur.name, "third");
    assert_eq!(bak.name, "second");
}

#[test]
fn invalid_project_is_never_written() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let mut p = project("p1", "x");
    p.slide_count = 21;
    assert!(matches!(save_project(&dirs, &p), Err(Error::InvalidProject(_))));
    let mut p = project("p1", "x");
    p.layers[0].opacity = 1.5;
    assert!(save_project(&dirs, &p).is_err());
    let mut p = project("p1", "x");
    p.layers[0].transform.cx = f64::NAN;
    assert!(save_project(&dirs, &p).is_err());
    let mut p = project("../escape", "x");
    p.id = "../escape".into();
    assert!(save_project(&dirs, &p).is_err());
    assert!(!dirs.projects().exists() || names(&dirs.projects()).is_empty());
}

#[test]
fn text_style_fields_are_validated() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let text = |weight: u16, outline: Option<TextOutline>, shadow: Option<TextShadow>| {
        let mut p = project("p1", "x");
        p.layers[0].kind = LayerKind::Text {
            text: "Hi".into(),
            font: "Inter".into(),
            font_size: 96.0,
            line_height: 1.2,
            color: Rgba8::BLACK,
            align: TextAlign::Left,
            weight,
            outline,
            shadow,
        };
        p
    };
    let outline = |width: f32| Some(TextOutline { width, color: Rgba8::WHITE });
    let shadow = |dx: f32, dy: f32| Some(TextShadow { dx, dy, color: Rgba8::BLACK });
    for ok in [text(1, None, None), text(1000, outline(0.0), shadow(-8.0, 8.0)), text(700, outline(500.0), None)] {
        save_project(&dirs, &ok).unwrap();
    }
    for bad in [
        text(0, None, None),
        text(1001, None, None),
        text(400, outline(-1.0), None),
        text(400, outline(f32::NAN), None),
        text(400, None, shadow(f32::INFINITY, 0.0)),
        text(400, None, shadow(0.0, f32::NAN)),
    ] {
        assert!(matches!(save_project(&dirs, &bad), Err(Error::InvalidProject(_))), "{:?}", bad.layers[0].kind);
    }
}

#[test]
fn phase2_fields_are_validated() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let with = |edit: &dyn Fn(&mut Layer)| {
        let mut p = project("p1", "x");
        edit(&mut p.layers[0]);
        p
    };
    let frame = |size: f32| {
        move |l: &mut Layer| l.frame = Some(Frame { style: FrameStyle::Polaroid, color: Rgba8::WHITE, size })
    };
    let adjust = |amount: f32, blur: f32| {
        move |l: &mut Layer| {
            if let LayerKind::Image { adjust, .. } = &mut l.kind {
                *adjust = Some(ImageAdjust { filter: Some(FilterId::Mono), amount, blur });
            }
        }
    };
    let sticker = |id: &str| {
        let id = id.to_owned();
        move |l: &mut Layer| l.kind = LayerKind::Sticker { sticker: id.clone(), tint: None }
    };
    let fill = |fill: Fill| move |l: &mut Layer| l.kind = LayerKind::Fill { fill };
    let linear = |angle_deg: f32| Fill::Linear { from: Rgba8::BLACK, to: Rgba8::WHITE, angle_deg };
    let grain = |amount: f32| Fill::Grain { base: Rgba8::WHITE, amount, seed: 7 };

    for ok in [
        with(&frame(0.0)),
        with(&frame(0.25)),
        with(&adjust(0.0, 0.0)),
        with(&adjust(1.0, 0.1)),
        // Well formed but not in the catalogue: renders nothing, still opens.
        with(&sticker("not-in-the-catalogue-9")),
        with(&sticker(&"a".repeat(64))),
        with(&fill(linear(-720.0))),
        with(&fill(grain(1.0))),
        with(&fill(Fill::Radial { inner: Rgba8::WHITE, outer: Rgba8::BLACK })),
        with(&fill(Fill::Paper { base: Rgba8::WHITE, seed: u32::MAX })),
        // Any variant: it is taken mod BLOB_VARIANTS when drawn.
        with(&|l: &mut Layer| l.mask = Some(Mask::Blob { variant: 200 })),
        with(&|l: &mut Layer| l.mask = Some(Mask::Arch)),
    ] {
        save_project(&dirs, &ok).unwrap();
        let back = parse_project(&fs::read_to_string(dir_of(&dirs, "p1").join("project.json")).unwrap()).unwrap();
        assert_eq!(back, ok);
    }
    for bad in [
        with(&frame(-0.01)),
        with(&frame(0.26)),
        with(&frame(f32::NAN)),
        with(&adjust(1.01, 0.0)),
        with(&adjust(f32::NAN, 0.0)),
        with(&adjust(0.5, 0.11)),
        with(&adjust(0.5, -0.01)),
        with(&sticker("")),
        with(&sticker(&"a".repeat(65))),
        with(&sticker("Heart")),
        with(&sticker("../heart")),
        with(&sticker("heart_1")),
        with(&fill(linear(f32::INFINITY))),
        with(&fill(grain(1.5))),
        with(&fill(grain(f32::NAN))),
    ] {
        assert!(
            matches!(save_project(&dirs, &bad), Err(Error::InvalidProject(_))),
            "{:?} {:?}",
            bad.layers[0].kind,
            bad.layers[0].frame
        );
    }
}

#[test]
fn truncated_project_falls_back_to_bak_and_keeps_corrupt_copy() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    save_project(&dirs, &project("p1", "good")).unwrap();
    save_project(&dirs, &project("p1", "newer")).unwrap();
    let dir = dir_of(&dirs, "p1");
    let full = fs::read(dir.join("project.json")).unwrap();
    let truncated = &full[..full.len() / 2];
    fs::write(dir.join("project.json"), truncated).unwrap();

    let opened = open_project(&dirs, "p1").unwrap();
    assert_eq!(opened.project.name, "good");
    let Some(Recovery::FromBackup { kept_as }) = opened.recovery else { panic!("{:?}", opened.recovery) };
    assert!(kept_as.starts_with("project.json.corrupt-"), "{kept_as}");
    assert_eq!(fs::read(dir.join(&kept_as)).unwrap(), truncated, "broken file kept byte for byte");
    assert!(!dir.join("project.json").exists());

    // The next autosave must not overwrite the good backup with the broken file.
    save_project(&dirs, &opened.project).unwrap();
    let bak = parse_project(&fs::read_to_string(dir.join("project.json.bak")).unwrap()).unwrap();
    assert_eq!(bak.name, "good");
}

#[test]
fn schema_invalid_project_also_falls_back() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    save_project(&dirs, &project("p1", "good")).unwrap();
    save_project(&dirs, &project("p1", "newer")).unwrap();
    let path = dir_of(&dirs, "p1").join("project.json");
    let json = fs::read_to_string(&path).unwrap().replace("\"slideCount\": 3", "\"slideCount\": 99");
    fs::write(&path, json).unwrap();
    let opened = open_project(&dirs, "p1").unwrap();
    assert_eq!(opened.project.name, "good");
    assert!(matches!(opened.recovery, Some(Recovery::FromBackup { .. })));
}

#[test]
fn both_files_broken_is_an_error() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    save_project(&dirs, &project("p1", "a")).unwrap();
    save_project(&dirs, &project("p1", "b")).unwrap();
    let dir = dir_of(&dirs, "p1");
    fs::write(dir.join("project.json"), "{").unwrap();
    fs::write(dir.join("project.json.bak"), "").unwrap();
    assert!(matches!(open_project(&dirs, "p1"), Err(Error::InvalidProject(_))));
}

#[test]
fn leftover_session_reports_unclean_shutdown() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    save_project(&dirs, &project("p1", "a")).unwrap();
    assert_eq!(open_project(&dirs, "p1").unwrap().recovery, None);
    // App killed: no close_project.
    let reopened = open_project(&dirs, "p1").unwrap();
    assert_eq!(reopened.recovery, Some(Recovery::UncleanShutdown));
    close_project(&dirs, "p1").unwrap();
    assert_eq!(open_project(&dirs, "p1").unwrap().recovery, None);
}

#[test]
fn crash_between_renames_recovers_the_newest_save() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    save_project(&dirs, &project("p1", "old")).unwrap();
    save_project(&dirs, &project("p1", "new")).unwrap();
    let dir = dir_of(&dirs, "p1");
    // State after "current → .bak" but before ".tmp → project.json".
    fs::rename(dir.join("project.json"), dir.join("project.json.tmp")).unwrap();
    let opened = open_project(&dirs, "p1").unwrap();
    assert_eq!(opened.project.name, "new");
    assert_eq!(opened.recovery, None);
    assert!(dir.join("project.json").is_file() && !dir.join("project.json.tmp").exists());
}

#[test]
fn v0_project_is_migrated() {
    // v0: no schemaVersion, no name.
    let v0 = r#"{
        "id": "old",
        "aspect": "square",
        "slideCount": 2,
        "background": { "r": 0, "g": 0, "b": 0, "a": 255 },
        "layers": []
    }"#;
    let p = parse_project(v0).unwrap();
    assert_eq!(p.schema_version, SCHEMA_VERSION);
    assert_eq!(p.name, "Untitled");
    assert_eq!(p.aspect, Aspect::Square);

    // Current files parse unchanged; files from a newer app are refused.
    let current = serde_json::to_string(&project("p", "kept")).unwrap();
    assert_eq!(parse_project(&current).unwrap().name, "kept");
    let newer = SCHEMA_VERSION + 1;
    let future =
        current.replace(&format!("\"schemaVersion\":{SCHEMA_VERSION}"), &format!("\"schemaVersion\":{newer}"));
    assert_ne!(future, current);
    assert!(
        matches!(parse_project(&future), Err(Error::NewerSchema { found, supported: SCHEMA_VERSION }) if found == newer)
    );
    assert!(parse_project("[]").is_err());
    assert!(parse_project("").is_err());
}

fn set_mtime(path: &Path, t: SystemTime) {
    fs::File::options().write(true).open(path).unwrap().set_modified(t).unwrap();
}

#[test]
fn list_is_newest_first_and_delete_removes_the_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    assert!(list_projects(&dirs).unwrap().is_empty(), "no projects dir yet");
    let base = SystemTime::now() - Duration::from_secs(3600);
    for (i, id) in ["b", "c", "a"].iter().enumerate() {
        save_project(&dirs, &project(id, id)).unwrap();
        set_mtime(&dir_of(&dirs, id).join("project.json"), base + Duration::from_secs(60 * i as u64));
    }
    fs::create_dir_all(dirs.projects().join("empty-dir")).unwrap();
    assert_eq!(list_projects(&dirs).unwrap(), ["a", "c", "b"]);

    set_mtime(&dir_of(&dirs, "b").join("project.json"), base + Duration::from_secs(600));
    assert_eq!(list_projects(&dirs).unwrap(), ["b", "a", "c"]);

    delete_project(&dirs, "a").unwrap();
    assert!(!dir_of(&dirs, "a").exists());
    assert_eq!(list_projects(&dirs).unwrap(), ["b", "c"]);
    delete_project(&dirs, "a").unwrap(); // idempotent
    assert!(delete_project(&dirs, "..").is_err());
    assert!(open_project(&dirs, "a").is_err());
}

#[test]
fn background_must_be_opaque_and_old_files_are_repaired() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let mut p = project("p1", "opaque");
    p.background = Rgba8 { r: 10, g: 20, b: 30, a: 255 };
    save_project(&dirs, &p).unwrap();

    // JPEG has no alpha: a translucent background is never written.
    for a in [0, 128, 254] {
        let mut bad = project("p1", "translucent");
        bad.background = Rgba8 { r: 10, g: 20, b: 30, a };
        assert!(
            matches!(save_project(&dirs, &bad), Err(Error::InvalidProject(m)) if m.contains("background")),
            "a = {a}"
        );
    }
    assert_eq!(names(&dir_of(&dirs, "p1")), ["project.json"], "nothing written");

    // An older file with a = 0 is repaired on read, not treated as corrupt:
    // open uses project.json itself, not the .bak.
    save_project(&dirs, &project("p1", "older")).unwrap();
    let path = dir_of(&dirs, "p1").join("project.json");
    let json = fs::read_to_string(&path).unwrap();
    let translucent = json.replace("\"a\": 255\n  }", "\"a\": 0\n  }");
    assert_ne!(translucent, json, "background alpha found in {json}");
    fs::write(&path, &translucent).unwrap();
    let repaired = parse_project(&translucent).unwrap();
    assert_eq!(repaired.background, Rgba8::WHITE);
    let opened = open_project(&dirs, "p1").unwrap();
    assert_eq!(opened.recovery, None);
    assert_eq!(opened.project.name, "older");
    assert_eq!(opened.project.background.a, 255);
}
