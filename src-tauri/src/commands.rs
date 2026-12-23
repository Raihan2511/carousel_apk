//! The IPC surface, exactly as docs/IPC.md specifies. Commands are thin:
//! translate arguments, call carousel-core, turn its errors into strings.
//! Anything touching the disk or pixels runs on the blocking pool, so neither
//! the UI thread nor the async runtime ever waits on it.

use std::collections::hash_map::DefaultHasher;
use std::hash::{BuildHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime};

use carousel_core::export::{ExportReport, export_slides};
use carousel_core::gc::{self, GcReport};
use carousel_core::import::ImportedAsset;
use carousel_core::model::{Aspect, Layer, Project};
use carousel_core::platform::{AppDirs, Clock, SystemClock};
use carousel_core::store::{self, OpenedProject, ProjectSummary};
use carousel_core::text::{self, FontFamily, TextFit, render_text_layer};
use carousel_core::thumbs;
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::logging::TAG;
use crate::platform::{self, DeviceInfo, PickedFile};
use crate::state::{Shared, guarded};

type CmdResult<T> = Result<T, String>;

/// `gc_sweep` runs at launch; exports younger than this survive it so a share
/// target that is still reading them (the app may have been restarted under
/// it) is not cut off.
const EXPORT_GRACE_MS: u64 = 60 * 60 * 1000;
/// Shell-owned scratch files (picker copies, HEIC temp files) older than this
/// are leftovers from an interrupted import.
const SCRATCH_GRACE: Duration = Duration::from_secs(60 * 60);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    #[serde(flatten)]
    report: ExportReport,
    cache_peak_bytes: usize,
    cache_budget_bytes: usize,
}

async fn blocking<T, F>(f: F) -> CmdResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> CmdResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("worker thread failed: {e}"))?
}

#[tauri::command]
pub async fn pick_images(app: AppHandle, max: u32) -> CmdResult<Vec<PickedFile>> {
    platform::pick_images(&app, max).await
}

/// A picked file that could not be imported, reported instead of failing the batch.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFailure {
    /// 0-based position in the request.
    pub index: usize,
    pub name: String,
    pub error: String,
}

/// Per-file outcome of `import_files`: successes keep their layers even when
/// another file in the same pick fails (review finding #5).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBatch {
    /// Successful imports, in request order.
    pub imported: Vec<ImportedAsset>,
    pub failed: Vec<ImportFailure>,
}

/// One file at a time, in order (bounded memory, plan §3). A file that fails
/// is reported in `failed` and the rest carry on.
#[tauri::command]
pub async fn import_files(state: State<'_, Shared>, paths: Vec<String>) -> CmdResult<ImportBatch> {
    let state = state.inner().clone();
    blocking(move || {
        let importer = state.importer()?;
        let picked_dir = state.dirs.cache.join("picked");
        let started = Instant::now();
        let mut batch = ImportBatch { imported: Vec::with_capacity(paths.len()), failed: Vec::new() };
        for (index, p) in paths.iter().enumerate() {
            let path = Path::new(p);
            let result = guarded("import", || importer.import_file(path));
            // The picker's private copy is redundant once the original is
            // stored under assets/, and useless if it cannot be imported.
            // User files picked on desktop are never touched.
            if path.starts_with(&picked_dir) {
                let _ = std::fs::remove_file(path);
            }
            match result {
                Ok(asset) => batch.imported.push(asset),
                Err(error) => {
                    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    log::warn!(target: TAG, "import failed index={index} name={name}: {error}");
                    batch.failed.push(ImportFailure { index, name, error });
                }
            }
        }
        log::info!(
            target: TAG,
            "import batch n={} failed={} ms={}",
            batch.imported.len(),
            batch.failed.len(),
            started.elapsed().as_millis()
        );
        Ok(batch)
    })
    .await
}

/// Proxy paths and oriented sizes for assets a project already references.
/// Uses the importer's dedup path on the stored original, which also rebuilds
/// proxies/thumbs the OS cleared from the cache. Unknown or missing assets are
/// skipped (the UI shows a placeholder).
#[tauri::command]
pub async fn proxy_info(
    state: State<'_, Shared>,
    assets: Vec<String>,
) -> CmdResult<Vec<ImportedAsset>> {
    let state = state.inner().clone();
    blocking(move || {
        let importer = state.importer()?;
        let mut out = Vec::with_capacity(assets.len());
        for id in assets {
            // Asset ids are BLAKE3 hex; anything else could escape assets/.
            if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(format!("invalid asset id: {id}"));
            }
            let original = state.dirs.asset_original(&carousel_core::model::AssetId(id.clone()));
            if !original.exists() {
                log::warn!(target: TAG, "proxy_info: missing original {id}");
                continue;
            }
            out.push(guarded("proxy_info", || importer.import_file(&original))?);
        }
        Ok(out)
    })
    .await
}

