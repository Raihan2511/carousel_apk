//! DecodeCache budget enforcement and the AssetImages provider (lane A2).
#![cfg(feature = "engine")]

use std::path::Path;
use std::sync::Arc;

use carousel_core::Error;
use carousel_core::cache::{AssetImages, DecodeCache};
use carousel_core::geometry::required_decode_size;
use carousel_core::import::Importer;
use carousel_core::model::{AssetId, CropRect, Transform};
use carousel_core::platform::{AppDirs, ImageProvider};
use image::{Rgb, RgbImage, RgbaImage};

fn asset(n: u32) -> AssetId {
    AssetId(format!("{n:064x}"))
}

fn img(w: u32, h: u32) -> Arc<RgbaImage> {
    Arc::new(RgbaImage::new(w, h))
}

/// Deterministic xorshift so the "random" sequence is reproducible.
struct Rng(u64);
impl Rng {
    fn next(&mut self, below: u32) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % u64::from(below)) as u32
    }
}

#[test]
fn budget_is_never_exceeded_under_random_inserts() {
    for seed in [1u64, 7, 0xDEAD_BEEF, 42_424_242] {
        let budget = 1_000_000;
        let cache = DecodeCache::new(budget);
        let mut rng = Rng(seed);
        let mut largest_cached = 0;
        for _ in 0..2_000 {
            let (w, h) = (1 + rng.next(420), 1 + rng.next(420));
            let a = asset(rng.next(12));
            match rng.next(4) {
                0 => {
                    let _ = cache.get(&a, w, h);
                }
                _ => {
                    let image = img(w, h);
                    let bytes = DecodeCache::image_bytes(&image);
                    let before = cache.used_bytes();
                    let back = cache.insert(a.clone(), image.clone(), false);
                    assert!(Arc::ptr_eq(&back, &image));
                    if bytes > budget {
                        assert_eq!(cache.used_bytes(), before, "oversized item must not be cached");
                    } else {
                        largest_cached = largest_cached.max(bytes);
                        assert!(cache.get(&a, w, h).is_some(), "just-inserted item is cached");
                    }
                }
            }
            assert!(cache.used_bytes() <= budget, "used {} > budget {budget}", cache.used_bytes());
            assert!(cache.peak_bytes() <= budget);
            assert!(cache.peak_bytes() >= cache.used_bytes());
        }
        assert!(cache.peak_bytes() >= largest_cached);
        assert!(cache.peak_bytes() > budget / 2, "the sequence should have filled the cache");
    }
}

#[test]
fn oversized_item_is_returned_but_not_cached() {
    let cache = DecodeCache::new(100 * 100 * 4);
    cache.insert(asset(1), img(50, 50), false);
    let used = cache.used_bytes();
    let big = img(101, 100);
    let back = cache.insert(asset(2), big.clone(), true);
    assert!(Arc::ptr_eq(&back, &big));
    assert_eq!(cache.used_bytes(), used, "existing entries are not evicted for it either");
    assert!(cache.get(&asset(2), 1, 1).is_none());
    assert!(cache.get(&asset(1), 50, 50).is_some());
}

#[test]
fn evicts_least_recently_used_first_and_tracks_peak() {
    let one = 10 * 10 * 4;
    let cache = DecodeCache::new(3 * one);
    cache.insert(asset(1), img(10, 10), false);
    cache.insert(asset(2), img(10, 10), false);
    cache.insert(asset(3), img(10, 10), false);
    assert_eq!(cache.used_bytes(), 3 * one);
    assert!(cache.get(&asset(1), 10, 10).is_some()); // 1 is now the most recent
    cache.insert(asset(4), img(10, 10), false);
    assert!(cache.get(&asset(2), 10, 10).is_none(), "2 was least recently used");
    assert!(cache.get(&asset(1), 10, 10).is_some());
    assert!(cache.get(&asset(3), 10, 10).is_some());
    assert_eq!(cache.peak_bytes(), 3 * one);
    cache.clear();
    assert_eq!(cache.used_bytes(), 0);
    assert_eq!(cache.peak_bytes(), 3 * one, "peak is a high-water mark");
}

