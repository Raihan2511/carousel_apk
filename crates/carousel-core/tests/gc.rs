//! Asset mark-and-sweep, proxy trimming, export and preview cleanup (lanes A2, C3).
//! Ages are driven by a fake clock against real file mtimes.
#![cfg(feature = "engine")]

use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use carousel_core::gc::{ASSET_GRACE_MS, TEXT_PREVIEW_GRACE_MS, sweep, sweep_with_proxy_limit};
use carousel_core::model::{
    Aspect, AssetId, BlendMode, CropRect, Fill, FilterId, Frame, FrameStyle, ImageAdjust, Layer, LayerKind, Mask,
    Project, Rgba8, Transform,
};
use carousel_core::platform::{AppDirs, Clock};
use carousel_core::store::{delete_project, duplicate_project, save_project};

const HOUR: u64 = 60 * 60 * 1000;

struct FakeClock(u64);
impl Clock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.0
    }
}

fn app_dirs(root: &Path) -> AppDirs {
    AppDirs { data: root.join("data"), cache: root.join("cache") }
}

fn id(n: u32) -> AssetId {
    AssetId(format!("{n:064x}"))
}

fn at_ms(ms: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_millis(ms)
}

fn set_mtime(path: &Path, ms: u64) {
    // Directories can be opened read-only and still have their times set by the owner.
    let f = if path.is_dir() { fs::File::open(path) } else { fs::File::options().write(true).open(path) };
    f.unwrap().set_modified(at_ms(ms)).unwrap();
}

fn file(path: &Path, len: usize, mtime_ms: u64) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, vec![7u8; len]).unwrap();
    set_mtime(path, mtime_ms);
}

/// Original + proxy + thumb, all with `mtime_ms`.
fn asset(dirs: &AppDirs, n: u32, mtime_ms: u64) {
    file(&dirs.asset_original(&id(n)), 1000, mtime_ms);
    file(&dirs.asset_proxy(&id(n)), 100, mtime_ms);
    file(&dirs.asset_thumb(&id(n)), 10, mtime_ms);
}

fn project_using(pid: &str, assets: &[u32]) -> Project {
    let mut p = Project::new(pid, Aspect::Portrait4x5, 2);
    for &n in assets {
        p.layers.push(Layer {
            id: format!("l{n}"),
            kind: LayerKind::Image { asset: id(n), src_width: 10, src_height: 10, crop: CropRect::FULL, adjust: None },
            transform: Transform {
                cx: 5.0,
                cy: 5.0,
                width: 10.0,
                height: 10.0,
                rotation_deg: 0.0,
                flip_x: false,
                flip_y: false,
            },
            opacity: 1.0,
            blend: BlendMode::Normal,
            mask: None,
            locked: false,
            hidden: false,
            frame: None,
        });
    }
    p
}

fn exists(dirs: &AppDirs, n: u32) -> (bool, bool, bool) {
    (dirs.asset_original(&id(n)).exists(), dirs.asset_proxy(&id(n)).exists(), dirs.asset_thumb(&id(n)).exists())
}

#[test]
fn sweeps_only_old_unreferenced_assets() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    let old = now - ASSET_GRACE_MS - HOUR;
    let young = now - ASSET_GRACE_MS + HOUR;

    asset(&dirs, 1, old); // referenced by project.json
    asset(&dirs, 2, old); // referenced only by the .bak
    asset(&dirs, 3, old); // unreferenced and old: goes
    asset(&dirs, 4, young); // unreferenced but within grace: stays
    asset(&dirs, 5, old); // referenced by a project.json that is truncated
    file(&dirs.assets().join("stale.orig.tmp"), 50, old);

    save_project(&dirs, &project_using("p1", &[2])).unwrap();
    save_project(&dirs, &project_using("p1", &[1])).unwrap(); // .bak now holds asset 2
    save_project(&dirs, &project_using("p2", &[5])).unwrap();
    let p2 = dirs.projects().join("p2").join("project.json");
    let json = fs::read_to_string(&p2).unwrap();
    fs::write(&p2, &json[..json.find(&id(5).0).unwrap() + 64 + 2]).unwrap();
    assert!(serde_json::from_str::<serde_json::Value>(&fs::read_to_string(&p2).unwrap()).is_err());

    let report = sweep(&dirs, &FakeClock(now), 7 * 24 * HOUR).unwrap();
    assert_eq!(exists(&dirs, 1), (true, true, true));
    assert_eq!(exists(&dirs, 2), (true, true, true));
    assert_eq!(exists(&dirs, 3), (false, false, false));
    assert_eq!(exists(&dirs, 4), (true, true, true));
    assert_eq!(exists(&dirs, 5), (true, true, true), "unsure means keep");
    assert!(!dirs.assets().join("stale.orig.tmp").exists());
    assert_eq!(report.assets_deleted, 1);
    assert_eq!(report.proxies_deleted, 2, "its proxy and thumbnail");
    assert_eq!(report.exports_deleted, 0);
    assert_eq!(report.bytes_freed, 1000 + 100 + 10 + 50);

    // Later, once the young one ages out and p1 is gone, both go.
    fs::remove_dir_all(dirs.projects().join("p1")).unwrap();
    let report = sweep(&dirs, &FakeClock(now + 2 * HOUR), 7 * 24 * HOUR).unwrap();
    assert_eq!(report.assets_deleted, 3);
    assert_eq!(exists(&dirs, 4), (false, false, false));
    assert!(exists(&dirs, 5).0);
}

