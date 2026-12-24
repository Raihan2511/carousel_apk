//! The IPC surface, exactly as docs/IPC.md specifies. Commands are thin:
//! translate arguments, call carousel-core, turn its errors into strings.
//! Anything touching the disk or pixels runs on the blocking pool, so neither
//! the UI thread nor the async runtime ever waits on it.

use std::collections::hash_map::DefaultHasher;
use std::hash::{BuildHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime};

use carousel_core::adjust;
use carousel_core::detect;
use carousel_core::export::{ExportReport, export_slides};
use carousel_core::faces::FaceBox;
use carousel_core::gc::{self, GcReport};
use carousel_core::import::{ImportedAsset, PROXY_LONG_EDGE};
use carousel_core::model::{Aspect, AssetId, Frame, Layer, LayerKind, Mask, Project, TextInk};
use carousel_core::platform::{AppDirs, Clock, ImageProvider, SystemClock};
use carousel_core::render;
use carousel_core::store::{self, OpenedProject, ProjectSummary};
use carousel_core::text::{self, FontFamily, TextFit};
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

/// Instagram and TikTok both take reels of these lengths.
const REEL_SECONDS: std::ops::RangeInclusive<u32> = 5..=60;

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
            check_asset_id(&id)?;
            let original = state.dirs.asset_original(&AssetId(id.clone()));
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReelResult {
    file: String,
    seconds: u32,
    width: u32,
    height: u32,
    file_bytes: u64,
    total_ms: u64,
}

/// Turns an export's slides into a panning 9:16 MP4 beside them:
/// `<cache>/exports/<projectId>_<ms>/reel_<ms>.mp4`. Written under a
/// temporary name, so a finished-looking file is always a whole one.
#[tauri::command]
pub async fn make_reel(
    app: AppHandle,
    state: State<'_, Shared>,
    files: Vec<String>,
    seconds: u32,
) -> CmdResult<ReelResult> {
    if !REEL_SECONDS.contains(&seconds) {
        return Err(format!("a reel lasts 5 to 60 seconds, not {seconds}"));
    }
    let state = state.inner().clone();
    blocking(move || {
        let files = exported_files(&state.dirs, &files)?;
        let out = files[0].with_file_name(format!("reel_{}.mp4", SystemClock.now_ms()));
        let tmp = out.with_extension("part");
        let made = platform::make_reel(&app, &files, &tmp, seconds).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })?;
        std::fs::rename(&tmp, &out).map_err(|e| format!("reel: {e}"))?;
        let file_bytes = std::fs::metadata(&out).map_err(|e| format!("reel: {e}"))?.len();
        Ok(ReelResult {
            file: path_string(&out),
            seconds,
            width: made.width,
            height: made.height,
            file_bytes,
            total_ms: made.total_ms,
        })
    })
    .await
}

/// How much of the reel being made is done, 0 to 1.
#[tauri::command]
pub async fn reel_progress(app: AppHandle) -> CmdResult<f64> {
    blocking(move || platform::reel_progress(&app)).await
}

/// Stops the reel being made; its `make_reel` rejects with "cancelled".
#[tauri::command]
pub async fn cancel_reel(app: AppHandle) -> CmdResult<()> {
    blocking(move || platform::cancel_reel(&app)).await
}

/// Renders a core-drawn layer (text, sticker or fill) with the export's own
/// code and returns the path of a PNG of its local box at `scale`:
/// `<cache>/text/<h>.png` for text, `<cache>/previews/<h>.png` otherwise.
#[tauri::command]
pub async fn render_layer_preview(
    state: State<'_, Shared>,
    layer: Layer,
    scale: f32,
) -> CmdResult<String> {
    layer_preview_file(state.inner().clone(), layer, scale, "render_layer_preview").await
}

