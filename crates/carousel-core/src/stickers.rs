//! Stickers (Phase 2, P6): our own SVGs in `assets/stickers/*.svg`, compiled
//! in like the fonts and drawn by the core into the layer box, on the same
//! windowed path as text. `currentColor` in the art is the layer's tint.
//!
//! The catalogue is not behind `engine`, so `carousel-wasm` can list it;
//! rasterising (resvg) is.
//!
//! The art is plain shapes: no `<text>` (there is no font database), no
//! raster images and no external references. Each SVG's root `color` is the
//! colour `currentColor` takes when the layer has no tint.

use serde::Serialize;

/// One sticker in the catalogue (`list_stickers`).
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StickerInfo {
    /// `LayerKind::Sticker::sticker`: 1..=`MAX_STICKER_ID_CHARS` of `[a-z0-9-]`.
    pub id: &'static str,
    pub label: &'static str,
    /// Grouping in the Stickers sheet, e.g. `"arrows"`, `"hearts"`.
    pub category: &'static str,
    /// Width / height of the art; a new sticker layer's box has this aspect.
    pub aspect: f64,
    /// The art uses `currentColor`, so `tint` changes it.
    pub tintable: bool,
}

const fn info(id: &'static str, label: &'static str, category: &'static str, w: f64, h: f64) -> StickerInfo {
    StickerInfo { id, label, category, aspect: w / h, tintable: true }
}

/// Every sticker, grouped by category. `aspect` is the art's viewBox.
pub static CATALOG: &[StickerInfo] = &[
    info("arrow-straight", "Arrow", "arrows", 120.0, 40.0),
    info("arrow-curved", "Curved arrow", "arrows", 100.0, 80.0),
    info("heart-filled", "Heart", "hearts", 100.0, 90.0),
    info("heart-outline", "Heart outline", "hearts", 100.0, 90.0),
    info("star", "Star", "stars", 100.0, 96.0),
    info("sparkle", "Sparkle", "stars", 100.0, 100.0),
    info("tape-plain", "Tape", "tape", 160.0, 48.0),
    info("tape-striped", "Striped tape", "tape", 160.0, 48.0),
    info("squiggle", "Squiggle", "doodles", 160.0, 40.0),
    info("circle-scribble", "Circle scribble", "doodles", 140.0, 100.0),
    info("underline", "Underline", "doodles", 160.0, 30.0),
    info("sun", "Sun", "doodles", 100.0, 100.0),
    info("cloud", "Cloud", "doodles", 120.0, 76.0),
    info("flower", "Flower", "doodles", 100.0, 100.0),
    info("speech-bubble", "Speech bubble", "doodles", 120.0, 100.0),
    info("check", "Check", "doodles", 100.0, 80.0),
    info("exclamation", "Exclamation", "doodles", 40.0, 100.0),
    info("smiley", "Smiley", "doodles", 100.0, 100.0),
];

/// The catalogue entry for `id`, if there is one.
pub fn sticker_info(id: &str) -> Option<&'static StickerInfo> {
    CATALOG.iter().find(|s| s.id == id)
}

/// The SVG source of every catalogue entry, by id.
#[cfg(feature = "engine")]
static ART: &[(&str, &str)] = &[
    ("arrow-straight", include_str!("../../../assets/stickers/arrow-straight.svg")),
    ("arrow-curved", include_str!("../../../assets/stickers/arrow-curved.svg")),
    ("heart-filled", include_str!("../../../assets/stickers/heart-filled.svg")),
    ("heart-outline", include_str!("../../../assets/stickers/heart-outline.svg")),
    ("star", include_str!("../../../assets/stickers/star.svg")),
    ("sparkle", include_str!("../../../assets/stickers/sparkle.svg")),
    ("tape-plain", include_str!("../../../assets/stickers/tape-plain.svg")),
    ("tape-striped", include_str!("../../../assets/stickers/tape-striped.svg")),
    ("squiggle", include_str!("../../../assets/stickers/squiggle.svg")),
    ("circle-scribble", include_str!("../../../assets/stickers/circle-scribble.svg")),
    ("underline", include_str!("../../../assets/stickers/underline.svg")),
    ("sun", include_str!("../../../assets/stickers/sun.svg")),
    ("cloud", include_str!("../../../assets/stickers/cloud.svg")),
    ("flower", include_str!("../../../assets/stickers/flower.svg")),
    ("speech-bubble", include_str!("../../../assets/stickers/speech-bubble.svg")),
    ("check", include_str!("../../../assets/stickers/check.svg")),
    ("exclamation", include_str!("../../../assets/stickers/exclamation.svg")),
    ("smiley", include_str!("../../../assets/stickers/smiley.svg")),
];

