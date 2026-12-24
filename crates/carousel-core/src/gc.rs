//! LANE A2. Mark-and-sweep of unreferenced assets, proxy cache trimming,
//! stale export cleanup, thumbnails of deleted projects, text and other
//! core-drawn previews.

use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde_json::Value;

use crate::error::Result;
use crate::model::AssetId;
use crate::platform::{AppDirs, Clock};
use crate::thumbs;

#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GcReport {
    /// Originals removed from `assets/`.
    pub assets_deleted: usize,
    /// Files removed from `proxies/`, whether their asset went or the cache was trimmed.
    pub proxies_deleted: usize,
    /// Entries (export directories or stray files) removed from `exports/`.
    pub exports_deleted: usize,
    /// Project thumbnails removed because their project is gone.
    pub thumbnails_deleted: usize,
    /// Text preview bitmaps removed from `text/` (all but the youngest: B10).
    pub text_previews_deleted: usize,
    /// Sticker, fill and adjusted-photo previews removed from `previews/`
    /// (same rule as `text/`).
    pub previews_deleted: usize,
    pub bytes_freed: u64,
}

pub const ASSET_GRACE_MS: u64 = 24 * 60 * 60 * 1000;
pub const PROXY_CACHE_LIMIT_BYTES: u64 = 500 * 1024 * 1024;
/// Text and other previews modified this recently survive a sweep:
/// `render_layer_preview` or `render_image_preview` may have just returned the
/// path to the UI, which has yet to load it (the startup sweep runs while the
/// editor may already be drawing).
pub const TEXT_PREVIEW_GRACE_MS: u64 = 60 * 1000;

/// Project files whose asset references keep an asset alive. The `.tmp` is
/// included because `store::open_project` may promote it. Corrupt copies are
/// debugging leftovers and do not keep anything alive.
const PROJECT_FILES: [&str; 3] = ["project.json", "project.json.bak", "project.json.tmp"];

/// Delete assets no project references and older than `ASSET_GRACE_MS`
/// (by file mtime), trim proxies oldest-first above the limit, delete exports
/// older than `exports_older_than_ms`, delete thumbnails of deleted projects,
/// empty the text and other preview caches (but for files younger than
/// `TEXT_PREVIEW_GRACE_MS`).
pub fn sweep(dirs: &AppDirs, clock: &dyn Clock, exports_older_than_ms: u64) -> Result<GcReport> {
    sweep_with_proxy_limit(dirs, clock, exports_older_than_ms, PROXY_CACHE_LIMIT_BYTES)
}

/// [`sweep`] with an explicit proxy cache limit.
pub fn sweep_with_proxy_limit(
    dirs: &AppDirs,
    clock: &dyn Clock,
    exports_older_than_ms: u64,
    proxy_limit_bytes: u64,
) -> Result<GcReport> {
    let now = clock.now_ms();
    let mut report = GcReport::default();
    sweep_assets(dirs, now, &mut report)?;
    trim_proxies(dirs, proxy_limit_bytes, &mut report)?;
    sweep_exports(dirs, now, exports_older_than_ms, &mut report)?;
    let (thumbnails, bytes) = thumbs::sweep_orphans(dirs)?;
    report.thumbnails_deleted += thumbnails;
    report.bytes_freed += bytes;
    let (text_previews, bytes) = sweep_previews(&dirs.text_previews(), now)?;
    report.text_previews_deleted += text_previews;
    report.bytes_freed += bytes;
    let (previews, bytes) = sweep_previews(&dirs.previews(), now)?;
    report.previews_deleted += previews;
    report.bytes_freed += bytes;
    log::info!(
        target: "CarouselStudio",
        "gc assets={} proxies={} exports={} thumbnails={} textPreviews={} previews={} freed={}",
        report.assets_deleted,
        report.proxies_deleted,
        report.exports_deleted,
        report.thumbnails_deleted,
        report.text_previews_deleted,
        report.previews_deleted,
        report.bytes_freed
    );
    Ok(report)
}

/// Directory entries with their size and mtime; a missing directory is empty.
pub(crate) fn list(dir: &Path) -> Result<Vec<(PathBuf, fs::Metadata)>> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry?;
        out.push((entry.path(), entry.metadata()?));
    }
    Ok(out)
}

pub(crate) fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

