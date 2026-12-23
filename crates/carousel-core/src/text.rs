//! LANE A1. Text is laid out and rasterised ONLY here (cosmic-text, bundled
//! fonts), for both export and preview, so line breaks cannot drift.
//!
//! Layout always happens at export metrics (scale 1.0); `scale` only changes
//! the size glyphs are rasterised at. So the preview bitmap at any scale has
//! exactly the export's line breaks.
//!
//! Styles (Slice B, B3) are drawn here too, inside the layer box: an outline is
//! the union of offset glyph-coverage stamps, a shadow one hard offset stamp.
//! Both need a margin `m = outline width + max(|dx|, |dy|)`, so the text is
//! laid out inset by `m` on every side; with no effects `m = 0` and the pixels
//! are exactly those of the unstyled renderer.
//!
//! A face whose glyph ink overhangs its advance (script swashes, caps on
//! zero side bearings) adds its [`OVERHANG_PAD`] to `m`, so text that is
//! left- or right-aligned in a fitted box is not clipped at that edge. Faces
//! without one (Inter, Playfair Display, Space Mono) keep `m` and their pixels.

use std::sync::Mutex;

use cosmic_text::{
    Align, Attrs, Buffer, Family, FontSystem, Metrics, Shaping, SwashCache, SwashContent, SwashImage, Weight, Wrap,
    fontdb,
};

use crate::error::{Error, Result};
use crate::geometry::Rect;
use crate::model::{Layer, LayerKind, Rgba8, TextAlign, TextInk, TextOutline, TextShadow};

/// Bundled faces (assets/fonts, SIL OFL 1.1, each family's licence in
/// `OFL-<Family>.txt`). Static instances only: cosmic-text picks faces by
/// exact weight. Inter stays first, so it wins any fallback tie.
const BUNDLED: &[&[u8]] = &[
    include_bytes!("../../../assets/fonts/Inter-Regular.ttf"),
    include_bytes!("../../../assets/fonts/Inter-Bold.ttf"),
    include_bytes!("../../../assets/fonts/PlayfairDisplay-Regular.ttf"),
    include_bytes!("../../../assets/fonts/PlayfairDisplay-Bold.ttf"),
    include_bytes!("../../../assets/fonts/SpaceMono-Regular.ttf"),
    include_bytes!("../../../assets/fonts/SpaceMono-Bold.ttf"),
    include_bytes!("../../../assets/fonts/BebasNeue-Regular.ttf"),
    include_bytes!("../../../assets/fonts/Pacifico-Regular.ttf"),
];

/// Family used for generic names and as the fallback for unknown ones.
const DEFAULT_FAMILY: &str = "Inter";

/// Fixed so layout never depends on the device's language settings.
const LOCALE: &str = "en-US";

/// Outlines wider than this fraction of `fontSize` are drawn at this width.
pub const MAX_OUTLINE_FRACTION: f32 = 0.15;

/// Shadow offsets beyond this fraction of `fontSize` (per axis) are drawn at
/// this offset, which also bounds the effect margin.
pub const MAX_SHADOW_FRACTION: f32 = 0.5;

/// Extra inset, as a fraction of `fontSize`, for the bundled families whose
/// ink reaches past the box edge without it. Measured from the fonts' glyph
/// boxes over printable ASCII: Pacifico's swashes overhang their advance by up
/// to 0.227 em ("j" left, "F" right); Bebas Neue overhangs by 0 but its caps
/// sit on zero side bearings, so antialiasing still touches the edge pixel.
/// Each value is that overhang plus a little for antialiasing. Families not
/// listed pad by 0, so their renders are unchanged.
pub const OVERHANG_PAD: &[(&str, f32)] = &[("Bebas Neue", 0.03), ("Pacifico", 0.25)];

/// [`OVERHANG_PAD`] of the family a layer resolved to, in world pixels.
fn overhang_pad(family: &str, font_size: f32) -> f32 {
    OVERHANG_PAD.iter().find(|(f, _)| *f == family).map_or(0.0, |(_, k)| k * font_size)
}

/// A bundled family and the weights it ships (`list_fonts`).
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFamily {
    pub family: String,
    /// Ascending.
    pub weights: Vec<u16>,
}

/// The box a text layer needs (`fit_text_box`), in world pixels.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFit {
    pub width: f64,
    pub height: f64,
    pub lines: u32,
}

