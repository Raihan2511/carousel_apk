//! LANE A1. Text is laid out and rasterised ONLY here (cosmic-text, bundled
//! fonts), for both export and preview, so line breaks cannot drift.
//!
//! Layout always happens at export metrics (scale 1.0); `scale` only changes
//! the size glyphs are rasterised at. So the preview bitmap at any scale has
//! exactly the export's line breaks.

use std::sync::Mutex;

use cosmic_text::{Align, Attrs, Buffer, Family, FontSystem, Metrics, Shaping, SwashCache, SwashContent, Wrap, fontdb};

use crate::error::{Error, Result};
use crate::model::{Layer, LayerKind, TextAlign};

/// Bundled faces (assets/fonts, SIL OFL 1.1, see `OFL-Inter.txt`).
const BUNDLED: &[&[u8]] = &[
    include_bytes!("../../../assets/fonts/Inter-Regular.ttf"),
    include_bytes!("../../../assets/fonts/Inter-Bold.ttf"),
];

/// Family used for generic names and as the fallback for unknown ones.
const DEFAULT_FAMILY: &str = "Inter";

/// Fixed so layout never depends on the device's language settings.
const LOCALE: &str = "en-US";

/// The bundled fonts (assets/fonts, OFL). No system fonts, ever.
pub struct FontSet {
    inner: Mutex<Shaper>,
}

struct Shaper {
    fonts: FontSystem,
    glyphs: SwashCache,
}

impl FontSet {
    /// Fonts compiled into the binary.
    pub fn bundled() -> Self {
        let mut db = fontdb::Database::new();
        for face in BUNDLED {
            db.load_font_data(face.to_vec());
        }
        db.set_sans_serif_family(DEFAULT_FAMILY);
        db.set_serif_family(DEFAULT_FAMILY);
        db.set_monospace_family(DEFAULT_FAMILY);
        db.set_cursive_family(DEFAULT_FAMILY);
        db.set_fantasy_family(DEFAULT_FAMILY);
        Self {
            inner: Mutex::new(Shaper {
                fonts: FontSystem::new_with_locale_and_db(LOCALE.to_owned(), db),
                glyphs: SwashCache::new(),
            }),
        }
    }

    /// Family names available to text layers, sorted.
    pub fn families(&self) -> Vec<String> {
        let shaper = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut names: Vec<String> =
            shaper.fonts.db().faces().flat_map(|f| f.families.iter().map(|(name, _)| name.clone())).collect();
        names.sort();
        names.dedup();
        names
    }
}

/// Largest full-box raster [`render_text_layer`] will allocate (RGBA8, so
/// 4 bytes a pixel: 128 MiB). Export never needs a full box: it uses
/// [`rasterize_text`] on the visible window only.
pub const MAX_TEXT_PIXELS: u64 = 32 * 1024 * 1024;

/// Rows accumulated at once. The f32 accumulator is 16 bytes a pixel, so it is
/// kept to one band (64 rows) instead of the whole raster.
const BAND_ROWS: u32 = 64;

/// A rectangle of a text layer's raster, in raster pixels at the render scale
/// (0,0 = the box's top-left).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextWindow {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

/// Size of a text layer's full raster at `scale`: ceil(width·scale) × ceil(height·scale).
pub fn text_raster_size(layer: &Layer, scale: f32) -> (u32, u32) {
    let w = (layer.transform.width.abs() as f32 * scale).ceil().max(1.0) as u32;
    let h = (layer.transform.height.abs() as f32 * scale).ceil().max(1.0) as u32;
    (w, h)
}

/// Rasterise a text layer's local box at `scale` (1.0 = export size) into a
/// straight-alpha RGBA image of size ceil(width·scale) × ceil(height·scale).
/// The preview shows this bitmap; export draws the same pixels (see
/// [`rasterize_text`]).
///
/// `lineHeight` is a multiple of `fontSize` (like CSS unitless line-height).
/// Text overflowing the box is clipped, not resized. Fails rather than
/// allocate more than [`MAX_TEXT_PIXELS`].
pub fn render_text_layer(layer: &Layer, scale: f32, fonts: &FontSet) -> Result<image::RgbaImage> {
    check_scale(scale)?;
    let (w, h) = text_raster_size(layer, scale);
    if w as u64 * h as u64 > MAX_TEXT_PIXELS {
        return Err(Error::Render(format!(
            "layer {}: text raster {w}x{h} at scale {scale} is too large (limit {MAX_TEXT_PIXELS} pixels)",
            layer.id
        )));
    }
    let mut out = image::RgbaImage::new(w, h);
    rasterize_text(layer, scale, TextWindow { x: 0, y: 0, w, h }, fonts, |x, y, px| {
        out.put_pixel(x, y, image::Rgba(px))
    })?;
    Ok(out)
}

