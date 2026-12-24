//! What the core needs from the platform, as traits (plan §1).
//! Tauri, a Flutter bridge, or a test double implements these; the core
//! never depends on any of them.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::error::Result;
use crate::model::AssetId;

/// Where the app keeps its files. Both directories are app-private.
#[derive(Clone, Debug)]
pub struct AppDirs {
    /// Durable: projects and imported originals.
    pub data: PathBuf,
    /// Disposable: proxies, thumbnails, exports, previews. The OS may clear it.
    pub cache: PathBuf,
}

impl AppDirs {
    pub fn projects(&self) -> PathBuf {
        self.data.join("projects")
    }
    pub fn assets(&self) -> PathBuf {
        self.data.join("assets")
    }
    pub fn proxies(&self) -> PathBuf {
        self.cache.join("proxies")
    }
    pub fn exports(&self) -> PathBuf {
        self.cache.join("exports")
    }
    /// Projects screen thumbnails: `<id>_<modifiedMs>.jpg` (see `thumbs`).
    pub fn project_thumbs(&self) -> PathBuf {
        self.cache.join("project-thumbs")
    }
    /// Text preview bitmaps (`render_text_preview`): `<hash>.png`, swept by `gc` once a minute old.
    pub fn text_previews(&self) -> PathBuf {
        self.cache.join("text")
    }
    /// Other core-drawn preview bitmaps: `<hash>.png` (`render_layer_preview`
    /// for stickers and fills) and `img_<hash>.*` (`render_image_preview`),
    /// swept by `gc` once a minute old, like `text_previews`.
    pub fn previews(&self) -> PathBuf {
        self.cache.join("previews")
    }
    /// Original bytes of an asset.
    pub fn asset_original(&self, id: &AssetId) -> PathBuf {
        self.assets().join(format!("{}.orig", id.0))
    }
    /// ≤1600 px long edge, sRGB, already oriented, no EXIF.
    pub fn asset_proxy(&self, id: &AssetId) -> PathBuf {
        self.proxies().join(format!("{}_1600.jpg", id.0))
    }
    /// ≤256 px long edge thumbnail.
    pub fn asset_thumb(&self, id: &AssetId) -> PathBuf {
        self.proxies().join(format!("{}_256.jpg", id.0))
    }
    /// Where the photo's faces are (`detect::faces_of_asset`), JSON.
    pub fn asset_faces(&self, id: &AssetId) -> PathBuf {
        self.proxies().join(format!("{}_faces1.json", id.0))
    }
}

/// Pixels handed back by a platform decoder.
#[derive(Clone, Debug)]
pub struct DecodedImage {
    pub width: u32,
    pub height: u32,
    /// Straight (non-premultiplied) RGBA8, row-major, no padding.
    pub rgba: Vec<u8>,
    /// Embedded profile, if the platform did not already convert to sRGB.
    pub icc: Option<Vec<u8>>,
    /// True when the platform already converted to sRGB (then `icc` is ignored).
    pub already_srgb: bool,
    /// True when the platform already applied orientation (HEIC irot/imir, EXIF).
    pub already_oriented: bool,
}

/// HEIC/HEIF decoding is delegated to the OS (Android `ImageDecoder`, macOS
/// ImageIO), so the core never cross-compiles libheif.
pub trait HeifDecoder: Send + Sync {
    /// Decode `path`, downscaling so the long edge is at most `max_long_edge`
    /// when given (never upscaling).
    fn decode(&self, path: &Path, max_long_edge: Option<u32>) -> Result<DecodedImage>;
}

/// Publishing finished slides to the device (gallery, share sheet).
/// Implemented by the app shell; the core only produces files.
pub trait MediaSink: Send + Sync {
    /// Save in order; returns platform identifiers (content URIs on Android).
    fn save_to_gallery(&self, files: &[PathBuf]) -> Result<Vec<String>>;
    /// Share all files in order in one intent.
    fn share(&self, files: &[PathBuf]) -> Result<()>;
}

pub trait Clock: Send + Sync {
    fn now_ms(&self) -> u64;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }
}

/// Source of decoded, oriented, sRGB pixels for an asset, at least as large as
/// asked (or the original size if smaller). The export renderer depends only
/// on this, so it can be tested with an in-memory provider.
#[cfg(feature = "engine")]
pub trait ImageProvider: Send + Sync {
    fn image_for(&self, asset: &AssetId, min_width: u32, min_height: u32) -> Result<Arc<image::RgbaImage>>;
}

#[cfg(not(feature = "engine"))]
#[allow(dead_code)]
type _Unused = Arc<()>;
