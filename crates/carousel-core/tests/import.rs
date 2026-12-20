//! Import pipeline (lane A2): sniffing, dedup, proxies without EXIF, all 8
//! EXIF orientations, PNG, embedded ICC, and HEIF through a fake platform decoder.
//! Every image here is synthetic and generated at runtime.
#![cfg(feature = "engine")]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use carousel_core::Error;
use carousel_core::import::{Importer, SourceFormat, sniff};
use carousel_core::platform::{AppDirs, DecodedImage, HeifDecoder};
use image::{Rgb, RgbImage, Rgba, RgbaImage};

static P3_ICC: &[u8] = include_bytes!("data/DisplayP3-v2-micro.icc");

fn app_dirs(root: &Path) -> AppDirs {
    AppDirs { data: root.join("data"), cache: root.join("cache") }
}

fn jpeg(img: &RgbImage) -> Vec<u8> {
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 95)
        .encode(img.as_raw(), img.width(), img.height(), image::ExtendedColorType::Rgb8)
        .unwrap();
    out
}

fn png(img: &RgbaImage) -> Vec<u8> {
    let mut out = Vec::new();
    img.write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
    out
}

/// Insert `segment` (marker + payload) right after SOI.
fn insert_segment(jpeg: &[u8], marker: u8, payload: &[u8]) -> Vec<u8> {
    let len = u16::try_from(payload.len() + 2).unwrap();
    let mut out = jpeg[..2].to_vec();
    out.extend_from_slice(&[0xFF, marker]);
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(payload);
    out.extend_from_slice(&jpeg[2..]);
    out
}

/// Hand-built APP1: "Exif\0\0" + big-endian TIFF with one IFD0 entry,
/// Orientation (0x0112, SHORT, count 1).
fn with_orientation(jpeg: &[u8], orientation: u16) -> Vec<u8> {
    let mut app1 = b"Exif\0\0".to_vec();
    app1.extend_from_slice(b"MM\0\x2A");
    app1.extend_from_slice(&8u32.to_be_bytes()); // IFD0 offset
    app1.extend_from_slice(&1u16.to_be_bytes()); // entry count
    app1.extend_from_slice(&0x0112u16.to_be_bytes());
    app1.extend_from_slice(&3u16.to_be_bytes()); // SHORT
    app1.extend_from_slice(&1u32.to_be_bytes());
    app1.extend_from_slice(&orientation.to_be_bytes());
    app1.extend_from_slice(&[0, 0]); // value padding
    app1.extend_from_slice(&0u32.to_be_bytes()); // no next IFD
    insert_segment(jpeg, 0xE1, &app1)
}

/// APP2 ICC_PROFILE, one chunk.
fn with_icc(jpeg: &[u8], icc: &[u8]) -> Vec<u8> {
    let mut app2 = b"ICC_PROFILE\0".to_vec();
    app2.extend_from_slice(&[1, 1]);
    app2.extend_from_slice(icc);
    insert_segment(jpeg, 0xE2, &app2)
}

/// Marker bytes of every segment before the scan data.
fn jpeg_markers(bytes: &[u8]) -> Vec<u8> {
    assert_eq!(&bytes[..2], &[0xFF, 0xD8]);
    let mut markers = Vec::new();
    let mut at = 2;
    while at + 4 <= bytes.len() {
        assert_eq!(bytes[at], 0xFF, "segment at {at}");
        let marker = bytes[at + 1];
        markers.push(marker);
        if marker == 0xDA {
            break;
        }
        at += 2 + usize::from(u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]));
    }
    markers
}

fn write(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let p = dir.join(name);
    std::fs::write(&p, bytes).unwrap();
    p
}

fn close(a: [u8; 3], b: [u8; 3], tol: u8) -> bool {
    a.iter().zip(&b).all(|(x, y)| x.abs_diff(*y) <= tol)
}

fn rgb_at(img: &RgbImage, x: u32, y: u32) -> [u8; 3] {
    img.get_pixel(x, y).0
}

// ---- sniffing ---------------------------------------------------------------