/// Rasterise only `window` of a text layer's raster at `scale`, calling
/// `put(x, y, straight_rgba)` once per pixel with window-relative (x, y).
/// Every pixel equals the same pixel of [`render_text_layer`]'s full image:
/// layout is done for the whole box, only rasterisation is windowed. Memory is
/// one band of the window, never the whole box.
pub fn rasterize_text(
    layer: &Layer,
    scale: f32,
    window: TextWindow,
    fonts: &FontSet,
    mut put: impl FnMut(u32, u32, [u8; 4]),
) -> Result<()> {
    let LayerKind::Text { text, font, font_size, line_height, color, align } = &layer.kind else {
        return Err(Error::Render(format!("layer {} is not a text layer", layer.id)));
    };
    check_scale(scale)?;
    let (out_w, out_h) = text_raster_size(layer, scale);
    if window.w == 0
        || window.h == 0
        || window.x as u64 + window.w as u64 > out_w as u64
        || window.y as u64 + window.h as u64 > out_h as u64
    {
        return Err(Error::Render(format!(
            "layer {}: text window {window:?} is outside its {out_w}x{out_h} raster",
            layer.id
        )));
    }
    if !(font_size.is_finite() && *font_size > 0.0 && line_height.is_finite() && *line_height > 0.0) {
        return Err(Error::Render(format!("layer {}: fontSize and lineHeight must be positive", layer.id)));
    }
    let box_w = layer.transform.width.abs() as f32;
    let box_h = layer.transform.height.abs() as f32;

    let mut guard = fonts.inner.lock().unwrap_or_else(|p| p.into_inner());
    let Shaper { fonts: font_system, glyphs } = &mut *guard;

    // Layout at export metrics; only rasterisation is scaled.
    let mut buffer = Buffer::new(font_system, Metrics::new(*font_size, font_size * line_height));
    buffer.set_wrap(font_system, Wrap::WordOrGlyph);
    buffer.set_size(font_system, Some(box_w), Some(box_h));
    buffer.set_text(font_system, text, &Attrs::new().family(Family::Name(font)), Shaping::Advanced);
    let align = match align {
        TextAlign::Left => Align::Left,
        TextAlign::Center => Align::Center,
        TextAlign::Right => Align::Right,
    };
    for line in buffer.lines.iter_mut() {
        line.set_align(Some(align));
    }
    buffer.shape_until_scroll(font_system, false);

    // Premultiplied coverage accumulated in f32, so overlapping glyph boxes
    // composite exactly and the straight colour comes back unchanged.
    let base = [color.r as f32 / 255.0, color.g as f32 / 255.0, color.b as f32 / 255.0, color.a as f32 / 255.0];
    let band_cap = BAND_ROWS.min(window.h);
    let mut acc = vec![[0f32; 4]; (window.w * band_cap) as usize];
    let mut band_top = 0;
    while band_top < window.h {
        let band_h = BAND_ROWS.min(window.h - band_top);
        let band = &mut acc[..(window.w * band_h) as usize];
        band.fill([0.0; 4]);
        // Raster coordinates of this band's top-left pixel.
        let (ox, oy) = (window.x as i32, (window.y + band_top) as i32);
        for run in buffer.layout_runs() {
            let line_y = (run.line_y * scale).round() as i32;
            for glyph in run.glyphs.iter() {
                let physical = glyph.physical((0.0, 0.0), scale);
                let Some(image) = glyphs.get_image(font_system, physical.cache_key) else { continue };
                let x0 = physical.x + image.placement.left;
                let y0 = line_y + physical.y - image.placement.top;
                let (gw, gh) = (image.placement.width as i32, image.placement.height as i32);
                for gy in 0..gh {
                    // Clip to the box (as the full render does), then to the band.
                    let y = y0 + gy;
                    if y < 0 || y >= out_h as i32 {
                        continue;
                    }
                    let by = y - oy;
                    if by < 0 || by >= band_h as i32 {
                        continue;
                    }
                    for gx in 0..gw {
                        let x = x0 + gx;
                        if x < 0 || x >= out_w as i32 {
                            continue;
                        }
                        let bx = x - ox;
                        if bx < 0 || bx >= window.w as i32 {
                            continue;
                        }
                        let i = (gy * gw + gx) as usize;
                        let src = match image.content {
                            SwashContent::Mask => {
                                let a = base[3] * image.data[i] as f32 / 255.0;
                                [base[0] * a, base[1] * a, base[2] * a, a]
                            }
                            SwashContent::Color => {
                                let p = &image.data[i * 4..i * 4 + 4];
                                let a = p[3] as f32 / 255.0 * base[3];
                                [p[0] as f32 / 255.0 * a, p[1] as f32 / 255.0 * a, p[2] as f32 / 255.0 * a, a]
                            }
                            // Only requested by subpixel rendering, which we never ask for.
                            SwashContent::SubpixelMask => continue,
                        };
                        let dst = &mut band[(by as u32 * window.w + bx as u32) as usize];
                        let inv = 1.0 - src[3];
                        for c in 0..4 {
                            dst[c] = src[c] + dst[c] * inv;
                        }
                    }
                }
            }
        }

        // Transparent pixels keep the text colour so non-premultiplying
        // resamplers do not fringe dark.
        for row in 0..band_h {
            for col in 0..window.w {
                let p = band[(row * window.w + col) as usize];
                let a = p[3];
                let px = if a <= 0.0 {
                    [color.r, color.g, color.b, 0]
                } else {
                    [to_u8(p[0] / a), to_u8(p[1] / a), to_u8(p[2] / a), to_u8(a)]
                };
                put(col, band_top + row, px);
            }
        }
        band_top += band_h;
    }
    Ok(())
}