/// `render_layer_preview` for text layers only, kept for existing callers.
#[tauri::command]
pub async fn render_text_preview(
    state: State<'_, Shared>,
    layer: Layer,
    scale: f32,
) -> CmdResult<String> {
    if !matches!(layer.kind, LayerKind::Text { .. }) {
        return Err(format!(
            "render_text_preview: layer {} is not a text layer",
            layer.id
        ));
    }
    layer_preview_file(state.inner().clone(), layer, scale, "render_text_preview").await
}

async fn layer_preview_file(
    state: Shared,
    layer: Layer,
    scale: f32,
    what: &'static str,
) -> CmdResult<String> {
    if !(scale.is_finite() && scale > 0.0) {
        return Err(format!("{what}: invalid scale {scale}"));
    }
    let dir = match layer.kind {
        LayerKind::Text { .. } => state.dirs.text_previews(),
        LayerKind::Sticker { .. } | LayerKind::Fill { .. } => state.dirs.previews(),
        LayerKind::Image { .. } | LayerKind::Shape { .. } => {
            return Err(format!(
                "{what}: layer {} is not drawn by the core",
                layer.id
            ));
        }
    };
    blocking(move || {
        let key = serde_json::to_string(&LayerPreviewKey {
            kind: &layer.kind,
            width: layer.transform.width,
            height: layer.transform.height,
            mask: &layer.mask,
            frame: &layer.frame,
        })
        .map_err(|e| e.to_string())?;
        let mut hasher = DefaultHasher::new();
        key.hash(&mut hasher);
        scale.to_bits().hash(&mut hasher);
        let hash = hasher.finish();

        let path = dir.join(format!("{hash:016x}.png"));
        if reuse_cached(&path) {
            return Ok(path_string(&path));
        }
        let fonts = state.fonts()?;
        let image = guarded("preview", || render::layer_preview(&layer, scale, &fonts))?;
        write_then_rename(&path, |tmp| {
            image.save(tmp).map_err(|e| format!("{what}: {e}"))
        })?;
        Ok(path_string(&path))
    })
    .await
}

/// What a core-drawn layer's preview raster depends on, hashed for its cache
/// file: the kind and the box size, plus the mask and frame so a raster that
/// ever takes them into account cannot be served stale. Position, rotation,
/// flips, opacity, blend, lock and visibility do not change it, so moving a
/// layer reuses its file.
#[derive(Serialize)]
struct LayerPreviewKey<'a> {
    kind: &'a LayerKind,
    width: f64,
    height: f64,
    mask: &'a Option<Mask>,
    frame: &'a Option<Frame>,
}

/// The photo of an image layer with `adjust` (filter, blur), made by the core
/// (`adjust::image_preview`) from a proxy-sized decode of the original: long
/// edge min(`long_edge`, the proxy's), or the blur size when blurred. Cached as
/// `<cache>/previews/img_<h>.png`, keyed by the asset, the adjust and
/// `long_edge`; the crop and transform play no part.
#[tauri::command]
pub async fn render_image_preview(
    state: State<'_, Shared>,
    layer: Layer,
    long_edge: u32,
) -> CmdResult<String> {
    let LayerKind::Image {
        asset,
        src_width,
        src_height,
        adjust: Some(adjust),
        ..
    } = layer.kind
    else {
        return Err(format!(
            "render_image_preview: layer {} is not an image with adjust",
            layer.id
        ));
    };
    if long_edge == 0 {
        return Err("render_image_preview: longEdge must be positive".to_string());
    }
    check_asset_id(&asset.0)?;
    let state = state.inner().clone();
    blocking(move || {
        let key = serde_json::to_string(&(&asset, &adjust)).map_err(|e| e.to_string())?;
        let mut hasher = DefaultHasher::new();
        key.hash(&mut hasher);
        long_edge.hash(&mut hasher);
        let hash = hasher.finish();

        let path = state.dirs.previews().join(format!("img_{hash:016x}.png"));
        if reuse_cached(&path) {
            return Ok(path_string(&path));
        }
        let images = state.images()?;
        // One decode the size of the proxy serves every `long_edge` (the
        // decode cache keeps it). The cache may hand back a larger decode, so
        // the proxy's long edge also caps the output.
        let (w, h) = fit_long_edge(src_width, src_height, PROXY_LONG_EDGE);
        let source = guarded("image preview", || images.image_for(&asset, w, h))?;
        let edge = long_edge.min(PROXY_LONG_EDGE);
        let image = guarded("image preview", || {
            Ok(adjust::image_preview(
                &source, &adjust, edge, src_width, src_height,
            ))
        })?;
        drop(source);
        write_then_rename(&path, |tmp| {
            image
                .save(tmp)
                .map_err(|e| format!("render_image_preview: {e}"))
        })?;
        Ok(path_string(&path))
    })
    .await
}