/// ftyp box with `major` and `compatible` brands.
fn ftyp(major: &[u8; 4], compatible: &[&[u8; 4]]) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&u32::try_from(16 + 4 * compatible.len()).unwrap().to_be_bytes());
    b.extend_from_slice(b"ftyp");
    b.extend_from_slice(major);
    b.extend_from_slice(&[0, 0, 0, 0]);
    for c in compatible {
        b.extend_from_slice(*c);
    }
    b
}

#[test]
fn sniff_recognises_every_format_by_bytes() {
    let rgb = RgbImage::from_pixel(8, 8, Rgb([10, 20, 30]));
    assert_eq!(sniff(&jpeg(&rgb)), Some(SourceFormat::Jpeg));
    assert_eq!(sniff(&png(&RgbaImage::new(4, 4))), Some(SourceFormat::Png));

    let mut webp = Vec::new();
    image::codecs::webp::WebPEncoder::new_lossless(&mut webp)
        .encode(&[1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 1, 1, 1, 255], 2, 2, image::ExtendedColorType::Rgba8)
        .unwrap();
    assert_eq!(sniff(&webp), Some(SourceFormat::Webp));

    for (major, compat) in [
        (b"heic", vec![b"mif1"]),
        (b"heix", vec![]),
        (b"mif1", vec![b"heic"]),
        (b"msf1", vec![b"hevc"]),
        (b"hevc", vec![]),
    ] {
        assert_eq!(sniff(&ftyp(major, &compat)), Some(SourceFormat::Heif), "{:?}", std::str::from_utf8(major));
    }
    // AVIF shares the container but is not HEIF for us.
    assert_eq!(sniff(&ftyp(b"avif", &[b"mif1", b"miaf"])), None);
    assert_eq!(sniff(&ftyp(b"mif1", &[b"avif"])), None);
    // An MP4 is ftyp too.
    assert_eq!(sniff(&ftyp(b"isom", &[b"mp41"])), None);
    assert_eq!(sniff(b"RIFF\0\0\0\0WAVEfmt "), None);
    assert_eq!(sniff(b"GIF89a"), None);
    assert_eq!(sniff(&[]), None);
    // The extension never matters.
    assert_eq!(sniff(&[0x89, b'P', b'N', b'G']), None, "a truncated signature is not a PNG");
}

// ---- JPEG -------------------------------------------------------------------

#[test]
fn jpeg_import_scales_proxy_strips_exif_and_dedups() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let importer = Importer::new(dirs.clone(), None);

    let img = RgbImage::from_fn(3200, 2000, |x, y| Rgb([(x / 13) as u8, (y / 8) as u8, 128]));
    let bytes = with_orientation(&jpeg(&img), 1);
    let src = write(&tmp.path().join("in"), "photo.bin", &bytes);

    let a = importer.import_file(&src).unwrap();
    assert_eq!(a.format, SourceFormat::Jpeg);
    assert!(!a.deduplicated);
    assert_eq!((a.width, a.height), (3200, 2000));
    assert_eq!(a.asset.0, blake3::hash(&bytes).to_hex().to_string());
    assert_eq!(std::fs::read(dirs.asset_original(&a.asset)).unwrap(), bytes, "original is a byte copy");
    assert_eq!(a.proxy_path, dirs.asset_proxy(&a.asset));

    let proxy_bytes = std::fs::read(&a.proxy_path).unwrap();
    let proxy = image::load_from_memory(&proxy_bytes).unwrap();
    assert_eq!((proxy.width(), proxy.height()), (1600, 1000));
    let markers = jpeg_markers(&proxy_bytes);
    assert!(!markers.contains(&0xE1), "proxy must carry no APP1/EXIF: {markers:x?}");
    let thumb_bytes = std::fs::read(&a.thumb_path).unwrap();
    let thumb = image::load_from_memory(&thumb_bytes).unwrap();
    assert_eq!((thumb.width(), thumb.height()), (256, 160));
    assert!(!jpeg_markers(&thumb_bytes).contains(&0xE1));
    // Content survives the scaled decode: left edge dark, right edge bright red.
    let p = proxy.to_rgb8();
    assert!(rgb_at(&p, 2, 500)[0] < 20 && rgb_at(&p, 1597, 500)[0] > 220);

    // Same bytes again, days later: nothing re-done, but the GC grace period restarts.
    let orig = dirs.asset_original(&a.asset);
    let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3 * 24 * 3600);
    std::fs::File::options().write(true).open(&orig).unwrap().set_modified(long_ago).unwrap();
    let b = importer.import_file(&src).unwrap();
    assert!(b.deduplicated);
    assert_eq!(b.asset, a.asset);
    assert_eq!((b.width, b.height), (3200, 2000));
    assert_eq!(b.decode_ms, 0);
    assert!(std::fs::metadata(&orig).unwrap().modified().unwrap() > long_ago + std::time::Duration::from_secs(3600));
    assert_eq!(std::fs::read(&orig).unwrap(), bytes, "touching must not change the original");

    // The OS cleared the cache: a repeat import rebuilds proxy and thumb.
    std::fs::remove_dir_all(dirs.proxies()).unwrap();
    let c = importer.import_file(&src).unwrap();
    assert!(c.deduplicated);
    assert!(c.proxy_path.is_file() && c.thumb_path.is_file());
    let entries: Vec<_> = std::fs::read_dir(dirs.assets()).unwrap().collect();
    assert_eq!(entries.len(), 1, "one original, no temp files");
}