/// The bundled fonts (assets/fonts, OFL). No system fonts, ever.
pub struct FontSet {
    inner: Mutex<Shaper>,
    /// Sorted by family; read without taking the shaper lock.
    faces: Vec<FontFamily>,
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
        let mut faces: Vec<FontFamily> = Vec::new();
        for face in db.faces() {
            // The first name is the English one (fontdb's order).
            let Some((family, _)) = face.families.first() else { continue };
            match faces.iter_mut().find(|f| &f.family == family) {
                Some(f) => f.weights.push(face.weight.0),
                None => faces.push(FontFamily { family: family.clone(), weights: vec![face.weight.0] }),
            }
        }
        for f in faces.iter_mut() {
            f.weights.sort_unstable();
            f.weights.dedup();
        }
        faces.sort_by(|a, b| a.family.cmp(&b.family));
        Self {
            inner: Mutex::new(Shaper {
                fonts: FontSystem::new_with_locale_and_db(LOCALE.to_owned(), db),
                glyphs: SwashCache::new(),
            }),
            faces,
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

    /// Every bundled family with its weights, sorted by family.
    pub fn faces(&self) -> Vec<FontFamily> {
        self.faces.clone()
    }

    /// The face a layer's `font` and `weight` draw with: the family by exact
    /// name, else ignoring ASCII case, else [`DEFAULT_FAMILY`]; then the
    /// weight it ships that CSS font matching would pick. cosmic-text only
    /// takes a family's face on an exact weight match (anything else falls
    /// back to other families), so it is always given one.
    fn face_for<'a>(&'a self, font: &'a str, weight: u16) -> (&'a str, u16) {
        let family = self
            .faces
            .iter()
            .find(|f| f.family == font)
            .or_else(|| self.faces.iter().find(|f| f.family.eq_ignore_ascii_case(font)))
            .or_else(|| self.faces.iter().find(|f| f.family == DEFAULT_FAMILY))
            .or(self.faces.first());
        match family {
            Some(f) => (&f.family, css_weight(&f.weights, weight)),
            None => (font, weight),
        }
    }
}

/// CSS Fonts §5.2 weight matching over `available` (ascending): 400–500 look
/// up to 500 first, then lighter, then heavier; below 400 lighter first;
/// above 500 heavier first.
fn css_weight(available: &[u16], want: u16) -> u16 {
    if available.contains(&want) {
        return want;
    }
    let lighter = || available.iter().rev().copied().find(|&w| w < want);
    let heavier = || available.iter().copied().find(|&w| w > want);
    let pick = if (400..=500).contains(&want) {
        available.iter().copied().find(|&w| w > want && w <= 500).or_else(lighter).or_else(heavier)
    } else if want < 400 {
        lighter().or_else(heavier)
    } else {
        heavier().or_else(lighter)
    };
    pick.unwrap_or(want)
}

/// A text layer's outline and shadow in world pixels, after clamping.
struct Effects {
    /// (width, colour); `None` when absent or not a positive width.
    outline: Option<(f32, Rgba8)>,
    /// (dx, dy, colour).
    shadow: Option<(f32, f32, Rgba8)>,
}

impl Effects {
    fn of(outline: Option<&TextOutline>, shadow: Option<&TextShadow>, font_size: f32) -> Self {
        let finite = |v: f32| if v.is_finite() { v } else { 0.0 };
        let max_shift = MAX_SHADOW_FRACTION * font_size;
        Self {
            outline: outline
                .filter(|o| o.width.is_finite() && o.width > 0.0)
                .map(|o| (o.width.min(MAX_OUTLINE_FRACTION * font_size), o.color)),
            shadow: shadow.map(|s| {
                (finite(s.dx).clamp(-max_shift, max_shift), finite(s.dy).clamp(-max_shift, max_shift), s.color)
            }),
        }
    }

    /// The margin `m` the effects need on every side of the glyphs.
    fn inset(&self) -> f32 {
        self.outline.map_or(0.0, |(w, _)| w) + self.shadow.map_or(0.0, |(dx, dy, _)| dx.abs().max(dy.abs()))
    }
}