fn check_scale(scale: f32) -> Result<()> {
    if scale.is_finite() && scale > 0.0 {
        Ok(())
    } else {
        Err(Error::Render(format!("text scale {scale} must be positive")))
    }
}

fn to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0).round() as u8
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{BlendMode, Rgba8, Transform};

    fn text_layer(text: &str, w: f64, h: f64, align: TextAlign) -> Layer {
        Layer {
            id: "t".into(),
            kind: LayerKind::Text {
                text: text.into(),
                font: "Inter".into(),
                font_size: 48.0,
                line_height: 1.2,
                color: Rgba8 { r: 200, g: 30, b: 60, a: 255 },
                align,
            },
            transform: Transform {
                cx: 0.0,
                cy: 0.0,
                width: w,
                height: h,
                rotation_deg: 0.0,
                flip_x: false,
                flip_y: false,
            },
            opacity: 1.0,
            blend: BlendMode::Normal,
            mask: None,
        }
    }

    fn ink_rows(img: &image::RgbaImage) -> Vec<u32> {
        (0..img.height()).filter(|&y| (0..img.width()).any(|x| img.get_pixel(x, y)[3] > 0)).collect()
    }

    #[test]
    fn only_bundled_fonts_are_loaded() {
        assert_eq!(FontSet::bundled().families(), vec!["Inter".to_string()]);
    }

    #[test]
    fn size_is_ceil_of_scaled_box_and_output_is_deterministic() {
        let fonts = FontSet::bundled();
        let layer = text_layer("Hello seam", 300.5, 100.2, TextAlign::Left);
        let a = render_text_layer(&layer, 1.0, &fonts).unwrap();
        assert_eq!(a.dimensions(), (301, 101));
        assert!(a.pixels().any(|p| p[3] == 255), "glyphs should have solid interiors");
        let b = render_text_layer(&layer, 1.0, &FontSet::bundled()).unwrap();
        assert_eq!(a.as_raw(), b.as_raw());
        let half = render_text_layer(&layer, 0.5, &fonts).unwrap();
        assert_eq!(half.dimensions(), (151, 51));
    }

    #[test]
    fn colour_survives_unchanged_where_ink_is() {
        let img =
            render_text_layer(&text_layer("III", 200.0, 80.0, TextAlign::Left), 1.0, &FontSet::bundled()).unwrap();
        assert!(img.pixels().filter(|p| p[3] > 0).all(|p| p[0] == 200 && p[1] == 30 && p[2] == 60));
    }

    #[test]
    fn wraps_to_box_width_and_line_breaks_do_not_depend_on_scale() {
        let fonts = FontSet::bundled();
        let layer = text_layer("one two three four five six seven", 260.0, 400.0, TextAlign::Left);
        let lines_at = |scale: f32| {
            let img = render_text_layer(&layer, scale, &fonts).unwrap();
            // Count bands of inked rows separated by blank rows.
            let rows = ink_rows(&img);
            1 + rows.windows(2).filter(|w| w[1] > w[0] + 1).count()
        };
        let at_1 = lines_at(1.0);
        assert!(at_1 >= 3, "expected wrapping, got {at_1} lines");
        assert_eq!(lines_at(0.37), at_1);
        assert_eq!(lines_at(2.0), at_1);
    }

    #[test]
    fn alignment_moves_ink() {
        let fonts = FontSet::bundled();
        let first_ink_x = |align| {
            let img = render_text_layer(&text_layer("Hi", 400.0, 80.0, align), 1.0, &fonts).unwrap();
            (0..img.width()).find(|&x| (0..img.height()).any(|y| img.get_pixel(x, y)[3] > 0)).unwrap()
        };
        let (l, c, r) = (first_ink_x(TextAlign::Left), first_ink_x(TextAlign::Center), first_ink_x(TextAlign::Right));
        assert!(l < c && c < r, "left {l} centre {c} right {r}");
    }

    #[test]
    fn non_text_layer_is_an_error() {
        let mut layer = text_layer("x", 10.0, 10.0, TextAlign::Left);
        layer.kind = LayerKind::Shape { shape: crate::model::ShapeKind::Rect, fill: Rgba8::BLACK };
        assert!(render_text_layer(&layer, 1.0, &FontSet::bundled()).is_err());
    }

    /// The export path renders a window; it must be the same pixels as the
    /// full image, including windows that cut through glyphs and span bands.
    #[test]
    fn window_matches_crop_of_full_render() {
        let fonts = FontSet::bundled();
        let layer = text_layer("Seamless across slides, wrapped twice over", 330.0, 260.0, TextAlign::Center);
        for scale in [1.0f32, 0.61] {
            let full = render_text_layer(&layer, scale, &fonts).unwrap();
            let (w, h) = full.dimensions();
            for win in [
                TextWindow { x: 0, y: 0, w, h },
                TextWindow { x: 17, y: 9, w: w - 40, h: h - 23 },
                TextWindow { x: w / 2, y: 70, w: w / 2 - 1, h: 3 },
                TextWindow { x: 1, y: 1, w: 1, h: h - 2 },
            ] {
                let mut mismatches = 0;
                rasterize_text(&layer, scale, win, &fonts, |x, y, px| {
                    if full.get_pixel(win.x + x, win.y + y).0 != px {
                        mismatches += 1;
                    }
                })
                .unwrap();
                assert_eq!(mismatches, 0, "scale {scale} window {win:?}");
            }
        }
    }

    #[test]
    fn huge_full_render_is_refused_but_a_window_of_it_is_fine() {
        let fonts = FontSet::bundled();
        // 10x the spike's 972x240 preset: 9720x2400 = 23 MP, plus 2x that.
        let layer = text_layer("Seamless", 19_440.0, 4_800.0, TextAlign::Center);
        let err = render_text_layer(&layer, 1.0, &fonts).unwrap_err().to_string();
        assert!(err.contains("too large"), "{err}");
        let mut n = 0u64;
        rasterize_text(&layer, 1.0, TextWindow { x: 9_000, y: 2_000, w: 1_080, h: 300 }, &fonts, |_, _, _| n += 1)
            .unwrap();
        assert_eq!(n, 1_080 * 300);
    }

    #[test]
    fn window_outside_the_raster_is_an_error() {
        let fonts = FontSet::bundled();
        let layer = text_layer("x", 100.0, 50.0, TextAlign::Left);
        for win in [
            TextWindow { x: 0, y: 0, w: 101, h: 50 },
            TextWindow { x: 90, y: 0, w: 11, h: 1 },
            TextWindow { x: 0, y: 0, w: 0, h: 1 },
        ] {
            assert!(rasterize_text(&layer, 1.0, win, &fonts, |_, _, _| {}).is_err(), "{win:?}");
        }
    }
}