#[test]
fn no_projects_and_no_dirs_is_fine() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let report = sweep(&dirs, &FakeClock(10 * ASSET_GRACE_MS), 0).unwrap();
    assert_eq!((report.assets_deleted, report.proxies_deleted, report.exports_deleted), (0, 0, 0));
}

#[test]
fn proxies_are_trimmed_oldest_first_above_the_limit() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    for i in 0..5u32 {
        // Proxies whose originals are fresh: only the size limit applies.
        file(&dirs.asset_original(&id(i)), 10, now);
        file(&dirs.asset_proxy(&id(i)), 100, now - HOUR * u64::from(10 - i));
    }
    let report = sweep_with_proxy_limit(&dirs, &FakeClock(now), HOUR, 250).unwrap();
    assert_eq!(report.proxies_deleted, 3);
    assert_eq!(report.bytes_freed, 300);
    assert_eq!(report.assets_deleted, 0);
    let left: Vec<bool> = (0..5).map(|i| dirs.asset_proxy(&id(i)).exists()).collect();
    assert_eq!(left, [false, false, false, true, true]);

    // Under the limit nothing moves.
    let report = sweep_with_proxy_limit(&dirs, &FakeClock(now), HOUR, 250).unwrap();
    assert_eq!(report.proxies_deleted, 0);
}

#[test]
fn old_exports_are_deleted_new_ones_kept() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    let old = dirs.exports().join("export-old");
    let new = dirs.exports().join("export-new");
    file(&old.join("carousel_01.jpg"), 300, now);
    file(&old.join("carousel_02.jpg"), 200, now);
    file(&new.join("carousel_01.jpg"), 300, now);
    file(&dirs.exports().join("stray.jpg"), 40, now - 3 * HOUR);
    set_mtime(&old, now - 3 * HOUR);
    set_mtime(&new, now - HOUR / 2);

    let report = sweep(&dirs, &FakeClock(now), HOUR).unwrap();
    assert!(!old.exists());
    assert!(new.join("carousel_01.jpg").is_file());
    assert!(!dirs.exports().join("stray.jpg").exists());
    assert_eq!(report.exports_deleted, 2);
    assert_eq!(report.bytes_freed, 540);
}

#[test]
fn duplicate_shares_assets_that_outlive_the_original() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    let old = now - ASSET_GRACE_MS - HOUR;
    asset(&dirs, 1, old);
    asset(&dirs, 2, old);
    save_project(&dirs, &project_using("orig", &[1, 2])).unwrap();
    duplicate_project(&dirs, "orig", "copy").unwrap();

    delete_project(&dirs, "orig").unwrap();
    let report = sweep(&dirs, &FakeClock(now), 7 * 24 * HOUR).unwrap();
    assert_eq!(report.assets_deleted, 0);
    assert_eq!(exists(&dirs, 1), (true, true, true));
    assert_eq!(exists(&dirs, 2), (true, true, true));

    delete_project(&dirs, "copy").unwrap();
    let report = sweep(&dirs, &FakeClock(now), 7 * 24 * HOUR).unwrap();
    assert_eq!(report.assets_deleted, 2);
    assert_eq!(exists(&dirs, 1), (false, false, false));
}

