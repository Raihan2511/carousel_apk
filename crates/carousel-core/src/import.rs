//! LANE A2. Import: sniff → decode (scaled) → orient → sRGB → store
//! original by BLAKE3 → write proxy (≤1600) and thumb (≤256). No EXIF out.
//!
//! The pixel pipeline here is shared with [`crate::cache::AssetImages`], so a
//! proxy and an export-size decode of the same asset go through the same
//! orientation and colour code.

use std::fs;
use std::io::{Cursor, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use image::{DynamicImage, ImageDecoder, RgbaImage};

use crate::color;
use crate::error::{Error, Result};
use crate::model::AssetId;
use crate::orient;
use crate::platform::{AppDirs, HeifDecoder};

/// Long edge of the preview proxy (`AppDirs::asset_proxy`).
pub const PROXY_LONG_EDGE: u32 = 1600;
/// Long edge of the thumbnail (`AppDirs::asset_thumb`).
pub const THUMB_LONG_EDGE: u32 = 256;
/// JPEG quality of proxies and thumbnails.
pub const PROXY_JPEG_QUALITY: u8 = 85;

const LOG_TARGET: &str = "CarouselStudio";

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SourceFormat {
    Jpeg,
    Png,
    Webp,
    Heif,
}

impl SourceFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            SourceFormat::Jpeg => "jpeg",
            SourceFormat::Png => "png",
            SourceFormat::Webp => "webp",
            SourceFormat::Heif => "heif",
        }
    }
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedAsset {
    pub asset: AssetId,
    pub format: SourceFormat,
    /// Oriented size of the original.
    pub width: u32,
    pub height: u32,
    pub proxy_path: std::path::PathBuf,
    pub thumb_path: std::path::PathBuf,
    /// True if this hash was already imported (no work done).
    pub deduplicated: bool,
    pub decode_ms: u64,
    pub total_ms: u64,
}

pub struct Importer {
    pub dirs: AppDirs,
    pub heif: Option<Arc<dyn HeifDecoder>>,
}

impl Importer {
    pub fn new(dirs: AppDirs, heif: Option<Arc<dyn HeifDecoder>>) -> Self {
        Self { dirs, heif }
    }

    /// Import one file. Callers import one at a time (bounded memory).
    ///
    /// The file is decoded before anything is stored, so a file that cannot
    /// be decoded never becomes an asset. A repeat import of the same bytes
    /// is `deduplicated` and only rebuilds the proxy or thumbnail if the OS
    /// cleared the cache.
    pub fn import_file(&self, path: &Path) -> Result<ImportedAsset> {
        let started = Instant::now();
        let bytes = fs::read(path)?;
        let format = sniff(&bytes).ok_or_else(|| Error::UnsupportedFormat("unrecognised file signature".into()))?;
        let asset = AssetId(blake3::hash(&bytes).to_hex().to_string());
        let original = self.dirs.asset_original(&asset);
        let proxy_path = self.dirs.asset_proxy(&asset);
        let thumb_path = self.dirs.asset_thumb(&asset);
        let deduplicated = original.is_file();

        let cached_size = if deduplicated && proxy_path.is_file() && thumb_path.is_file() {
            self.oriented_size(&bytes, format)?
        } else {
            None
        };
        let (width, height, decode_ms) = match cached_size {
            Some((w, h)) => (w, h, 0),
            None => {
                let decoded = self.decode(path, &bytes, format, Fit::LongEdge(PROXY_LONG_EDGE))?;
                write_proxies(&decoded.image, &proxy_path, &thumb_path)?;
                (decoded.full_width, decoded.full_height, decoded.decode_ms)
            }
        };
        if deduplicated {
            // Restart the GC grace period: this asset is about to be referenced
            // again, possibly before the next autosave records it.
            let touched = fs::File::options()
                .write(true)
                .open(&original)
                .and_then(|f| f.set_modified(std::time::SystemTime::now()));
            if let Err(e) = touched {
                log::warn!(target: LOG_TARGET, "import {}: could not refresh mtime: {e}", asset.0);
            }
        } else {
            write_atomic(&original, &bytes, true)?;
        }
        drop(bytes);

        let total_ms = started.elapsed().as_millis() as u64;
        log::info!(
            target: LOG_TARGET,
            "import {} {} {}x{} decode={} total={}{}",
            asset.0,
            format.as_str(),
            width,
            height,
            decode_ms,
            total_ms,
            if deduplicated { " dedup" } else { "" }
        );
        Ok(ImportedAsset { asset, format, width, height, proxy_path, thumb_path, deduplicated, decode_ms, total_ms })
    }