/// Lays `text` out at export metrics, wrapped to `width`.
#[allow(clippy::too_many_arguments)]
fn layout(
    font_system: &mut FontSystem,
    text: &str,
    family: &str,
    weight: u16,
    font_size: f32,
    line_height: f32,
    align: TextAlign,
    width: Option<f32>,
    height: Option<f32>,
) -> Buffer {
    let mut buffer = Buffer::new(font_system, Metrics::new(font_size, font_size * line_height));
    buffer.set_wrap(font_system, Wrap::WordOrGlyph);
    buffer.set_size(font_system, width, height);
    buffer.set_text(
        font_system,
        text,
        &Attrs::new().family(Family::Name(family)).weight(Weight(weight)),
        Shaping::Advanced,
    );
    let align = match align {
        TextAlign::Left => Align::Left,
        TextAlign::Center => Align::Center,
        TextAlign::Right => Align::Right,
    };
    for line in buffer.lines.iter_mut() {
        line.set_align(Some(align));
    }
    buffer.shape_until_scroll(font_system, false);
    buffer
}

/// Calls `f(line, x0, y0, image)` for every glyph image, with `line` the index
/// of its laid-out line and (x0, y0) its top-left in raster pixels, the layout
/// moved by `inset` world pixels right and down.
fn each_glyph(
    buffer: &Buffer,
    font_system: &mut FontSystem,
    glyphs: &mut SwashCache,
    scale: f32,
    inset: f32,
    mut f: impl FnMut(usize, i32, i32, &SwashImage),
) {
    for (line, run) in buffer.layout_runs().enumerate() {
        let line_y = ((run.line_y + inset) * scale).round() as i32;
        for glyph in run.glyphs.iter() {
            let physical = glyph.physical((inset * scale, 0.0), scale);
            let Some(image) = glyphs.get_image(font_system, physical.cache_key) else { continue };
            f(line, physical.x + image.placement.left, line_y + physical.y - image.placement.top, image);
        }
    }
}

/// The box a text layer needs so it is not clipped, keeping its wrap width:
/// `wrap = max(|width|, min_wrap_width) − 2m`, `width = min(wrap + 2m,
/// ceil(longest line + 0.1·fontSize) + 2m)`, `height = ceil(lines·lineHeight·fontSize) + 2m`,
/// with `m` = the effect margin + the face's [`OVERHANG_PAD`].
/// Laid out in that box the text breaks into the same `lines`.
pub fn fit_text_box(layer: &Layer, min_wrap_width: f64, fonts: &FontSet) -> Result<TextFit> {
    let LayerKind::Text { text, font, font_size, line_height, align, weight, outline, shadow, .. } = &layer.kind else {
        return Err(Error::Render(format!("layer {} is not a text layer", layer.id)));
    };
    if !(font_size.is_finite() && *font_size > 0.0 && line_height.is_finite() && *line_height > 0.0) {
        return Err(Error::Render(format!("layer {}: fontSize and lineHeight must be positive", layer.id)));
    }
    if !(min_wrap_width.is_finite() && min_wrap_width >= 0.0) {
        return Err(Error::Render(format!("layer {}: minWrapWidth {min_wrap_width} must be ≥ 0", layer.id)));
    }
    let (family, weight) = fonts.face_for(font, *weight);
    let m = (Effects::of(outline.as_ref(), shadow.as_ref(), *font_size).inset() + overhang_pad(family, *font_size))
        as f64;
    let wrap = (layer.transform.width.abs().max(min_wrap_width) - 2.0 * m).max(0.0);

    let mut guard = fonts.inner.lock().unwrap_or_else(|p| p.into_inner());
    let buffer =
        layout(&mut guard.fonts, text, family, weight, *font_size, *line_height, *align, Some(wrap as f32), None);
    let (lines, longest) = buffer.layout_runs().fold((0u32, 0f32), |(n, w), run| (n + 1, w.max(run.line_w)));
    let font_size = *font_size as f64;
    Ok(TextFit {
        width: (wrap + 2.0 * m).min((longest as f64 + 0.1 * font_size).ceil() + 2.0 * m),
        height: (lines as f64 * *line_height as f64 * font_size).ceil() + 2.0 * m,
        lines,
    })
}