#[test]
fn thumbnails_of_deleted_projects_are_swept() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    save_project(&dirs, &project_using("kept", &[])).unwrap();
    file(&dirs.project_thumbs().join("kept_5.jpg"), 30, now);
    file(&dirs.project_thumbs().join("gone_5.jpg"), 20, now);
    file(&dirs.project_thumbs().join("gone_6.jpg"), 10, now);

    let report = sweep(&dirs, &FakeClock(now), HOUR).unwrap();
    assert_eq!(report.thumbnails_deleted, 2);
    assert_eq!(report.bytes_freed, 30);
    assert!(dirs.project_thumbs().join("kept_5.jpg").is_file());
    assert!(!dirs.project_thumbs().join("gone_5.jpg").exists());
    let json = serde_json::to_value(&report).unwrap();
    assert_eq!(json["thumbnailsDeleted"], 2);
}

/// B10: typing writes one preview PNG per keystroke; gc (startup only)
/// empties `<cache>/text` of everything older than `TEXT_PREVIEW_GRACE_MS`.
#[test]
fn text_previews_are_swept() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    assert_eq!(dirs.text_previews(), dirs.cache.join("text"));
    file(&dirs.text_previews().join("00000000000000aa.png"), 70, now - TEXT_PREVIEW_GRACE_MS);
    file(&dirs.text_previews().join("00000000000000bb.png"), 20, now - 3 * HOUR);
    file(&dirs.text_previews().join("00000000000000bb.3.tmp.png"), 5, now - 2 * TEXT_PREVIEW_GRACE_MS);

    let report = sweep(&dirs, &FakeClock(now), HOUR).unwrap();
    assert_eq!(report.text_previews_deleted, 3);
    assert_eq!(report.bytes_freed, 95);
    assert!(dirs.text_previews().is_dir(), "the folder itself stays");
    assert_eq!(fs::read_dir(dirs.text_previews()).unwrap().count(), 0);
    let json = serde_json::to_value(&report).unwrap();
    assert_eq!(json["textPreviewsDeleted"], 3);

    // Nothing left, nothing counted.
    assert_eq!(sweep(&dirs, &FakeClock(now), HOUR).unwrap().text_previews_deleted, 0);
}

/// The startup sweep can race `render_text_preview`: a PNG the UI was just
/// handed (younger than the grace) must survive it, or the preview fails to load.
#[test]
fn text_previews_just_written_survive_the_sweep() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    let fresh = dirs.text_previews().join("00000000000000cc.png");
    let edge = dirs.text_previews().join("00000000000000dd.png");
    let old = dirs.text_previews().join("00000000000000ee.png");
    file(&fresh, 30, now);
    file(&edge, 10, now - TEXT_PREVIEW_GRACE_MS + 1);
    file(&old, 50, now - TEXT_PREVIEW_GRACE_MS - 1);

    let report = sweep(&dirs, &FakeClock(now), HOUR).unwrap();
    assert_eq!(report.text_previews_deleted, 1);
    assert_eq!(report.bytes_freed, 50);
    assert!(fresh.exists(), "a preview written just now is kept");
    assert!(edge.exists(), "a preview inside the grace is kept");
    assert!(!old.exists(), "a preview past the grace is swept");

    // A minute later it is fair game.
    let later = sweep(&dirs, &FakeClock(now + TEXT_PREVIEW_GRACE_MS), HOUR).unwrap();
    assert_eq!(later.text_previews_deleted, 2);
    assert_eq!(fs::read_dir(dirs.text_previews()).unwrap().count(), 0);
}

/// Slice C: sticker, fill and adjusted-photo previews live in `<cache>/previews`
/// and are swept by the same rule as text, counted on their own.
#[test]
fn previews_are_swept_like_text_previews() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    assert_eq!(dirs.previews(), dirs.cache.join("previews"));
    file(&dirs.previews().join("00000000000000aa.png"), 70, now - TEXT_PREVIEW_GRACE_MS);
    file(&dirs.previews().join("img_00000000000000bb.png"), 20, now - 3 * HOUR);
    file(&dirs.previews().join("00000000000000cc.3.tmp.png"), 5, now - 2 * TEXT_PREVIEW_GRACE_MS);
    file(&dirs.text_previews().join("00000000000000dd.png"), 300, now - HOUR);

    let report = sweep(&dirs, &FakeClock(now), HOUR).unwrap();
    assert_eq!(report.previews_deleted, 3);
    assert_eq!(report.text_previews_deleted, 1, "text keeps its own count");
    assert_eq!(report.bytes_freed, 95 + 300);
    assert!(dirs.previews().is_dir(), "the folder itself stays");
    assert_eq!(fs::read_dir(dirs.previews()).unwrap().count(), 0);
    assert_eq!(fs::read_dir(dirs.text_previews()).unwrap().count(), 0);
    let json = serde_json::to_value(&report).unwrap();
    assert_eq!(json["previewsDeleted"], 3);
    assert_eq!(json["textPreviewsDeleted"], 1);

    // Nothing left, nothing counted.
    assert_eq!(sweep(&dirs, &FakeClock(now), HOUR).unwrap().previews_deleted, 0);
}