#[tauri::command]
pub async fn new_project(
    state: State<'_, Shared>,
    aspect: Aspect,
    slide_count: u32,
) -> CmdResult<Project> {
    let state = state.inner().clone();
    blocking(move || {
        let project = Project::new(new_project_id(), aspect, slide_count);
        guarded("save", || store::save_project(&state.dirs, &project))?;
        Ok(project)
    })
    .await
}

#[tauri::command]
pub async fn save_project(state: State<'_, Shared>, project: Project) -> CmdResult<()> {
    check_id(&project.id)?;
    let state = state.inner().clone();
    blocking(move || guarded("save", || store::save_project(&state.dirs, &project))).await
}

#[tauri::command]
pub async fn open_project(state: State<'_, Shared>, id: String) -> CmdResult<OpenedProject> {
    check_id(&id)?;
    let state = state.inner().clone();
    blocking(move || guarded("open", || store::open_project(&state.dirs, &id))).await
}

#[tauri::command]
pub async fn close_project(state: State<'_, Shared>, id: String) -> CmdResult<()> {
    check_id(&id)?;
    let state = state.inner().clone();
    blocking(move || guarded("close", || store::close_project(&state.dirs, &id))).await
}

#[tauri::command]
pub async fn list_projects(state: State<'_, Shared>) -> CmdResult<Vec<String>> {
    let state = state.inner().clone();
    blocking(move || guarded("list", || store::list_projects(&state.dirs))).await
}

/// Every project for the Projects screen, newest first. Read-only.
#[tauri::command]
pub async fn list_project_summaries(state: State<'_, Shared>) -> CmdResult<Vec<ProjectSummary>> {
    let state = state.inner().clone();
    blocking(move || {
        let started = Instant::now();
        let summaries = guarded("list", || store::list_summaries(&state.dirs))?;
        log::info!(
            target: TAG,
            "list n={} ms={}",
            summaries.len(),
            started.elapsed().as_millis()
        );
        Ok(summaries)
    })
    .await
}

#[tauri::command]
pub async fn rename_project(
    state: State<'_, Shared>,
    id: String,
    name: String,
) -> CmdResult<ProjectSummary> {
    check_id(&id)?;
    let state = state.inner().clone();
    blocking(move || {
        let started = Instant::now();
        let summary = guarded("rename", || store::rename_project(&state.dirs, &id, &name))?;
        log::info!(target: TAG, "rename id={id} ms={}", started.elapsed().as_millis());
        Ok(summary)
    })
    .await
}

/// Saves a copy under a fresh id; both share the (content-addressed) assets.
#[tauri::command]
pub async fn duplicate_project(state: State<'_, Shared>, id: String) -> CmdResult<ProjectSummary> {
    check_id(&id)?;
    let state = state.inner().clone();
    blocking(move || {
        let started = Instant::now();
        let new_id = new_project_id();
        let summary = guarded("duplicate", || {
            store::duplicate_project(&state.dirs, &id, &new_id)
        })?;
        log::info!(
            target: TAG,
            "duplicate id={id} new={new_id} ms={}",
            started.elapsed().as_millis()
        );
        Ok(summary)
    })
    .await
}

/// Removes the project and its thumbnails. Its assets stay until the next
/// startup `gc_sweep` (plan D1: gc is startup-only).
#[tauri::command]
pub async fn delete_project(state: State<'_, Shared>, id: String) -> CmdResult<()> {
    check_id(&id)?;
    let state = state.inner().clone();
    blocking(move || {
        let started = Instant::now();
        guarded("delete", || store::delete_project(&state.dirs, &id))?;
        // The project is already gone; a leftover thumbnail is an orphan the
        // next gc removes, so it does not fail the delete.
        if let Err(e) = guarded("delete thumbnails", || {
            thumbs::remove_project_thumbnails(&state.dirs, &id)
        }) {
            log::warn!(target: TAG, "delete id={id}: thumbnails kept: {e}");
        }
        log::info!(target: TAG, "delete id={id} ms={}", started.elapsed().as_millis());
        Ok(())
    })
    .await
}