    /// Decode a stored original (`AppDirs::asset_original`) to fit `fit`.
    pub(crate) fn decode_original(&self, asset: &AssetId, fit: Fit) -> Result<Decoded> {
        let path = self.dirs.asset_original(asset);
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Error::MissingAsset(asset.0.clone())),
            Err(e) => return Err(e.into()),
        };
        let format = sniff(&bytes)
            .ok_or_else(|| Error::UnsupportedFormat(format!("asset {} has no known signature", asset.0)))?;
        self.decode(&path, &bytes, format, fit)
    }

    /// Oriented, sRGB pixels sized by `fit`, plus the oriented size of the original.
    /// `path` is only used by the platform HEIF decoder; `bytes` are its contents.
    fn decode(&self, path: &Path, bytes: &[u8], format: SourceFormat, fit: Fit) -> Result<Decoded> {
        match format {
            SourceFormat::Jpeg => decode_jpeg(bytes, fit),
            SourceFormat::Png | SourceFormat::Webp => decode_with_image(bytes, format, fit),
            SourceFormat::Heif => self.decode_heif(path, bytes, fit),
        }
    }

    /// Oriented original size from headers only. `None` when that needs a
    /// decode (a HEIF whose boxes we could not read).
    fn oriented_size(&self, bytes: &[u8], format: SourceFormat) -> Result<Option<(u32, u32)>> {
        let raw = match format {
            SourceFormat::Jpeg => {
                let mut dec = jpeg_decoder::Decoder::new(Cursor::new(bytes));
                dec.read_info().map_err(decode_err)?;
                let info = dec.info().ok_or_else(|| Error::Decode("jpeg: no frame header".into()))?;
                (u32::from(info.width), u32::from(info.height))
            }
            SourceFormat::Png => {
                image::codecs::png::PngDecoder::new(Cursor::new(bytes)).map_err(decode_err)?.dimensions()
            }
            SourceFormat::Webp => {
                image::codecs::webp::WebPDecoder::new(Cursor::new(bytes)).map_err(decode_err)?.dimensions()
            }
            SourceFormat::Heif => return Ok(heif_header(bytes).map(|h| h.oriented_size())),
        };
        Ok(Some(oriented(raw, orient::read_orientation(bytes))))
    }

    /// HEIF goes through the platform decoder. The oriented full size comes
    /// from the file's own `ispe` and `irot` boxes (a header read, no pixels),
    /// so we never decode at full resolution just to learn the size. If the
    /// boxes cannot be read, the decoded size stands in for it (logged).
    fn decode_heif(&self, path: &Path, bytes: &[u8], fit: Fit) -> Result<Decoded> {
        let heif = self.heif.as_ref().ok_or_else(|| Error::UnsupportedFormat("heif: no platform decoder".into()))?;
        let header = heif_header(bytes);
        let header_size = header.as_ref().map(HeifHeader::oriented_size);
        let max_long_edge = match (header_size, fit) {
            (Some((w, h)), _) => {
                let (tw, th) = fit.target(w, h);
                ((tw, th) != (w, h)).then_some(tw.max(th))
            }
            (None, Fit::LongEdge(l)) => Some(l),
            (None, Fit::AtLeast(..)) => None,
        };

        let started = Instant::now();
        let d = heif.decode(path, max_long_edge)?;
        let expected = d.width as usize * d.height as usize * 4;
        if d.width == 0 || d.height == 0 || d.rgba.len() != expected {
            return Err(Error::Decode(format!(
                "heif: platform returned {} bytes for {}x{}",
                d.rgba.len(),
                d.width,
                d.height
            )));
        }
        let (already_oriented, already_srgb, icc) = (d.already_oriented, d.already_srgb, d.icc);
        let mut img = RgbaImage::from_raw(d.width, d.height, d.rgba)
            .ok_or_else(|| Error::Decode("heif: bad pixel buffer".into()))?;
        if !already_oriented {
            match &header {
                Some(h) => img = h.apply_transforms(img),
                None => log::warn!(target: LOG_TARGET, "heif: no header, cannot apply irot/imir"),
            }
        }
        let (full_width, full_height) = header_size.unwrap_or_else(|| {
            log::warn!(target: LOG_TARGET, "heif: no ispe box, full size taken from the decode");
            img.dimensions()
        });
        let (tw, th) = fit.target(full_width, full_height);
        // Platform rounding may leave us a pixel short; never upscale to fix it.
        if img.width() > tw && img.height() > th {
            img = resize_rgba(&img, tw, th, true)?;
        }
        if !already_srgb {
            color::to_srgb_in_place(&mut img, icc.as_deref())?;
        }
        Ok(Decoded { image: img, full_width, full_height, decode_ms: started.elapsed().as_millis() as u64 })
    }
}