#[test]
fn small_jpeg_is_not_upscaled() {
    let tmp = tempfile::tempdir().unwrap();
    let importer = Importer::new(app_dirs(tmp.path()), None);
    let src = write(tmp.path(), "a", &jpeg(&RgbImage::from_pixel(900, 700, Rgb([90, 90, 90]))));
    let a = importer.import_file(&src).unwrap();
    let proxy = image::open(&a.proxy_path).unwrap();
    assert_eq!((proxy.width(), proxy.height()), (900, 700));
}

/// Upright reference: red | green over blue | white.
fn upright(w: u32, h: u32) -> RgbImage {
    RgbImage::from_fn(w, h, |x, y| match (x < w / 2, y < h / 2) {
        (true, true) => Rgb([255, 0, 0]),
        (false, true) => Rgb([0, 255, 0]),
        (true, false) => Rgb([0, 0, 255]),
        (false, false) => Rgb([255, 255, 255]),
    })
}

/// The stored pixels a camera would write for `upright` under `orientation`:
/// stored (x, y) is displayed at `display(x, y)` (EXIF 2.32, Orientation).
fn stored_for(up: &RgbImage, orientation: u16) -> RgbImage {
    let (w, h) = up.dimensions();
    let (sw, sh) = if orientation >= 5 { (h, w) } else { (w, h) };
    RgbImage::from_fn(sw, sh, |x, y| {
        let (dx, dy) = match orientation {
            1 => (x, y),
            2 => (sw - 1 - x, y),
            3 => (sw - 1 - x, sh - 1 - y),
            4 => (x, sh - 1 - y),
            5 => (y, x),
            6 => (sh - 1 - y, x),
            7 => (sh - 1 - y, sw - 1 - x),
            8 => (y, sw - 1 - x),
            _ => unreachable!(),
        };
        *up.get_pixel(dx, dy)
    })
}

#[test]
fn all_eight_exif_orientations_end_upright() {
    let tmp = tempfile::tempdir().unwrap();
    let importer = Importer::new(app_dirs(tmp.path()), None);
    let up = upright(64, 32);
    for o in 1..=8u16 {
        let bytes = with_orientation(&jpeg(&stored_for(&up, o)), o);
        assert_eq!(carousel_core::orient::read_orientation(&bytes), o);
        let src = write(tmp.path(), &format!("o{o}.jpg"), &bytes);
        let a = importer.import_file(&src).unwrap();
        assert_eq!((a.width, a.height), (64, 32), "orientation {o}: oriented size");
        let p = image::open(&a.proxy_path).unwrap().to_rgb8();
        assert_eq!(p.dimensions(), (64, 32), "orientation {o}: proxy size");
        for (x, y, want) in
            [(16, 8, [255, 0, 0]), (48, 8, [0, 255, 0]), (16, 24, [0, 0, 255]), (48, 24, [255, 255, 255])]
        {
            let got = rgb_at(&p, x, y);
            assert!(close(got, want, 40), "orientation {o}: ({x},{y}) = {got:?}, want {want:?}");
        }
        assert!(!jpeg_markers(&std::fs::read(&a.proxy_path).unwrap()).contains(&0xE1));
    }
}