/// Path of a JPEG of slide 0, `PROJECT_THUMB_WIDTH` wide, cached under
/// `<cache>/project-thumbs/`. Renders one at a time.
#[tauri::command]
pub async fn project_thumbnail(state: State<'_, Shared>, id: String) -> CmdResult<String> {
    check_id(&id)?;
    let state = state.inner().clone();
    blocking(move || {
        // The mutex guards no data, only the order of renders, so a poisoned
        // lock is as good as a clean one.
        let _one_at_a_time = state.thumbs.lock().unwrap_or_else(|e| e.into_inner());
        let started = Instant::now();
        let images = state.images()?;
        let fonts = state.fonts()?;
        let path = guarded("thumbnail", || {
            thumbs::project_thumbnail(&state.dirs, &id, images.as_ref(), &fonts)
        })?;
        log::info!(target: TAG, "thumb id={id} ms={}", started.elapsed().as_millis());
        Ok(path_string(&path))
    })
    .await
}

/// Writes `<cache>/exports/<projectId>_<ms>/carousel_<ms>_01.jpg …`.
#[tauri::command]
pub async fn export_project(state: State<'_, Shared>, project: Project) -> CmdResult<ExportResult> {
    check_id(&project.id)?;
    let state = state.inner().clone();
    blocking(move || {
        let images = state.images()?;
        let fonts = state.fonts()?;
        let ms = SystemClock.now_ms();
        let out_dir = state.dirs.exports().join(format!("{}_{ms}", project.id));
        std::fs::create_dir_all(&out_dir).map_err(|e| format!("export folder: {e}"))?;
        let prefix = format!("carousel_{ms}");
        let report = guarded("export", || {
            export_slides(&project, images.as_ref(), &fonts, &out_dir, &prefix)
        })
        .inspect_err(|_| {
            let _ = std::fs::remove_dir_all(&out_dir);
        })?;
        let (cache_peak_bytes, cache_budget_bytes) = guarded("decode cache", || {
            Ok((images.cache.peak_bytes(), images.cache.budget_bytes()))
        })?;
        log::info!(
            target: TAG,
            "export n={} total={}ms cachePeak={} cacheBudget={}",
            report.files.len(),
            report.total_ms,
            cache_peak_bytes,
            cache_budget_bytes
        );
        Ok(ExportResult {
            report,
            cache_peak_bytes,
            cache_budget_bytes,
        })
    })
    .await
}

/// Renders the text layer with the export's own text code and returns the
/// path of a PNG under `<cache>/text/`, keyed by the layer's content and scale.
#[tauri::command]
pub async fn render_text_preview(
    state: State<'_, Shared>,
    layer: Layer,
    scale: f32,
) -> CmdResult<String> {
    if !(scale.is_finite() && scale > 0.0) {
        return Err(format!("render_text_preview: invalid scale {scale}"));
    }
    let state = state.inner().clone();
    blocking(move || {
        let key = serde_json::to_string(&layer).map_err(|e| e.to_string())?;
        let mut hasher = DefaultHasher::new();
        key.hash(&mut hasher);
        scale.to_bits().hash(&mut hasher);
        let hash = hasher.finish();

        let dir = state.dirs.text_previews();
        let path = dir.join(format!("{hash:016x}.png"));
        if path.is_file() {
            // Handed to the UI again: refresh its mtime so the startup gc
            // (which keeps text previews younger than a minute) spares it.
            if let Err(e) = std::fs::File::options()
                .write(true)
                .open(&path)
                .and_then(|f| f.set_modified(SystemTime::now()))
            {
                log::warn!(target: TAG, "text cache touch failed: {e}");
            }
            return Ok(path_string(&path));
        }
        let fonts = state.fonts()?;
        let image = guarded("text", || render_text_layer(&layer, scale, &fonts))?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("text cache: {e}"))?;
        // Write then rename, so the webview never loads a half-written PNG.
        let tmp = dir.join(format!("{hash:016x}.{}.tmp.png", next_counter()));
        image.save(&tmp).map_err(|e| format!("text preview: {e}"))?;
        std::fs::rename(&tmp, &path).map_err(|e| format!("text preview: {e}"))?;
        Ok(path_string(&path))
    })
    .await
}