/// How big a decode should be, in oriented pixels. Never above the original.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Fit {
    /// Long edge at most this (proxies, thumbnails).
    LongEdge(u32),
    /// Both sides at least this, aspect kept (export decodes,
    /// `geometry::required_decode_size`).
    AtLeast(u32, u32),
}

impl Fit {
    /// Target size for an oriented original of `w`×`h`.
    pub(crate) fn target(self, w: u32, h: u32) -> (u32, u32) {
        let (wf, hf) = (f64::from(w), f64::from(h));
        let s = match self {
            Fit::LongEdge(l) => f64::from(l) / wf.max(hf),
            Fit::AtLeast(mw, mh) => (f64::from(mw) / wf).max(f64::from(mh) / hf),
        };
        if s >= 1.0 {
            return (w, h);
        }
        let side = |v: f64| -> u32 {
            let scaled = v * s;
            let px = match self {
                Fit::LongEdge(_) => scaled.round(),
                // A hair below so 540.0000001 stays 540 and not 541.
                Fit::AtLeast(..) => (scaled - 1e-6).ceil(),
            };
            (px.max(1.0) as u32).min(v as u32)
        };
        (side(wf), side(hf))
    }
}

/// Result of the shared pixel pipeline.
pub(crate) struct Decoded {
    /// Oriented, straight-alpha sRGB, sized by the requested [`Fit`].
    pub image: RgbaImage,
    /// Oriented size of the original.
    pub full_width: u32,
    pub full_height: u32,
    pub decode_ms: u64,
}

/// Format from magic bytes, never from the extension.
pub fn sniff(bytes: &[u8]) -> Option<SourceFormat> {
    const PNG: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(SourceFormat::Jpeg)
    } else if bytes.starts_with(&PNG) {
        Some(SourceFormat::Png)
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(SourceFormat::Webp)
    } else if is_heif(bytes) {
        Some(SourceFormat::Heif)
    } else {
        None
    }
}

/// `ftyp` with a HEIF brand. AVIF shares the container (and `mif1`) but needs
/// an AV1 decoder we do not have, so any `avif`/`avis` brand rules it out.
fn is_heif(bytes: &[u8]) -> bool {
    const HEIF_BRANDS: [&[u8; 4]; 9] =
        [b"heic", b"heix", b"hevc", b"heim", b"heis", b"hevm", b"hevs", b"mif1", b"msf1"];
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let end = size.clamp(16, bytes.len());
    // Major brand at 8..12, minor version at 12..16, compatible brands after.
    let brands = std::iter::once(&bytes[8..12]).chain(bytes[16..end].as_chunks::<4>().0.iter().map(|b| b.as_slice()));
    let mut heif = false;
    for brand in brands {
        if brand == b"avif" || brand == b"avis" {
            return false;
        }
        heif |= HEIF_BRANDS.iter().any(|b| b.as_slice() == brand);
    }
    heif
}

// ---- JPEG / PNG / WebP ------------------------------------------------------