#[test]
fn embedded_p3_profile_is_converted_to_srgb() {
    let tmp = tempfile::tempdir().unwrap();
    let importer = Importer::new(app_dirs(tmp.path()), None);
    let plain = jpeg(&RgbImage::from_pixel(64, 64, Rgb([200, 100, 50])));
    let a = importer.import_file(&write(tmp.path(), "srgb.jpg", &plain)).unwrap();
    let b = importer.import_file(&write(tmp.path(), "p3.jpg", &with_icc(&plain, P3_ICC))).unwrap();
    let untagged = rgb_at(&image::open(&a.proxy_path).unwrap().to_rgb8(), 32, 32);
    let p3 = rgb_at(&image::open(&b.proxy_path).unwrap().to_rgb8(), 32, 32);
    assert!(close(untagged, [200, 100, 50], 3), "untagged is sRGB as-is: {untagged:?}");
    // Reference sRGB for P3 (200,100,50) is about (215, 94, 38); see color.rs tests.
    assert!(p3[0] >= untagged[0] + 8 && p3[2] + 8 <= untagged[2], "P3 tag must widen: {p3:?} vs {untagged:?}");
}

// ---- PNG --------------------------------------------------------------------

#[test]
fn png_import_composites_alpha_over_white_in_proxy() {
    let tmp = tempfile::tempdir().unwrap();
    let importer = Importer::new(app_dirs(tmp.path()), None);
    let img = RgbaImage::from_fn(300, 200, |x, _| if x < 150 { Rgba([0, 0, 200, 255]) } else { Rgba([0, 0, 0, 0]) });
    let a = importer.import_file(&write(tmp.path(), "a.png", &png(&img))).unwrap();
    assert_eq!(a.format, SourceFormat::Png);
    assert_eq!((a.width, a.height), (300, 200));
    let p = image::open(&a.proxy_path).unwrap().to_rgb8();
    assert_eq!(p.dimensions(), (300, 200));
    assert!(close(rgb_at(&p, 50, 100), [0, 0, 200], 6));
    assert!(close(rgb_at(&p, 250, 100), [255, 255, 255], 3));
}

#[test]
fn unknown_bytes_are_rejected_and_nothing_is_stored() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let importer = Importer::new(dirs.clone(), None);
    let err = importer.import_file(&write(tmp.path(), "x.jpg", b"GIF89a not really")).unwrap_err();
    assert!(matches!(err, Error::UnsupportedFormat(_)), "{err}");
    // A JPEG signature over garbage fails in decode, before anything is stored.
    let err = importer.import_file(&write(tmp.path(), "y.jpg", &[0xFF, 0xD8, 0xFF, 0xE0, 0, 0])).unwrap_err();
    assert!(matches!(err, Error::Decode(_)), "{err}");
    assert!(!dirs.assets().exists() || std::fs::read_dir(dirs.assets()).unwrap().next().is_none());
}

// ---- HEIF via the platform trait -------------------------------------------

fn bx(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut b = u32::try_from(body.len() + 8).unwrap().to_be_bytes().to_vec();
    b.extend_from_slice(kind);
    b.extend_from_slice(body);
    b
}