/// The bundled font families and the weights each ships, sorted by family.
#[tauri::command]
pub async fn list_fonts(state: State<'_, Shared>) -> CmdResult<Vec<FontFamily>> {
    let state = state.inner().clone();
    blocking(move || {
        let fonts = state.fonts()?;
        Ok(fonts.faces())
    })
    .await
}

/// The box a text layer needs, wrapping at max(its width, `min_wrap_width`).
#[tauri::command]
pub async fn fit_text_box(
    state: State<'_, Shared>,
    layer: Layer,
    min_wrap_width: f64,
) -> CmdResult<TextFit> {
    let state = state.inner().clone();
    blocking(move || {
        let fonts = state.fonts()?;
        guarded("fit text", || {
            text::fit_text_box(&layer, min_wrap_width, &fonts)
        })
    })
    .await
}

#[tauri::command]
pub async fn save_to_gallery(
    state: State<'_, Shared>,
    files: Vec<String>,
) -> CmdResult<Vec<String>> {
    let state = state.inner().clone();
    blocking(move || {
        let files = exported_files(&state.dirs, &files)?;
        state
            .media
            .save_to_gallery(&files)
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn share_slides(state: State<'_, Shared>, files: Vec<String>) -> CmdResult<()> {
    let state = state.inner().clone();
    blocking(move || {
        let files = exported_files(&state.dirs, &files)?;
        state.media.share(&files).map_err(|e| e.to_string())
    })
    .await
}

/// Core mark-and-sweep (which also empties the text preview cache), plus the
/// scratch files this shell itself creates.
#[tauri::command]
pub async fn gc_sweep(state: State<'_, Shared>) -> CmdResult<GcReport> {
    let state = state.inner().clone();
    blocking(move || {
        let mut report = guarded("gc", || {
            gc::sweep(&state.dirs, &SystemClock, EXPORT_GRACE_MS)
        })?;
        let cache = &state.dirs.cache;
        report.bytes_freed += remove_older_than(&cache.join("picked"), SCRATCH_GRACE)
            + remove_older_than(&cache.join("heif"), SCRATCH_GRACE);
        log::info!(target: TAG, "gc {report:?}");
        Ok(report)
    })
    .await
}

#[tauri::command]
pub async fn device_info(app: AppHandle) -> CmdResult<DeviceInfo> {
    blocking(move || platform::device_info(&app)).await
}

/// `<ms>-<6 hex>`: sorts by creation time, unique across fast repeats and
/// processes. RandomState is randomly seeded, which saves a `rand` dependency.
fn new_project_id() -> String {
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u64(next_counter());
    format!(
        "{}-{:06x}",
        SystemClock.now_ms(),
        hasher.finish() & 0xff_ffff
    )
}

fn next_counter() -> u64 {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    COUNTER.fetch_add(1, Ordering::Relaxed)
}

/// Project ids become directory names; refuse anything that could escape.
fn check_id(id: &str) -> CmdResult<()> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if ok {
        Ok(())
    } else {
        Err(format!("invalid project id {id:?}"))
    }
}

/// Gallery and share only ever publish finished exports, nothing else from
/// app-private storage.
fn exported_files(dirs: &AppDirs, files: &[String]) -> CmdResult<Vec<PathBuf>> {
    if files.is_empty() {
        return Err("no files given".to_string());
    }
    let root = dirs
        .exports()
        .canonicalize()
        .map_err(|e| format!("no exports folder: {e}"))?;
    files
        .iter()
        .map(|f| {
            let path = Path::new(f)
                .canonicalize()
                .map_err(|e| format!("{f}: {e}"))?;
            if path.starts_with(&root) && path.is_file() {
                Ok(path)
            } else {
                Err(format!("{f}: not an exported slide"))
            }
        })
        .collect()
}

/// Deletes plain files in `dir` not modified within `grace`; returns bytes freed.
fn remove_older_than(dir: &Path, grace: Duration) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let now = SystemTime::now();
    let mut freed = 0;
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        let stale = meta
            .modified()
            .ok()
            .and_then(|m| now.duration_since(m).ok())
            .is_some_and(|age| age > grace);
        if meta.is_file() && stale && std::fs::remove_file(entry.path()).is_ok() {
            freed += meta.len();
        }
    }
    freed
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}