#[test]
fn get_returns_smallest_sufficient_or_full_size() {
    let cache = DecodeCache::new(10_000_000);
    cache.insert(asset(1), img(400, 300), false);
    cache.insert(asset(1), img(800, 600), false);
    assert_eq!(cache.get(&asset(1), 300, 1).unwrap().dimensions(), (400, 300));
    assert_eq!(cache.get(&asset(1), 401, 1).unwrap().dimensions(), (800, 600));
    assert!(cache.get(&asset(1), 801, 1).is_none());
    // A full-size decode satisfies any request: there is nothing bigger.
    cache.insert(asset(2), img(640, 480), true);
    assert_eq!(cache.get(&asset(2), 5000, 5000).unwrap().dimensions(), (640, 480));
    assert!(cache.get(&asset(3), 1, 1).is_none());
}

// ---- AssetImages ------------------------------------------------------------

fn jpeg_with_orientation_6(img: &RgbImage) -> Vec<u8> {
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)
        .encode(img.as_raw(), img.width(), img.height(), image::ExtendedColorType::Rgb8)
        .unwrap();
    let mut app1 = b"Exif\0\0MM\0\x2A\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0".to_vec();
    let len = u16::try_from(app1.len() + 2).unwrap().to_be_bytes();
    let mut seg = vec![0xFF, 0xE1, len[0], len[1]];
    seg.append(&mut app1);
    [&out[..2], &seg, &out[2..]].concat()
}

fn provider(root: &Path, budget: usize) -> AssetImages {
    let dirs = AppDirs { data: root.join("data"), cache: root.join("cache") };
    AssetImages::new(Arc::new(Importer::new(dirs, None)), budget)
}

#[test]
fn image_for_decodes_at_requested_size_oriented_and_caches() {
    let tmp = tempfile::tempdir().unwrap();
    let images = provider(tmp.path(), 64 * 1024 * 1024);
    // Stored 2400×1600 landscape, orientation 6 → displayed 1600×2400 portrait.
    let stored = RgbImage::from_fn(2400, 1600, |x, _| if x < 1200 { Rgb([250, 0, 0]) } else { Rgb([0, 0, 250]) });
    let src = tmp.path().join("in.jpg");
    std::fs::write(&src, jpeg_with_orientation_6(&stored)).unwrap();
    let a = images.importer.import_file(&src).unwrap();
    assert_eq!((a.width, a.height), (1600, 2400));

    // What the exporter asks for a 400×600 layer, full crop.
    let t =
        Transform { cx: 0.0, cy: 0.0, width: 400.0, height: 600.0, rotation_deg: 0.0, flip_x: false, flip_y: false };
    let (w, h) = required_decode_size(&t, &CropRect::FULL, a.width, a.height);
    let small = images.image_for(&a.asset, w, h).unwrap();
    assert_eq!(small.dimensions(), (400, 600), "exactly the requested size");
    // Orientation 6 turns stored-left (red) into displayed-top.
    let top = small.get_pixel(200, 50).0;
    let bottom = small.get_pixel(200, 550).0;
    assert!(top[0] > 200 && top[2] < 50, "top {top:?}");
    assert!(bottom[2] > 200 && bottom[0] < 50, "bottom {bottom:?}");
    assert_eq!(images.cache.used_bytes(), 400 * 600 * 4);

    // Smaller requests reuse it; nothing new is decoded.
    let again = images.image_for(&a.asset, 100, 100).unwrap();
    assert!(Arc::ptr_eq(&small, &again));

    // Larger than the original: the original size, once.
    let full = images.image_for(&a.asset, 5000, 5000).unwrap();
    assert_eq!(full.dimensions(), (1600, 2400));
    let full_again = images.image_for(&a.asset, 1601, 1).unwrap();
    assert!(Arc::ptr_eq(&full, &full_again));
    assert!(images.cache.peak_bytes() <= images.cache.budget_bytes());
}

#[test]
fn image_for_unknown_asset_is_missing() {
    let tmp = tempfile::tempdir().unwrap();
    let images = provider(tmp.path(), 1024);
    let err = images.image_for(&asset(9), 10, 10).unwrap_err();
    assert!(matches!(err, Error::MissingAsset(ref id) if *id == asset(9).0), "{err}");
}

#[test]
fn image_for_respects_a_tiny_budget() {
    let tmp = tempfile::tempdir().unwrap();
    let images = provider(tmp.path(), 1000);
    let src = tmp.path().join("in.jpg");
    std::fs::write(&src, jpeg_with_orientation_6(&RgbImage::from_pixel(200, 100, Rgb([9, 9, 9])))).unwrap();
    let a = images.importer.import_file(&src).unwrap();
    let got = images.image_for(&a.asset, 100, 200).unwrap();
    assert_eq!(got.dimensions(), (100, 200));
    assert_eq!(images.cache.used_bytes(), 0, "too big for the budget: served, not cached");
}