/// A HEIF container with only the boxes the importer reads: primary item 1
/// with `ispe` `w`×`h` and `irot` `quarters` (anticlockwise). No image data:
/// the fake decoder supplies the pixels.
fn heif_file(w: u32, h: u32, quarters: u8) -> Vec<u8> {
    let mut ispe = vec![0, 0, 0, 0];
    ispe.extend_from_slice(&w.to_be_bytes());
    ispe.extend_from_slice(&h.to_be_bytes());
    let ipco = [bx(b"ispe", &ispe), bx(b"irot", &[quarters])].concat();
    // ipma v0, flags 0: one entry, item 1, two essential associations (1, 2).
    let ipma = [&[0u8, 0, 0, 0][..], &1u32.to_be_bytes(), &1u16.to_be_bytes(), &[2, 0x81, 0x82]].concat();
    let iprp = bx(b"iprp", &[bx(b"ipco", &ipco), bx(b"ipma", &ipma)].concat());
    let pitm = bx(b"pitm", &[0, 0, 0, 0, 0, 1]);
    let hdlr = bx(b"hdlr", &[&[0u8; 8][..], b"pict", &[0; 13]].concat());
    let meta = bx(b"meta", &[&[0u8, 0, 0, 0][..], &hdlr, &pitm, &iprp].concat());
    [ftyp(b"heic", &[b"mif1", b"heic"]), meta].concat()
}

/// Stands in for Android's ImageDecoder: a synthetic `w`×`h` (pre-rotation)
/// image whose stored top-left quadrant is red, rotated by the "platform"
/// when `orients` is true, scaled to `max_long_edge`.
struct FakeHeif {
    w: u32,
    h: u32,
    quarters: u8,
    orients: bool,
    calls: Mutex<Vec<Option<u32>>>,
}

impl HeifDecoder for FakeHeif {
    fn decode(&self, path: &Path, max_long_edge: Option<u32>) -> carousel_core::Result<DecodedImage> {
        assert!(path.is_file(), "the platform decoder gets a real file path");
        self.calls.lock().unwrap().push(max_long_edge);
        let s = max_long_edge.map_or(1.0, |l| (f64::from(l) / f64::from(self.w.max(self.h))).min(1.0));
        let (w, h) = ((f64::from(self.w) * s).round() as u32, (f64::from(self.h) * s).round() as u32);
        let mut img = RgbaImage::from_fn(w, h, |x, y| {
            if x < w / 2 && y < h / 2 { Rgba([255, 0, 0, 255]) } else { Rgba([0, 0, 255, 255]) }
        });
        if self.orients {
            for _ in 0..self.quarters {
                img = image::imageops::rotate270(&img);
            }
        }
        Ok(DecodedImage {
            width: img.width(),
            height: img.height(),
            rgba: img.into_raw(),
            icc: None,
            already_srgb: true,
            already_oriented: self.orients,
        })
    }
}

#[test]
fn heif_goes_through_platform_decoder_with_full_size_from_header() {
    for orients in [true, false] {
        let tmp = tempfile::tempdir().unwrap();
        let fake = Arc::new(FakeHeif { w: 4032, h: 3024, quarters: 1, orients, calls: Mutex::new(Vec::new()) });
        let importer = Importer::new(app_dirs(tmp.path()), Some(fake.clone()));
        let src = write(tmp.path(), "IMG_0001.HEIC", &heif_file(4032, 3024, 1));
        let a = importer.import_file(&src).unwrap();
        assert_eq!(a.format, SourceFormat::Heif);
        // irot 1 = 90° anticlockwise, so the displayed original is portrait.
        assert_eq!((a.width, a.height), (3024, 4032), "orients={orients}");
        assert_eq!(*fake.calls.lock().unwrap(), vec![Some(1600)], "decoded at proxy size, never full");
        let p = image::open(&a.proxy_path).unwrap().to_rgb8();
        assert_eq!(p.dimensions(), (1200, 1600));
        // Stored top-left ends bottom-left after a quarter turn anticlockwise.
        assert!(close(rgb_at(&p, 300, 1200), [255, 0, 0], 40), "orients={orients}: {:?}", rgb_at(&p, 300, 1200));
        assert!(close(rgb_at(&p, 300, 400), [0, 0, 255], 40), "orients={orients}");
    }
}

#[test]
fn heif_without_platform_decoder_is_unsupported() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = app_dirs(tmp.path());
    let importer = Importer::new(dirs.clone(), None);
    let err = importer.import_file(&write(tmp.path(), "a.heic", &heif_file(400, 300, 0))).unwrap_err();
    match err {
        Error::UnsupportedFormat(msg) => assert_eq!(msg, "heif: no platform decoder"),
        other => panic!("unexpected {other}"),
    }
    assert!(!dirs.assets().exists());
}