/// Side of the square tiles a sticker is rendered in. Every pixel comes from
/// the tile of the full raster that holds it, rendered with that tile's
/// integer offset, so a window equals the crop of the full render exactly.
#[cfg(feature = "engine")]
const TILE: u32 = 256;

/// Rasterise only `window` of a sticker layer's raster at `scale`, calling
/// `put(x, y, straight_rgba)` once per pixel with window-relative (x, y),
/// exactly like `text::rasterize_text`: the full raster is
/// `text::text_raster_size(layer, scale)`, the window must lie inside it, and
/// every pixel equals the same pixel of the full render. The art is
/// stretched to fill the box. An unknown sticker id puts transparent pixels
/// and logs a warning. An error for a layer that is not a sticker.
#[cfg(feature = "engine")]
pub fn rasterize_sticker(
    layer: &crate::model::Layer,
    scale: f32,
    window: crate::text::TextWindow,
    mut put: impl FnMut(u32, u32, [u8; 4]),
) -> crate::Result<()> {
    use tiny_skia::{Color, Pixmap, Transform};

    let crate::model::LayerKind::Sticker { sticker, tint } = &layer.kind else {
        return Err(crate::Error::Render(format!("layer {} is not a sticker layer", layer.id)));
    };
    crate::fill::check_window(layer, scale, window)?;
    let Some(tree) = parse(sticker, *tint)? else {
        log::warn!(target: "CarouselStudio", "sticker: unknown id {sticker:?} on layer {}, drawing nothing", layer.id);
        for y in 0..window.h {
            for x in 0..window.w {
                put(x, y, [0, 0, 0, 0]);
            }
        }
        return Ok(());
    };
    let size = tree.size();
    let sx = layer.transform.width.abs() as f32 * scale / size.width();
    let sy = layer.transform.height.abs() as f32 * scale / size.height();

    let mut tile = Pixmap::new(TILE, TILE).ok_or_else(|| crate::Error::Render("sticker tile".into()))?;
    let (x_end, y_end) = (window.x + window.w, window.y + window.h);
    for ty in (window.y / TILE..y_end.div_ceil(TILE)).map(|i| i * TILE) {
        for tx in (window.x / TILE..x_end.div_ceil(TILE)).map(|i| i * TILE) {
            tile.fill(Color::TRANSPARENT);
            // Tile origins are integers below 2^24, so exact in f32.
            let ts = Transform::from_row(sx, 0.0, 0.0, sy, -(tx as f32), -(ty as f32));
            resvg::render(&tree, ts, &mut tile.as_mut());
            for y in ty.max(window.y)..(ty + TILE).min(y_end) {
                for x in tx.max(window.x)..(tx + TILE).min(x_end) {
                    let c = tile.pixel(x - tx, y - ty).map_or([0, 0, 0, 0], |p| {
                        let c = p.demultiply();
                        [c.red(), c.green(), c.blue(), c.alpha()]
                    });
                    put(x - window.x, y - window.y, c);
                }
            }
        }
    }
    Ok(())
}

/// The parsed art for `id` with `currentColor` set to `tint` (`None` = the
/// art's own `color`), or `None` for an id not in the catalogue.
#[cfg(feature = "engine")]
fn parse(id: &str, tint: Option<crate::model::Rgba8>) -> crate::Result<Option<resvg::usvg::Tree>> {
    let Some(&(_, svg)) = ART.iter().find(|(art_id, _)| *art_id == id) else { return Ok(None) };
    let svg = match tint {
        Some(c) if c.a == 255 => svg.replace("currentColor", &format!("#{:02x}{:02x}{:02x}", c.r, c.g, c.b)),
        Some(c) => svg.replace("currentColor", &format!("rgba({},{},{},{})", c.r, c.g, c.b, c.a as f32 / 255.0)),
        None => svg.to_owned(),
    };
    // No font database: the art has no text.
    resvg::usvg::Tree::from_str(&svg, &resvg::usvg::Options::default())
        .map(Some)
        .map_err(|e| crate::Error::Render(format!("sticker {id}: {e}")))
}

#[cfg(all(test, feature = "engine"))]
mod tests {
    use super::*;
    use crate::model::{BlendMode, Layer, LayerKind, Rgba8, Transform};
    use crate::text::{TextWindow, text_raster_size};