/// Where a text layer's ink is, for Seam Safe on ink (Phase 2, P10): per
/// laid-out line, the union of its glyph images at scale 1 grown by the effect
/// margin, in local box pixels and clipped to the box. A line with no ink
/// (blank) has no rect. An error for a layer that is not text.
///
/// Laid out exactly as [`rasterize_text`] lays it out (same face, inset and
/// wrap), and grown as it draws the effects at scale 1: the outline dilates
/// the glyphs by `floor(width)` px, the shadow is that shape moved by the
/// rounded offset. So every pixel export inks lies inside a returned rect.
pub fn measure_text(layer: &Layer, fonts: &FontSet) -> Result<TextInk> {
    let LayerKind::Text { text, font, font_size, line_height, align, weight, outline, shadow, .. } = &layer.kind else {
        return Err(Error::Render(format!("layer {} is not a text layer", layer.id)));
    };
    if !(font_size.is_finite() && *font_size > 0.0 && line_height.is_finite() && *line_height > 0.0) {
        return Err(Error::Render(format!("layer {}: fontSize and lineHeight must be positive", layer.id)));
    }
    let box_w = layer.transform.width.abs() as f32;
    let box_h = layer.transform.height.abs() as f32;
    let effects = Effects::of(outline.as_ref(), shadow.as_ref(), *font_size);
    let (family, weight) = fonts.face_for(font, *weight);
    let m = effects.inset() + overhang_pad(family, *font_size);

    let mut guard = fonts.inner.lock().unwrap_or_else(|p| p.into_inner());
    let Shaper { fonts: font_system, glyphs } = &mut *guard;
    let buffer = layout(
        font_system,
        text,
        family,
        weight,
        *font_size,
        *line_height,
        *align,
        Some((box_w - 2.0 * m).max(0.0)),
        Some((box_h - 2.0 * m).max(0.0)),
    );

    // Per line, the union of its glyph images: [x0, y0, x1, y1] in raster px,
    // which at scale 1 are local box px.
    let mut lines: Vec<Option<[i32; 4]>> = Vec::new();
    each_glyph(&buffer, font_system, glyphs, 1.0, m, |line, x0, y0, image| {
        let (gw, gh) = (image.placement.width as i32, image.placement.height as i32);
        if gw <= 0 || gh <= 0 {
            return;
        }
        if lines.len() <= line {
            lines.resize(line + 1, None);
        }
        let g = [x0, y0, x0 + gw, y0 + gh];
        lines[line] = Some(match lines[line] {
            Some(u) => [u[0].min(g[0]), u[1].min(g[1]), u[2].max(g[2]), u[3].max(g[3])],
            None => g,
        });
    });

    let r = effects.outline.map_or(0, |(w, _)| w.floor() as i32);
    let (sx, sy) = effects.shadow.map_or((0, 0), |(dx, dy, _)| (dx.round() as i32, dy.round() as i32));
    let lines = lines
        .into_iter()
        .flatten()
        .filter_map(|[x0, y0, x1, y1]| {
            // The outlined shape, then its union with the shadow's copy of it.
            let (x0, y0, x1, y1) = (x0 - r, y0 - r, x1 + r, y1 + r);
            let (x0, x1) = (x0.min(x0 + sx), x1.max(x1 + sx));
            let (y0, y1) = (y0.min(y0 + sy), y1.max(y1 + sy));
            // Clipped to the box, as the render is.
            let (x0, y0) = (f64::from(x0).max(0.0), f64::from(y0).max(0.0));
            let (x1, y1) = (f64::from(x1).min(f64::from(box_w)), f64::from(y1).min(f64::from(box_h)));
            (x1 > x0 && y1 > y0).then_some(Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
        })
        .collect();
    Ok(TextInk { lines })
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
/// layout is done for the whole box, only rasterisation is windowed, and the
/// outline and shadow are pure functions of glyph coverage at fixed offsets.
/// Memory is one band of the window (plus the effect margin), never the whole box.
pub fn rasterize_text(
    layer: &Layer,
    scale: f32,
    window: TextWindow,
    fonts: &FontSet,
    mut put: impl FnMut(u32, u32, [u8; 4]),
) -> Result<()> {
    let LayerKind::Text { text, font, font_size, line_height, color, align, weight, outline, shadow } = &layer.kind
    else {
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
    let effects = Effects::of(outline.as_ref(), shadow.as_ref(), *font_size);
    let (family, weight) = fonts.face_for(font, *weight);
    let m = effects.inset() + overhang_pad(family, *font_size);

    let mut guard = fonts.inner.lock().unwrap_or_else(|p| p.into_inner());
    let Shaper { fonts: font_system, glyphs } = &mut *guard;

    // Layout at export metrics, inside the effect margin; only rasterisation is scaled.
    let buffer = layout(
        font_system,
        text,
        family,
        weight,
        *font_size,
        *line_height,
        *align,
        Some((box_w - 2.0 * m).max(0.0)),
        Some((box_h - 2.0 * m).max(0.0)),
    );

    // Effects in raster pixels: the outline is a disc of integer offsets of
    // radius `r`, the shadow one integer offset. `reach` is how far a pixel's
    // colour can depend on glyph coverage away from it.
    let stroke = effects.outline.map(|(w, c)| (w * scale, straight(c)));
    let drop =
        effects.shadow.map(|(dx, dy, c)| (((dx * scale).round() as i32, (dy * scale).round() as i32), straight(c)));
    let radius = stroke.map_or(0, |(r, _)| r.floor() as i32);
    let reach = radius + drop.map_or(0, |((sx, sy), _)| sx.abs().max(sy.abs()));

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
        each_glyph(&buffer, font_system, glyphs, scale, m, |_, x0, y0, image| {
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
        });

        if stroke.is_some() || drop.is_some() {
            // Glyph coverage over the band grown by `reach` on every side
            // (clipped to the box like the fill), then the outline (a dilation)
            // and the shadow (a shift) read from it. Every value read below is
            // at least `radius` inside this rectangle, so it does not depend
            // on where the window or band starts.
            let e = reach;
            let (wx0, wy0) = (ox - e, oy - e);
            let (ww, wh) = (window.w as i32 + 2 * e, band_h as i32 + 2 * e);
            let mut cover = vec![0f32; (ww * wh) as usize];
            each_glyph(&buffer, font_system, glyphs, scale, m, |_, x0, y0, image| {
                let (gw, gh) = (image.placement.width as i32, image.placement.height as i32);
                for gy in 0..gh {
                    let y = y0 + gy;
                    let cy = y - wy0;
                    if y < 0 || y >= out_h as i32 || cy < 0 || cy >= wh {
                        continue;
                    }
                    for gx in 0..gw {
                        let x = x0 + gx;
                        let cx = x - wx0;
                        if x < 0 || x >= out_w as i32 || cx < 0 || cx >= ww {
                            continue;
                        }
                        let i = (gy * gw + gx) as usize;
                        let a = match image.content {
                            SwashContent::Mask => image.data[i] as f32 / 255.0,
                            SwashContent::Color => image.data[i * 4 + 3] as f32 / 255.0,
                            SwashContent::SubpixelMask => continue,
                        };
                        let dst = &mut cover[(cy * ww + cx) as usize];
                        *dst = a + *dst * (1.0 - a);
                    }
                }
            });
            // The shape the shadow copies: the outlined glyphs when there is an outline.
            let shape = match stroke {
                Some((r, _)) => dilate(&cover, ww as usize, wh as usize, r),
                None => cover,
            };
            for by in 0..band_h as i32 {
                for bx in 0..window.w as i32 {
                    let (wx, wy) = (bx + e, by + e);
                    let mut under = [0f32; 4];
                    if let Some(((sx, sy), c)) = drop {
                        let a = c[3] * shape[((wy - sy) * ww + (wx - sx)) as usize];
                        under = [c[0] * a, c[1] * a, c[2] * a, a];
                    }
                    if let Some((_, c)) = stroke {
                        let a = c[3] * shape[(wy * ww + wx) as usize];
                        let inv = 1.0 - a;
                        under = [
                            c[0] * a + under[0] * inv,
                            c[1] * a + under[1] * inv,
                            c[2] * a + under[2] * inv,
                            a + under[3] * inv,
                        ];
                    }
                    // Fill over outline over shadow.
                    let dst = &mut band[(by as u32 * window.w + bx as u32) as usize];
                    let inv = 1.0 - dst[3];
                    for c in 0..4 {
                        dst[c] += under[c] * inv;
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

/// Grey-scale dilation of a `w`×`h` coverage map by the disc of integer
/// offsets within `r` (outside the map counts as empty): row `dy` of the disc
/// spans `|dx| ≤ floor(√(r² − dy²))`, and `level` holds the running
/// horizontal max over `[x − k, x + k]` for growing `k`.
fn dilate(src: &[f32], w: usize, h: usize, r: f32) -> Vec<f32> {
    let rows = r.floor() as i32;
    let half = |dy: i32| (r * r - (dy * dy) as f32).max(0.0).sqrt().floor() as i32;
    let mut out = vec![0f32; w * h];
    let mut level = src.to_vec();
    let mut next = vec![0f32; w * h];
    for k in 0..=rows {
        if k > 0 {
            for y in 0..h {
                let (cur, dst) = (&level[y * w..(y + 1) * w], &mut next[y * w..(y + 1) * w]);
                for x in 0..w {
                    let mut v = cur[x];
                    if x > 0 {
                        v = v.max(cur[x - 1]);
                    }
                    if x + 1 < w {
                        v = v.max(cur[x + 1]);
                    }
                    dst[x] = v;
                }
            }
            std::mem::swap(&mut level, &mut next);
        }
        for dy in (-rows..=rows).filter(|&dy| half(dy) == k) {
            for y in 0..h as i32 {
                let sy = y - dy;
                if sy < 0 || sy >= h as i32 {
                    continue;
                }
                let (dst, src_row) = (y as usize * w, sy as usize * w);
                for x in 0..w {
                    out[dst + x] = out[dst + x].max(level[src_row + x]);
                }
            }
        }
    }
    out
}

fn straight(c: Rgba8) -> [f32; 4] {
    [c.r as f32 / 255.0, c.g as f32 / 255.0, c.b as f32 / 255.0, c.a as f32 / 255.0]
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
                weight: 400,
                outline: None,
                shadow: None,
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
            locked: false,
            hidden: false,
            frame: None,
        }
    }

    fn ink_rows(img: &image::RgbaImage) -> Vec<u32> {
        (0..img.height()).filter(|&y| (0..img.width()).any(|x| img.get_pixel(x, y)[3] > 0)).collect()
    }

    #[test]
    fn only_bundled_fonts_are_loaded() {
        assert_eq!(
            FontSet::bundled().families(),
            ["Bebas Neue", "Inter", "Pacifico", "Playfair Display", "Space Mono"].map(String::from)
        );
    }

    #[test]
    fn weights_match_like_css() {
        let two = [400, 700];
        assert_eq!(css_weight(&two, 400), 400);
        assert_eq!(css_weight(&two, 450), 400);
        assert_eq!(css_weight(&two, 500), 400);
        assert_eq!(css_weight(&two, 600), 700);
        assert_eq!(css_weight(&two, 900), 700);
        assert_eq!(css_weight(&two, 100), 400);
        assert_eq!(css_weight(&[400], 700), 400);
        assert_eq!(css_weight(&[300, 500, 700], 400), 500);
    }

    #[test]
    fn effects_are_clamped_and_set_the_inset() {
        let red = Rgba8 { r: 255, g: 0, b: 0, a: 255 };
        let none = Effects::of(None, None, 100.0);
        assert_eq!(none.inset(), 0.0);
        let wide = Effects::of(Some(&TextOutline { width: 40.0, color: red }), None, 100.0);
        assert!((wide.inset() - 15.0).abs() < 1e-4, "{}", wide.inset());
        let thin = Effects::of(Some(&TextOutline { width: -2.0, color: red }), None, 100.0);
        assert!(thin.outline.is_none());
        let both = Effects::of(
            Some(&TextOutline { width: 4.0, color: red }),
            Some(&TextShadow { dx: -6.0, dy: f32::NAN, color: red }),
            100.0,
        );
        assert_eq!(both.inset(), 10.0);
        let far = Effects::of(None, Some(&TextShadow { dx: 1e30, dy: 3.0, color: red }), 100.0);
        assert_eq!(far.inset(), 50.0);
    }

    #[test]
    fn dilation_is_a_disc() {
        let (w, h) = (9, 9);
        let mut src = vec![0f32; w * h];
        src[4 * w + 4] = 1.0;
        let out = dilate(&src, w, h, 2.0);
        let inked: Vec<(i32, i32)> = (0..h as i32)
            .flat_map(|y| (0..w as i32).map(move |x| (x, y)))
            .filter(|&(x, y)| out[y as usize * w + x as usize] > 0.0)
            .collect();
        let want: Vec<(i32, i32)> = (0..h as i32)
            .flat_map(|y| (0..w as i32).map(move |x| (x, y)))
            .filter(|&(x, y)| (x - 4).pow(2) + (y - 4).pow(2) <= 4)
            .collect();
        assert_eq!(inked, want);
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
        assert!(fit_text_box(&layer, 100.0, &FontSet::bundled()).is_err());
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