fn decode_err(e: impl std::fmt::Display) -> Error {
    Error::Decode(e.to_string())
}

/// `(w, h)` as displayed after EXIF orientation.
fn oriented((w, h): (u32, u32), orientation: u16) -> (u32, u32) {
    if orient::swaps_dimensions(orientation) { (h, w) } else { (w, h) }
}

/// JPEG with DCT-domain scaling: a 12 MP photo needed at 1600 px is decoded at
/// 1/2 and never exists at full size in memory.
fn decode_jpeg(bytes: &[u8], fit: Fit) -> Result<Decoded> {
    let started = Instant::now();
    let orientation = orient::read_orientation(bytes);
    let mut dec = jpeg_decoder::Decoder::new(Cursor::new(bytes));
    dec.read_info().map_err(decode_err)?;
    let info = dec.info().ok_or_else(|| Error::Decode("jpeg: no frame header".into()))?;
    if info.coding_process == jpeg_decoder::CodingProcess::Lossless {
        return Err(Error::UnsupportedFormat("jpeg: lossless coding".into()));
    }
    let raw = (u32::from(info.width), u32::from(info.height));
    let (full_width, full_height) = oriented(raw, orientation);
    let target = fit.target(full_width, full_height);
    // The target in stored (pre-orientation) pixels.
    let raw_target = oriented(target, orientation);
    let icc = dec.icc_profile();

    // Smallest 1/8, 1/4, 1/2 or 1/1 scale that still covers the target on
    // both axes. Images under 16 px are decoded whole: at that size the
    // decoder's per-axis rounding can tie and undershoot one side.
    if raw.0 >= 16 && raw.1 >= 16 {
        let scaled = |len: u32, k: u32| (len * k).div_ceil(8);
        if let Some(k) =
            [1, 2, 4].into_iter().find(|&k| scaled(raw.0, k) >= raw_target.0 && scaled(raw.1, k) >= raw_target.1)
        {
            dec.scale(scaled(raw.0, k) as u16, scaled(raw.1, k) as u16).map_err(decode_err)?;
        }
    }
    let pixels = dec.decode().map_err(decode_err)?;
    let info = dec.info().ok_or_else(|| Error::Decode("jpeg: no frame header".into()))?;
    let (w, h) = (u32::from(info.width), u32::from(info.height));
    let (rgba, icc) = match info.pixel_format {
        jpeg_decoder::PixelFormat::RGB24 => (expand_to_rgba(pixels, 3), icc),
        jpeg_decoder::PixelFormat::L8 => (expand_to_rgba(pixels, 1), icc),
        // Naive CMYK → RGB; a CMYK ICC profile cannot drive an RGB transform.
        jpeg_decoder::PixelFormat::CMYK32 => (cmyk_to_rgba_in_place(pixels), None),
        jpeg_decoder::PixelFormat::L16 => return Err(Error::UnsupportedFormat("jpeg: 16-bit".into())),
    };
    let img = RgbaImage::from_raw(w, h, rgba).ok_or_else(|| Error::Decode("jpeg: short pixel buffer".into()))?;
    let image = finish(img, orientation, icc.as_deref(), target, false)?;
    Ok(Decoded { image, full_width, full_height, decode_ms: started.elapsed().as_millis() as u64 })
}

/// PNG and WebP through the `image` crate (no scaled decode exists for them).
/// PNG `iCCP` and WebP `ICCP` profiles are honoured; PNG `gAMA`/`cHRM` without
/// a profile are treated as sRGB.
fn decode_with_image(bytes: &[u8], format: SourceFormat, fit: Fit) -> Result<Decoded> {
    let started = Instant::now();
    let orientation = orient::read_orientation(bytes);
    let (img, icc) = match format {
        SourceFormat::Png => {
            let mut dec = image::codecs::png::PngDecoder::new(Cursor::new(bytes)).map_err(decode_err)?;
            let icc = dec.icc_profile().ok().flatten();
            (DynamicImage::from_decoder(dec).map_err(decode_err)?, icc)
        }
        _ => {
            let mut dec = image::codecs::webp::WebPDecoder::new(Cursor::new(bytes)).map_err(decode_err)?;
            let icc = dec.icc_profile().ok().flatten();
            (DynamicImage::from_decoder(dec).map_err(decode_err)?, icc)
        }
    };
    let has_alpha = img.color().has_alpha();
    // Free when the decode is already RGBA8; otherwise the source is dropped here.
    let img = img.into_rgba8();
    let (full_width, full_height) = oriented(img.dimensions(), orientation);
    let target = fit.target(full_width, full_height);
    let image = finish(img, orientation, icc.as_deref(), target, has_alpha)?;
    Ok(Decoded { image, full_width, full_height, decode_ms: started.elapsed().as_millis() as u64 })
}