/// Removes a file, counting its size. Already gone counts as nothing.
pub(crate) fn remove_file(path: &Path) -> Result<Option<u64>> {
    let len = match fs::metadata(path) {
        Ok(m) => m.len(),
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    match fs::remove_file(path) {
        Ok(()) => Ok(Some(len)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn sweep_assets(dirs: &AppDirs, now: u64, report: &mut GcReport) -> Result<()> {
    let mut candidates = Vec::new();
    for (path, meta) in list(&dirs.assets())? {
        if !meta.is_file() || now.saturating_sub(mtime_ms(&meta)) <= ASSET_GRACE_MS {
            continue;
        }
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if let Some(id) = name.strip_suffix(".orig") {
            candidates.push(AssetId(id.to_owned()));
        } else if name.ends_with(".tmp") {
            // A copy interrupted mid-import.
            report.bytes_freed += remove_file(&path)?.unwrap_or(0);
        }
    }
    if candidates.is_empty() {
        return Ok(());
    }

    let referenced = referenced_assets(dirs, &candidates)?;
    for id in candidates.iter().filter(|id| !referenced.contains(*id)) {
        if let Some(bytes) = remove_file(&dirs.asset_original(id))? {
            report.assets_deleted += 1;
            report.bytes_freed += bytes;
        }
        for derived in [dirs.asset_proxy(id), dirs.asset_thumb(id), dirs.asset_faces(id)] {
            if let Some(bytes) = remove_file(&derived)? {
                report.proxies_deleted += 1;
                report.bytes_freed += bytes;
            }
        }
    }
    Ok(())
}

/// Mark phase. Readable JSON contributes every `"asset"` string in it. A file
/// that is not valid JSON (say, truncated by a crash) still keeps alive any
/// candidate whose id appears in its text: when unsure, keep.
fn referenced_assets(dirs: &AppDirs, candidates: &[AssetId]) -> Result<HashSet<AssetId>> {
    let mut referenced = HashSet::new();
    for (project_dir, meta) in list(&dirs.projects())? {
        if !meta.is_dir() {
            continue;
        }
        for file in PROJECT_FILES {
            let text = match fs::read_to_string(project_dir.join(file)) {
                Ok(t) => t,
                Err(e) if e.kind() == ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            };
            match serde_json::from_str::<Value>(&text) {
                Ok(json) => collect_asset_refs(&json, &mut referenced),
                Err(_) => {
                    log::warn!(target: "CarouselStudio", "gc: {}/{file} is not JSON, scanning text", project_dir.display());
                    referenced.extend(candidates.iter().filter(|id| text.contains(&id.0)).cloned());
                }
            }
        }
    }
    Ok(referenced)
}

fn collect_asset_refs(value: &Value, out: &mut HashSet<AssetId>) {
    match value {
        Value::Object(map) => {
            for (key, v) in map {
                match v {
                    Value::String(s) if key == "asset" => {
                        out.insert(AssetId(s.clone()));
                    }
                    _ => collect_asset_refs(v, out),
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|v| collect_asset_refs(v, out)),
        _ => {}
    }
}

/// Proxies are a rebuildable cache: oldest (by mtime) go first above the limit.
fn trim_proxies(dirs: &AppDirs, limit: u64, report: &mut GcReport) -> Result<()> {
    let mut files: Vec<(u64, u64, PathBuf)> = list(&dirs.proxies())?
        .into_iter()
        .filter(|(_, m)| m.is_file())
        .map(|(p, m)| (mtime_ms(&m), m.len(), p))
        .collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    if total <= limit {
        return Ok(());
    }
    files.sort();
    for (_, _, path) in files {
        if total <= limit {
            break;
        }
        if let Some(bytes) = remove_file(&path)? {
            total -= bytes;
            report.proxies_deleted += 1;
            report.bytes_freed += bytes;
        }
    }
    Ok(())
}

fn sweep_exports(dirs: &AppDirs, now: u64, older_than_ms: u64, report: &mut GcReport) -> Result<()> {
    for (path, meta) in list(&dirs.exports())? {
        if now.saturating_sub(mtime_ms(&meta)) <= older_than_ms {
            continue;
        }
        if meta.is_dir() {
            let bytes = tree_size(&path)?;
            match fs::remove_dir_all(&path) {
                Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
            report.exports_deleted += 1;
            report.bytes_freed += bytes;
        } else if let Some(bytes) = remove_file(&path)? {
            report.exports_deleted += 1;
            report.bytes_freed += bytes;
        }
    }
    Ok(())
}

/// Previews (`text/`, `previews/`) are re-rendered on demand, and typing or
/// dragging a slider writes one per change, so gc (startup only) removes every
/// file in `dir` except those written in the last `TEXT_PREVIEW_GRACE_MS`,
/// which the UI may be loading. Returns the files removed and their bytes.
fn sweep_previews(dir: &Path, now: u64) -> Result<(usize, u64)> {
    let (mut deleted, mut freed) = (0, 0);
    for (path, meta) in list(dir)? {
        if !meta.is_file() || now.saturating_sub(mtime_ms(&meta)) < TEXT_PREVIEW_GRACE_MS {
            continue;
        }
        if let Some(bytes) = remove_file(&path)? {
            deleted += 1;
            freed += bytes;
        }
    }
    Ok((deleted, freed))
}

fn tree_size(dir: &Path) -> Result<u64> {
    let mut total = 0;
    for (path, meta) in list(dir)? {
        total += if meta.is_dir() { tree_size(&path)? } else { meta.len() };
    }
    Ok(total)
}
