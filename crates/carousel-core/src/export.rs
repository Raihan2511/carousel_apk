//! LANE A1. One slide at a time → JPEG q92, embedded sRGB ICC, no EXIF.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use image::ImageEncoder;
use image::codecs::jpeg::JpegEncoder;

use crate::error::{Error, Result};
use crate::model::Project;
use crate::platform::ImageProvider;
use crate::render;
use crate::text::FontSet;

/// Instagram re-encodes anyway; 92 keeps seams and gradients clean.
pub const JPEG_QUALITY: u8 = 92;

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    /// In slide order: `<out_dir>/<prefix>_01.jpg` …
    pub files: Vec<PathBuf>,
    pub per_slide_ms: Vec<u64>,
    pub total_ms: u64,
    /// Size of every slide, in pixels.
    pub width: u32,
    pub height: u32,
    /// Size of each file on disk, in slide order.
    pub file_bytes: Vec<u64>,
    pub jpeg_quality: u8,
}

/// Exports every slide in order. Only one slide pixmap is alive at a time.
pub fn export_slides(
    project: &Project,
    images: &dyn ImageProvider,
    fonts: &FontSet,
    out_dir: &Path,
    file_prefix: &str,
) -> Result<ExportReport> {
    let started = Instant::now();
    fs::create_dir_all(out_dir)?;
    let mut files = Vec::with_capacity(project.slide_count as usize);
    let mut per_slide_ms = Vec::with_capacity(project.slide_count as usize);
    let mut file_bytes = Vec::with_capacity(project.slide_count as usize);
    let base_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    for index in 0..project.slide_count {
        let slide_started = Instant::now();
        let path = out_dir.join(format!("{file_prefix}_{:02}.jpg", index + 1));
        let pixmap = render::render_slide(project, index, images, fonts)?;
        let rgb = to_rgb(&pixmap);
        drop(pixmap);
        let bytes = write_jpeg(&path, &rgb, &ordering_exif(base_secs + index as u64))?;
        let ms = slide_started.elapsed().as_millis() as u64;
        log::info!(target: "CarouselStudio", "export slide={} ms={}", index + 1, ms);
        files.push(path);
        per_slide_ms.push(ms);
        file_bytes.push(bytes);
    }
    let (width, height) = project.aspect.slide_size();
    Ok(ExportReport {
        files,
        per_slide_ms,
        total_ms: started.elapsed().as_millis() as u64,
        width,
        height,
        file_bytes,
        jpeg_quality: JPEG_QUALITY,
    })
}

/// Demultiplies and drops alpha: JPEG has none.
fn to_rgb(pixmap: &tiny_skia::Pixmap) -> image::RgbImage {
    let mut rgb = image::RgbImage::new(pixmap.width(), pixmap.height());
    for (dst, src) in rgb.pixels_mut().zip(pixmap.pixels()) {
        let c = src.demultiply();
        *dst = image::Rgb([c.red(), c.green(), c.blue()]);
    }
    rgb
}

/// JFIF + APP2 ICC_PROFILE (sRGB) + a minimal APP1 carrying only a capture
/// time. Nothing from the source photos is ever written (no GPS, no camera).
/// Returns the number of bytes written.
fn write_jpeg(path: &Path, rgb: &image::RgbImage, exif: &[u8]) -> Result<u64> {
    let mut bytes = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut bytes, JPEG_QUALITY);
    encoder.set_icc_profile(crate::color::srgb_icc_profile().to_vec()).map_err(|e| Error::Encode(e.to_string()))?;
    encoder.set_exif_metadata(exif.to_vec()).map_err(|e| Error::Encode(e.to_string()))?;
    encoder
        .write_image(rgb.as_raw(), rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8)
        .map_err(|e| Error::Encode(e.to_string()))?;
    fs::write(path, &bytes)?;
    Ok(bytes.len() as u64)
}

/// TIFF/EXIF bytes holding exactly two tags: DateTimeOriginal (UTC) and
/// OffsetTimeOriginal "+00:00". Android's media scanner ignores an app-set
/// DATE_TAKEN and reads it from EXIF, so without this the gallery cannot
/// order the slides (all are written within one second). Slide i gets
/// `base + i` seconds. Verified on the API 37 emulator (Phase 0).
pub fn ordering_exif(unix_secs: u64) -> Vec<u8> {
    let (y, mo, d, h, mi, s) = utc_civil(unix_secs);
    let dt = format!("{y:04}:{mo:02}:{d:02} {h:02}:{mi:02}:{s:02}\0");
    debug_assert_eq!(dt.len(), 20);
    let mut b: Vec<u8> = Vec::with_capacity(83);
    let u16le = |b: &mut Vec<u8>, v: u16| b.extend_from_slice(&v.to_le_bytes());
    let u32le = |b: &mut Vec<u8>, v: u32| b.extend_from_slice(&v.to_le_bytes());
    b.extend_from_slice(b"II");
    u16le(&mut b, 42);
    u32le(&mut b, 8); // IFD0 offset
    // IFD0 @8: 1 entry, ExifIFDPointer -> 26
    u16le(&mut b, 1);
    u16le(&mut b, 0x8769);
    u16le(&mut b, 4); // LONG
    u32le(&mut b, 1);
    u32le(&mut b, 26);
    u32le(&mut b, 0); // no next IFD
    // Exif IFD @26: 2 entries; data starts @56
    u16le(&mut b, 2);
    u16le(&mut b, 0x9003); // DateTimeOriginal
    u16le(&mut b, 2); // ASCII
    u32le(&mut b, 20);
    u32le(&mut b, 56);
    u16le(&mut b, 0x9011); // OffsetTimeOriginal
    u16le(&mut b, 2);
    u32le(&mut b, 7);
    u32le(&mut b, 76);
    u32le(&mut b, 0);
    b.extend_from_slice(dt.as_bytes()); // @56
    b.extend_from_slice(b"+00:00\0"); // @76
    b
}

/// Seconds since the Unix epoch -> UTC (year, month, day, hour, min, sec).
/// Howard Hinnant's civil-from-days; no time-zone database needed.
fn utc_civil(secs: u64) -> (i64, u32, u32, u32, u32, u32) {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (y, m, d, (rem / 3600) as u32, (rem % 3600 / 60) as u32, (rem % 60) as u32)
}

#[cfg(test)]
mod exif_tests {
    use super::*;

    #[test]
    fn civil_dates() {
        assert_eq!(utc_civil(0), (1970, 1, 1, 0, 0, 0));
        assert_eq!(utc_civil(951_782_400), (2000, 2, 29, 0, 0, 0)); // leap day
        assert_eq!(utc_civil(1_797_780_678), (2026, 12, 20, 15, 31, 18));
    }

    #[test]
    fn ordering_exif_is_minimal_and_parses() {
        let raw = ordering_exif(1_797_780_678);
        assert_eq!(raw.len(), 83);
        let exif = exif::Reader::new().read_raw(raw).expect("valid TIFF");
        let tags: Vec<_> = exif.fields().map(|f| f.tag).collect();
        assert_eq!(tags, vec![exif::Tag::DateTimeOriginal, exif::Tag::OffsetTimeOriginal]);
        let dt = exif.get_field(exif::Tag::DateTimeOriginal, exif::In::PRIMARY).unwrap();
        assert_eq!(dt.display_value().to_string(), "2026-12-20 15:31:18");
    }
}