/// Resize (in stored orientation, so the full-size buffer is dropped as early
/// as possible), then orient and convert the small result to sRGB.
fn finish(
    img: RgbaImage,
    orientation: u16,
    icc: Option<&[u8]>,
    target: (u32, u32),
    has_alpha: bool,
) -> Result<RgbaImage> {
    let (tw, th) = oriented(target, orientation);
    let img = if img.width() > tw && img.height() > th {
        let small = resize_rgba(&img, tw, th, has_alpha)?;
        drop(img);
        small
    } else {
        img
    };
    let mut img = orient::apply_orientation(img, orientation);
    color::to_srgb_in_place(&mut img, icc)?;
    Ok(img)
}

/// 1- or 3-channel → RGBA in the same allocation (no second full buffer).
fn expand_to_rgba(mut px: Vec<u8>, channels: usize) -> Vec<u8> {
    let n = px.len() / channels;
    px.resize(n * 4, 255);
    for i in (0..n).rev() {
        let src = i * channels;
        let (r, g, b) = if channels == 1 { (px[src], px[src], px[src]) } else { (px[src], px[src + 1], px[src + 2]) };
        px[i * 4..i * 4 + 4].copy_from_slice(&[r, g, b, 255]);
    }
    px
}

/// jpeg-decoder hands back CMYK as ink amounts; multiply out to RGB.
fn cmyk_to_rgba_in_place(mut px: Vec<u8>) -> Vec<u8> {
    for p in px.as_chunks_mut::<4>().0 {
        let k = 255 - u16::from(p[3]);
        for c in &mut p[..3] {
            *c = ((255 - u16::from(*c)) * k / 255) as u8;
        }
        p[3] = 255;
    }
    px
}

/// Lanczos3 resample to exactly `w`×`h`. Alpha-aware only when needed.
pub(crate) fn resize_rgba(img: &RgbaImage, w: u32, h: u32, has_alpha: bool) -> Result<RgbaImage> {
    use fast_image_resize as fr;
    if img.dimensions() == (w, h) {
        return Ok(img.clone());
    }
    let src = fr::images::ImageRef::new(img.width(), img.height(), img.as_raw(), fr::PixelType::U8x4)
        .map_err(|e| Error::Decode(format!("resize: {e}")))?;
    let mut dst = fr::images::Image::new(w, h, fr::PixelType::U8x4);
    let options =
        fr::ResizeOptions::new().resize_alg(fr::ResizeAlg::Convolution(fr::FilterType::Lanczos3)).use_alpha(has_alpha);
    fr::Resizer::new().resize(&src, &mut dst, &options).map_err(|e| Error::Decode(format!("resize: {e}")))?;
    RgbaImage::from_raw(w, h, dst.into_vec()).ok_or_else(|| Error::Decode("resize: short buffer".into()))
}

// ---- Output -----------------------------------------------------------------

/// Proxy and thumbnail JPEGs. The encoder writes JFIF only: no EXIF, no GPS.
fn write_proxies(proxy: &RgbaImage, proxy_path: &Path, thumb_path: &Path) -> Result<()> {
    write_atomic(proxy_path, &encode_jpeg(proxy)?, false)?;
    let (tw, th) = Fit::LongEdge(THUMB_LONG_EDGE).target(proxy.width(), proxy.height());
    let thumb = resize_rgba(proxy, tw, th, true)?;
    write_atomic(thumb_path, &encode_jpeg(&thumb)?, false)
}

