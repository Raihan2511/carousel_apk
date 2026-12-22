//! Managed app state. Everything that calls into carousel-core is created
//! lazily on first use, so the app starts even while parts of the engine are
//! still unimplemented, and a failing constructor surfaces as a command error.

use std::any::Any;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Mutex, OnceLock};

use carousel_core::cache::{AssetImages, DecodeCache};
use carousel_core::import::Importer;
use carousel_core::platform::{AppDirs, HeifDecoder, MediaSink};
use carousel_core::text::FontSet;
use tauri::{AppHandle, Manager};

use crate::platform;

/// Plan §3: 128 MB on Android, 512 MB on desktop.
#[cfg(target_os = "android")]
const DECODE_CACHE_BUDGET: usize = 128 * 1024 * 1024;
#[cfg(not(target_os = "android"))]
const DECODE_CACHE_BUDGET: usize = 512 * 1024 * 1024;

/// What commands receive: `State<'_, Shared>`, cloned into blocking tasks.
pub type Shared = Arc<AppState>;

pub struct AppState {
    pub dirs: AppDirs,
    pub media: Arc<dyn MediaSink>,
    /// Serialises `project_thumbnail`: one slide render at a time (plan D1),
    /// so a screenful of cards cannot stack up full-size decodes.
    pub thumbs: Mutex<()>,
    heif: Option<Arc<dyn HeifDecoder>>,
    importer: OnceLock<Arc<Importer>>,
    images: OnceLock<Arc<AssetImages>>,
    fonts: OnceLock<Arc<FontSet>>,
}

impl AppState {
    /// Resolves directories and platform hooks only; no engine calls.
    pub fn new(app: &AppHandle) -> tauri::Result<Self> {
        let path = app.path();
        Ok(Self {
            dirs: AppDirs {
                data: path.app_data_dir()?,
                cache: path.app_cache_dir()?,
            },
            media: platform::media_sink(app),
            thumbs: Mutex::new(()),
            heif: platform::heif_decoder(app),
            importer: OnceLock::new(),
            images: OnceLock::new(),
            fonts: OnceLock::new(),
        })
    }

    pub fn importer(&self) -> Result<Arc<Importer>, String> {
        if let Some(importer) = self.importer.get() {
            return Ok(importer.clone());
        }
        let (dirs, heif) = (self.dirs.clone(), self.heif.clone());
        let built = guarded("importer", move || Ok(Importer::new(dirs, heif)))?;
        Ok(self.importer.get_or_init(|| Arc::new(built)).clone())
    }

    /// The export's image source, sharing the importer and one `DecodeCache`
    /// for the life of the process (its peak is what P0-5 reports).
    pub fn images(&self) -> Result<Arc<AssetImages>, String> {
        if let Some(images) = self.images.get() {
            return Ok(images.clone());
        }
        let importer = self.importer()?;
        let built = guarded("decode cache", move || {
            Ok(AssetImages {
                importer,
                cache: DecodeCache::new(DECODE_CACHE_BUDGET),
            })
        })?;
        Ok(self.images.get_or_init(|| Arc::new(built)).clone())
    }

    pub fn fonts(&self) -> Result<Arc<FontSet>, String> {
        if let Some(fonts) = self.fonts.get() {
            return Ok(fonts.clone());
        }
        let built = guarded("fonts", || Ok(FontSet::bundled()))?;
        Ok(self.fonts.get_or_init(|| Arc::new(built)).clone())
    }
}

/// Runs an engine call, mapping its error to the string the UI shows and a
/// panic (e.g. a `todo!()` still in carousel-core) to an error instead of a
/// crash.
///
/// Only effective where panics unwind: the workspace release profile sets
/// `panic = "abort"`, so in release builds a panic still ends the process.
pub fn guarded<T>(what: &str, f: impl FnOnce() -> carousel_core::Result<T>) -> Result<T, String> {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(result) => result.map_err(|e| e.to_string()),
        Err(payload) => Err(format!(
            "{what}: engine panicked: {}",
            panic_message(payload.as_ref())
        )),
    }
}

fn panic_message(payload: &(dyn Any + Send)) -> &str {
    payload
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| payload.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("unknown panic")
}