/// A preview the UI was just handed (younger than the grace) survives the
/// startup sweep, in `previews/` as in `text/`.
#[test]
fn previews_just_written_survive_the_sweep() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    let fresh = dirs.previews().join("00000000000000cc.png");
    let edge = dirs.previews().join("img_00000000000000dd.png");
    let old = dirs.previews().join("00000000000000ee.png");
    let text_fresh = dirs.text_previews().join("00000000000000ff.png");
    file(&fresh, 30, now);
    file(&edge, 10, now - TEXT_PREVIEW_GRACE_MS + 1);
    file(&old, 50, now - TEXT_PREVIEW_GRACE_MS - 1);
    file(&text_fresh, 40, now - TEXT_PREVIEW_GRACE_MS + 1);

    let report = sweep(&dirs, &FakeClock(now), HOUR).unwrap();
    assert_eq!((report.previews_deleted, report.text_previews_deleted), (1, 0));
    assert_eq!(report.bytes_freed, 50);
    assert!(fresh.exists(), "a preview written just now is kept");
    assert!(edge.exists(), "a preview inside the grace is kept");
    assert!(text_fresh.exists(), "a text preview inside the grace is kept");
    assert!(!old.exists(), "a preview past the grace is swept");

    // A minute later they are fair game.
    let later = sweep(&dirs, &FakeClock(now + TEXT_PREVIEW_GRACE_MS), HOUR).unwrap();
    assert_eq!((later.previews_deleted, later.text_previews_deleted), (2, 1));
    assert_eq!(fs::read_dir(dirs.previews()).unwrap().count(), 0);
}

/// Schema v3: an image layer with a filter, blur, mask and frame still marks
/// its asset (the key stays `"asset"`), and sticker and fill layers, which
/// have no `"asset"` key, mark nothing.
#[test]
fn assets_of_adjusted_image_layers_are_kept() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let now = 1_000 * HOUR;
    let old = now - ASSET_GRACE_MS - HOUR;
    asset(&dirs, 1, old); // referenced only by the adjusted image layer
    asset(&dirs, 2, old); // referenced by nothing

    let mut p = project_using("v3", &[1]);
    let photo = &mut p.layers[0];
    let LayerKind::Image { adjust, .. } = &mut photo.kind else { unreachable!() };
    *adjust = Some(ImageAdjust { filter: Some(FilterId::Vintage), amount: 0.7, blur: 0.025 });
    photo.mask = Some(Mask::Arch);
    photo.frame = Some(Frame { style: FrameStyle::Polaroid, color: Rgba8::WHITE, size: 0.08 });
    let mut sticker = photo.clone();
    sticker.id = "s1".into();
    sticker.kind = LayerKind::Sticker { sticker: "heart".into(), tint: Some(Rgba8::WHITE) };
    sticker.frame = None;
    let mut fill = photo.clone();
    fill.id = "bg-1".into();
    fill.kind = LayerKind::Fill { fill: Fill::Grain { base: Rgba8::WHITE, amount: 0.3, seed: 7 } };
    p.layers.extend([sticker, fill]);
    save_project(&dirs, &p).unwrap();
    let saved: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(dirs.projects().join("v3").join("project.json")).unwrap()).unwrap();
    assert_eq!(saved["layers"][0]["kind"]["adjust"]["filter"], "vintage", "the adjust is saved");

    let report = sweep(&dirs, &FakeClock(now), 7 * 24 * HOUR).unwrap();
    assert_eq!(exists(&dirs, 1), (true, true, true), "marked through the adjusted image layer");
    assert_eq!(exists(&dirs, 2), (false, false, false));
    assert_eq!(report.assets_deleted, 1);
}