/// JPEG has no alpha: transparent pixels are composited over white.
pub(crate) fn encode_jpeg(img: &RgbaImage) -> Result<Vec<u8>> {
    let mut rgb = Vec::with_capacity(img.width() as usize * img.height() as usize * 3);
    for p in img.pixels() {
        let a = u32::from(p[3]);
        for &c in &p.0[..3] {
            rgb.push(((u32::from(c) * a + 255 * (255 - a) + 127) / 255) as u8);
        }
    }
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, PROXY_JPEG_QUALITY)
        .encode(&rgb, img.width(), img.height(), image::ExtendedColorType::Rgb8)
        .map_err(|e| Error::Encode(e.to_string()))?;
    Ok(out)
}

/// Write to `<path>.tmp`, then rename over `path`. `durable` adds an fsync
/// (originals); the proxy cache can be rebuilt, so it skips it.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8], durable: bool) -> Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut tmp_name = path.file_name().unwrap_or_default().to_os_string();
    tmp_name.push(".tmp");
    let tmp = path.with_file_name(tmp_name);
    let mut f = fs::File::create(&tmp)?;
    f.write_all(bytes)?;
    if durable {
        f.sync_all()?;
    }
    drop(f);
    fs::rename(&tmp, path)?;
    Ok(())
}

// ---- HEIF header (ISOBMFF boxes) ------------------------------------------

/// What we read from a HEIF's `meta` box for its primary item.
#[derive(Debug, PartialEq)]
struct HeifHeader {
    /// `ispe`: size before `irot`/`imir`.
    width: u32,
    height: u32,
    /// Transformative properties in the order they apply.
    transforms: Vec<HeifTransform>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum HeifTransform {
    /// `irot`: quarter turns, anticlockwise.
    RotateCcw(u8),
    /// `imir`: 0 = about a vertical axis (left↔right), 1 = horizontal axis.
    Mirror(u8),
}

impl HeifHeader {
    fn oriented_size(&self) -> (u32, u32) {
        let quarters: u32 = self
            .transforms
            .iter()
            .map(|t| match t {
                HeifTransform::RotateCcw(q) => u32::from(*q),
                HeifTransform::Mirror(_) => 0,
            })
            .sum();
        if quarters % 2 == 1 { (self.height, self.width) } else { (self.width, self.height) }
    }

    fn apply_transforms(&self, mut img: RgbaImage) -> RgbaImage {
        use image::imageops;
        for t in &self.transforms {
            match t {
                HeifTransform::RotateCcw(1) => img = imageops::rotate270(&img),
                HeifTransform::RotateCcw(2) => imageops::rotate180_in_place(&mut img),
                HeifTransform::RotateCcw(3) => img = imageops::rotate90(&img),
                HeifTransform::Mirror(0) => imageops::flip_horizontal_in_place(&mut img),
                HeifTransform::Mirror(_) => imageops::flip_vertical_in_place(&mut img),
                HeifTransform::RotateCcw(_) => {}
            }
        }
        img
    }
}

/// Children of a box body: `(type, body)`. Stops at the first malformed box.
fn boxes(mut data: &[u8]) -> impl Iterator<Item = ([u8; 4], &[u8])> {
    std::iter::from_fn(move || {
        if data.len() < 8 {
            return None;
        }
        let size32 = u32::from_be_bytes(data[0..4].try_into().ok()?) as u64;
        let kind: [u8; 4] = data[4..8].try_into().ok()?;
        let (header, size) = match size32 {
            0 => (8, data.len() as u64),
            1 => (16, u64::from_be_bytes(data.get(8..16)?.try_into().ok()?)),
            n => (8, n),
        };
        if size < header as u64 || size > data.len() as u64 {
            data = &[];
            return None;
        }
        let body = &data[header..size as usize];
        data = &data[size as usize..];
        Some((kind, body))
    })
}

fn find_box<'a>(data: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    boxes(data).find(|(k, _)| k == kind).map(|(_, b)| b)
}

fn be_u16(d: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(d.get(at..at + 2)?.try_into().ok()?))
}