/// Where a text layer's ink is, per line, in local box px (Seam Safe on ink).
#[tauri::command]
pub async fn measure_text(state: State<'_, Shared>, layer: Layer) -> CmdResult<TextInk> {
    let state = state.inner().clone();
    blocking(move || {
        let fonts = state.fonts()?;
        guarded("measure text", || text::measure_text(&layer, &fonts))
    })
    .await
}

/// Where the faces are in a stored photo (`detect`), as fractions of its size.
/// Found on the device; remembered as `<cache>/proxies/<asset>_faces1.json`.
#[tauri::command]
pub async fn find_faces(state: State<'_, Shared>, asset: String) -> CmdResult<Vec<FaceBox>> {
    check_asset_id(&asset)?;
    let state = state.inner().clone();
    blocking(move || {
        let images = state.images()?;
        let started = Instant::now();
        let faces = guarded("find faces", || detect::faces_of_asset(&state.dirs, images.as_ref(), &AssetId(asset)))?;
        log::info!(target: TAG, "faces n={} ms={}", faces.len(), started.elapsed().as_millis());
        Ok(faces)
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

/// Core mark-and-sweep (which also empties the text and other preview
/// caches), plus the scratch files this shell itself creates.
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

/// Asset ids are BLAKE3 hex; anything else could escape assets/.
fn check_asset_id(id: &str) -> CmdResult<()> {
    if id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(format!("invalid asset id: {id}"))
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
                Err(format!("{f}: not an exported file"))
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

/// A cached preview about to be handed to the UI again: refresh its mtime so
/// the startup gc (which keeps previews younger than a minute) spares it.
/// False when there is no such file.
fn reuse_cached(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if let Err(e) = std::fs::File::options()
        .write(true)
        .open(path)
        .and_then(|f| f.set_modified(SystemTime::now()))
    {
        log::warn!(target: TAG, "preview cache touch failed: {e}");
    }
    true
}

/// Writes `path` through `<stem>.<n>.tmp.<ext>` beside it, then renames, so
/// the webview never loads a half-written file. `write` picks the format from
/// the temporary file's extension.
fn write_then_rename(path: &Path, write: impl FnOnce(&Path) -> CmdResult<()>) -> CmdResult<()> {
    let (Some(dir), Some(stem), Some(ext)) = (path.parent(), path.file_stem(), path.extension())
    else {
        return Err(format!(
            "preview path {}: no folder or extension",
            path.display()
        ));
    };
    std::fs::create_dir_all(dir).map_err(|e| format!("preview cache: {e}"))?;
    let tmp = dir.join(format!(
        "{}.{}.tmp.{}",
        stem.to_string_lossy(),
        next_counter(),
        ext.to_string_lossy()
    ));
    write(&tmp)
        .and_then(|()| std::fs::rename(&tmp, path).map_err(|e| format!("preview cache: {e}")))
        .inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        })
}

/// `w × h` scaled down (never up) so its long edge is at most `edge`, aspect kept.
fn fit_long_edge(w: u32, h: u32, edge: u32) -> (u32, u32) {
    let (w, h) = (w.max(1), h.max(1));
    let long = w.max(h);
    if long <= edge {
        return (w, h);
    }
    let side = |v: u32| ((u64::from(v) * u64::from(edge)).div_ceil(u64::from(long)) as u32).max(1);
    (side(w), side(h))
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}
