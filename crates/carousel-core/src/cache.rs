//! LANE A2. Byte-budgeted LRU of decoded images, and the ImageProvider the
//! exporter uses on device.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::error::Result;
use crate::import::{Fit, Importer};
use crate::model::AssetId;
use crate::platform::ImageProvider;

/// Default budget on Android (plan §3, checked by P0-5).
pub const ANDROID_BUDGET_BYTES: usize = 128 * 1024 * 1024;
/// Default budget on macOS.
pub const DESKTOP_BUDGET_BYTES: usize = 512 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Key {
    asset: AssetId,
    width: u32,
    height: u32,
}

struct Entry {
    image: Arc<image::RgbaImage>,
    bytes: usize,
    /// The whole oriented original: satisfies any request, however large.
    full_size: bool,
    last_used: u64,
}

#[derive(Default)]
struct Inner {
    entries: HashMap<Key, Entry>,
    used: usize,
    peak: usize,
    /// Monotonic use counter; the smallest `last_used` is evicted first.
    tick: u64,
}

/// LRU keyed by (asset, decoded size); evicts by bytes, never exceeds budget.
///
/// The budget counts what the cache holds. An evicted image stays alive while
/// a caller still holds its `Arc`, which is why export keeps only one slide's
/// layers at a time.
pub struct DecodeCache {
    budget: usize,
    inner: Mutex<Inner>,
}

impl DecodeCache {
    pub fn new(budget_bytes: usize) -> Self {
        Self { budget: budget_bytes, inner: Mutex::new(Inner::default()) }
    }
    pub fn budget_bytes(&self) -> usize {
        self.budget
    }
    pub fn used_bytes(&self) -> usize {
        self.lock().used
    }
    /// High-water mark since creation (P0-5 reports this).
    pub fn peak_bytes(&self) -> usize {
        self.lock().peak
    }

    /// Bytes an RGBA8 image is charged against the budget.
    pub fn image_bytes(image: &image::RgbaImage) -> usize {
        image.width() as usize * image.height() as usize * 4
    }

    pub fn len(&self) -> usize {
        self.lock().entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn clear(&self) {
        let mut inner = self.lock();
        inner.entries.clear();
        inner.used = 0;
    }

    /// Smallest cached decode of `asset` that is at least `min_width` ×
    /// `min_height`, or its full-size decode if the original is smaller.
    pub fn get(&self, asset: &AssetId, min_width: u32, min_height: u32) -> Option<Arc<image::RgbaImage>> {
        let mut inner = self.lock();
        inner.tick += 1;
        let tick = inner.tick;
        let entry = inner
            .entries
            .iter_mut()
            .filter(|(k, e)| &k.asset == asset && (e.full_size || (k.width >= min_width && k.height >= min_height)))
            .min_by_key(|(k, _)| u64::from(k.width) * u64::from(k.height))
            .map(|(_, e)| e)?;
        entry.last_used = tick;
        Some(Arc::clone(&entry.image))
    }

    /// Cache `image` for `asset`, evicting least-recently-used entries until it
    /// fits. An image larger than the whole budget is handed back uncached.
    /// `full_size` marks the decode of the whole oriented original.
    pub fn insert(&self, asset: AssetId, image: Arc<image::RgbaImage>, full_size: bool) -> Arc<image::RgbaImage> {
        let bytes = Self::image_bytes(&image);
        if bytes > self.budget {
            return image;
        }
        let key = Key { asset, width: image.width(), height: image.height() };
        let mut inner = self.lock();
        if let Some(old) = inner.entries.remove(&key) {
            inner.used -= old.bytes;
        }
        while inner.used + bytes > self.budget {
            let Some(lru) = inner.entries.iter().min_by_key(|(_, e)| e.last_used).map(|(k, _)| k.clone()) else {
                break;
            };
            if let Some(evicted) = inner.entries.remove(&lru) {
                inner.used -= evicted.bytes;
            }
        }
        inner.tick += 1;
        let last_used = inner.tick;
        inner.used += bytes;
        inner.peak = inner.peak.max(inner.used);
        inner.entries.insert(key, Entry { image: Arc::clone(&image), bytes, full_size, last_used });
        image
    }

    /// The cache's invariants hold between statements, so a panic elsewhere
    /// while the lock was held cannot leave it inconsistent.
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Decodes originals from `AppDirs::asset_original` at the requested size
/// (JPEG DCT scaling where possible), oriented and sRGB, through the cache.
pub struct AssetImages {
    pub importer: Arc<Importer>,
    pub cache: DecodeCache,
}

impl AssetImages {
    pub fn new(importer: Arc<Importer>, budget_bytes: usize) -> Self {
        Self { importer, cache: DecodeCache::new(budget_bytes) }
    }
}

impl ImageProvider for AssetImages {
    /// Returns a decode at least `min_width` × `min_height` (aspect kept,
    /// never above the oriented original). Callers that pass
    /// `geometry::required_decode_size` get exactly that size.
    fn image_for(&self, asset: &AssetId, min_width: u32, min_height: u32) -> Result<Arc<image::RgbaImage>> {
        if let Some(hit) = self.cache.get(asset, min_width, min_height) {
            return Ok(hit);
        }
        let decoded = self.importer.decode_original(asset, Fit::AtLeast(min_width, min_height))?;
        let full_size = decoded.image.dimensions() == (decoded.full_width, decoded.full_height);
        log::debug!(
            target: "CarouselStudio",
            "decode {} {}x{} decode={}",
            asset.0,
            decoded.image.width(),
            decoded.image.height(),
            decoded.decode_ms
        );
        Ok(self.cache.insert(asset.clone(), Arc::new(decoded.image), full_size))
    }
}