fn be_u32(d: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(d.get(at..at + 4)?.try_into().ok()?))
}

/// Primary item's `ispe`, `irot` and `imir` via `pitm` → `ipma` → `ipco`.
fn heif_header(bytes: &[u8]) -> Option<HeifHeader> {
    // `meta` is a FullBox: skip version + flags.
    let meta = find_box(bytes, b"meta")?.get(4..)?;
    let pitm = find_box(meta, b"pitm")?;
    let primary = if pitm.first()? == &0 { u32::from(be_u16(pitm, 4)?) } else { be_u32(pitm, 4)? };
    let iprp = find_box(meta, b"iprp")?;
    let properties: Vec<([u8; 4], &[u8])> = boxes(find_box(iprp, b"ipco")?).collect();

    let ipma = find_box(iprp, b"ipma")?;
    let version = *ipma.first()?;
    let wide_index = ipma.get(3)? & 1 == 1;
    let mut at = 4;
    let entries = be_u32(ipma, at)?;
    at += 4;
    let mut indices = None;
    for _ in 0..entries {
        let item = if version < 1 {
            at += 2;
            u32::from(be_u16(ipma, at - 2)?)
        } else {
            at += 4;
            be_u32(ipma, at - 4)?
        };
        let count = usize::from(*ipma.get(at)?);
        at += 1;
        let mut list = Vec::with_capacity(count);
        for _ in 0..count {
            let index = if wide_index {
                at += 2;
                usize::from(be_u16(ipma, at - 2)? & 0x7FFF)
            } else {
                at += 1;
                usize::from(ipma.get(at - 1)? & 0x7F)
            };
            list.push(index);
        }
        if item == primary {
            indices = Some(list);
            break;
        }
    }

    let mut size = None;
    let mut transforms = Vec::new();
    // Property indices are 1-based; 0 means "none".
    for index in indices? {
        let Some((kind, body)) = index.checked_sub(1).and_then(|i| properties.get(i)) else { continue };
        match kind {
            b"ispe" => size = Some((be_u32(body, 4)?, be_u32(body, 8)?)),
            b"irot" => transforms.push(HeifTransform::RotateCcw(body.first()? & 3)),
            b"imir" => transforms.push(HeifTransform::Mirror(body.first()? & 1)),
            _ => {}
        }
    }
    let (width, height) = size.filter(|&(w, h)| w > 0 && h > 0)?;
    Some(HeifHeader { width, height, transforms })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_targets_never_upscale_and_keep_aspect() {
        assert_eq!(Fit::LongEdge(1600).target(4000, 3000), (1600, 1200));
        assert_eq!(Fit::LongEdge(1600).target(3000, 4000), (1200, 1600));
        assert_eq!(Fit::LongEdge(1600).target(800, 600), (800, 600));
        assert_eq!(Fit::AtLeast(540, 405).target(4000, 3000), (540, 405));
        assert_eq!(Fit::AtLeast(540, 100).target(4000, 3000), (540, 405));
        assert_eq!(Fit::AtLeast(9000, 1).target(4000, 3000), (4000, 3000));
        assert_eq!(Fit::AtLeast(0, 0).target(4000, 3000), (1, 1));
    }

    #[test]
    fn expand_and_cmyk_conversions() {
        assert_eq!(expand_to_rgba(vec![1, 2, 3, 4, 5, 6], 3), vec![1, 2, 3, 255, 4, 5, 6, 255]);
        assert_eq!(expand_to_rgba(vec![7, 9], 1), vec![7, 7, 7, 255, 9, 9, 9, 255]);
        // No ink is white, full key is black.
        assert_eq!(cmyk_to_rgba_in_place(vec![0, 0, 0, 0, 0, 0, 0, 255]), vec![255, 255, 255, 255, 0, 0, 0, 255]);
    }

    #[test]
    fn avif_is_not_heif() {
        let mut b = Vec::new();
        b.extend_from_slice(&24u32.to_be_bytes());
        b.extend_from_slice(b"ftypavif\0\0\0\0mif1miaf");
        assert_eq!(sniff(&b), None);
    }
}