    fn sticker_layer(id: &str, tint: Option<Rgba8>, w: f64, h: f64) -> Layer {
        Layer {
            id: "s".into(),
            kind: LayerKind::Sticker { sticker: id.into(), tint },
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

    fn render(layer: &Layer, scale: f32, win: TextWindow) -> image::RgbaImage {
        let mut out = image::RgbaImage::new(win.w, win.h);
        rasterize_sticker(layer, scale, win, |x, y, px| out.put_pixel(x, y, image::Rgba(px))).unwrap();
        out
    }

    fn full(layer: &Layer, scale: f32) -> image::RgbaImage {
        let (w, h) = text_raster_size(layer, scale);
        render(layer, scale, TextWindow { x: 0, y: 0, w, h })
    }

    #[test]
    fn catalogue_and_art_match_and_the_art_is_plain_shapes() {
        assert!((15..=20).contains(&CATALOG.len()));
        assert_eq!(CATALOG.len(), ART.len());
        for (s, (id, svg)) in CATALOG.iter().zip(ART) {
            assert_eq!(s.id, *id);
            assert!(s.id.len() <= crate::model::MAX_STICKER_ID_CHARS);
            assert!(s.id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'), "{}", s.id);
            for banned in ["<text", "<image", "href", "<style", "<script", "<foreignObject"] {
                assert!(!svg.contains(banned), "{id} has {banned}");
            }
            assert_eq!(s.tintable, svg.contains("currentColor"), "{id}");
            let tree = parse(id, None).unwrap().unwrap();
            let size = tree.size();
            assert!((s.aspect - f64::from(size.width() / size.height())).abs() < 1e-6, "{id} aspect");
        }
        let mut ids: Vec<_> = CATALOG.iter().map(|s| s.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), CATALOG.len(), "ids are unique");
    }

    #[test]
    fn every_sticker_renders_something() {
        for s in CATALOG {
            let l = sticker_layer(s.id, None, 120.0 * s.aspect, 120.0);
            let img = full(&l, 1.0);
            let inked = img.pixels().filter(|p| p[3] > 0).count();
            let total = (img.width() * img.height()) as usize;
            assert!(inked * 20 > total, "{}: only {inked} of {total} pixels inked", s.id);
        }
    }

    #[test]
    fn a_window_equals_the_crop_of_the_full_render() {
        // Larger than a tile, at two scales, with windows that straddle tiles.
        for (id, scale) in [("heart-filled", 1.0), ("tape-striped", 1.0), ("sun", 0.73)] {
            let l = sticker_layer(id, Some(Rgba8 { r: 10, g: 120, b: 200, a: 255 }), 601.3, 455.8);
            let whole = full(&l, scale);
            let (w, h) = whole.dimensions();
            for win in [
                TextWindow { x: 0, y: 0, w: 1, h: 1 },
                TextWindow { x: 200, y: 190, w: 130, h: 140 },
                TextWindow { x: w - 77, y: h / 3, w: 77, h: h - h / 3 },
            ] {
                let crop = image::imageops::crop_imm(&whole, win.x, win.y, win.w, win.h).to_image();
                assert_eq!(render(&l, scale, win), crop, "{id} at {scale}, {win:?}");
            }
        }
    }

    #[test]
    fn tint_replaces_current_color_and_none_keeps_the_art_colour() {
        let centre = |tint| {
            let l = sticker_layer("heart-filled", tint, 100.0, 90.0);
            full(&l, 1.0).get_pixel(50, 45).0
        };
        assert_eq!(centre(None), [0xe6, 0x39, 0x46, 255], "the art's own colour");
        assert_eq!(centre(Some(Rgba8 { r: 0, g: 128, b: 255, a: 255 })), [0, 128, 255, 255]);
        let [_, _, _, a] = centre(Some(Rgba8 { r: 0, g: 128, b: 255, a: 128 }));
        assert!(a.abs_diff(128) <= 1, "a translucent tint: {a}");
        // Untinted parts keep their colour: the flower's centre.
        let l = sticker_layer("flower", Some(Rgba8::BLACK), 100.0, 100.0);
        assert_eq!(full(&l, 1.0).get_pixel(50, 50).0, [0xff, 0xd1, 0x66, 255]);
    }

    #[test]
    fn unknown_ids_draw_nothing_and_other_kinds_are_errors() {
        let l = sticker_layer("no-such-sticker", None, 50.0, 50.0);
        assert!(full(&l, 1.0).pixels().all(|p| p.0 == [0, 0, 0, 0]));
        let mut shape = l.clone();
        shape.kind = LayerKind::Shape { shape: crate::model::ShapeKind::Rect, fill: Rgba8::WHITE };
        assert!(rasterize_sticker(&shape, 1.0, TextWindow { x: 0, y: 0, w: 1, h: 1 }, |_, _, _| {}).is_err());
        assert!(rasterize_sticker(&l, 1.0, TextWindow { x: 0, y: 0, w: 51, h: 1 }, |_, _, _| {}).is_err());
    }
}
