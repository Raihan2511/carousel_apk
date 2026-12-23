//! LANE A1. Rasterise slides with tiny-skia using `geometry` only.
//!
//! Slides and the reference panorama share ONE drawing path, [`draw_layers`];
//! they differ only in the world→target affine (an integer translation) and
//! the target size.
//!
//! Each layer is first rasterised into its own pixmap whose origin is the
//! integer world corner of the layer's bounds (clipped to the world), then
//! composited onto the target at an integer offset. That layer raster never
//! depends on which target it is going to, so a slide and the matching crop of
//! the panorama are identical by construction. Drawing straight onto the
//! target would not be: tiny-skia samples patterns in f32 device coordinates
//! (which differ by `i·1080`) and chops edges at the target's border, and both
//! change the low bits of seam-crossing pixels.

use std::borrow::Cow;
use std::sync::Arc;

use tiny_skia::{FillRule, FilterQuality, Mask, Paint, PathBuilder, Pattern, Pixmap, PixmapRef, SpreadMode};

use crate::error::{Error, Result};
use crate::geometry::{self, Affine, PathCmd};
use crate::model::{BlendMode, ImageAdjust, Layer, LayerKind, Mask as ModelMask, Project, Rgba8, ShapeKind};
use crate::platform::ImageProvider;
use crate::text::{self, FontSet, TextWindow};
use crate::{adjust, fill, frame, stickers};

/// Render slide `index` (0-based) at export size. Decodes only layers on that
/// slide, at `geometry::required_decode_size`. Output is premultiplied sRGB.
pub fn render_slide(
    project: &Project,
    index: u32,
    images: &dyn ImageProvider,
    fonts: &FontSet,
) -> Result<tiny_skia::Pixmap> {
    if index >= project.slide_count {
        return Err(Error::Render(format!("slide {index} out of range (project has {})", project.slide_count)));
    }
    let (w, h) = project.aspect.slide_size();
    let layers = geometry::layers_on_slide(project, index);
    draw_layers(project, &layers, geometry::world_to_slide(project.aspect, index), w, h, images, fonts)
}

/// TEST ONLY reference for the seam test (T2): the whole world in one pass.
/// Uses lots of memory on purpose; never call from the app.
pub fn render_reference_panorama(
    project: &Project,
    images: &dyn ImageProvider,
    fonts: &FontSet,
) -> Result<tiny_skia::Pixmap> {
    let (w, h) = geometry::world_size(project);
    // Every layer that touches any slide, still bottom first.
    let mut layers: Vec<usize> = (0..project.slide_count).flat_map(|i| geometry::layers_on_slide(project, i)).collect();
    layers.sort_unstable();
    layers.dedup();
    draw_layers(project, &layers, Affine::IDENTITY, w, h, images, fonts)
}

/// Straight-alpha RGBA8 → premultiplied pixmap. Exact inverse of
/// [`pixmap_to_rgba`] for opaque pixels.
pub fn rgba_to_pixmap(img: &image::RgbaImage) -> Result<Pixmap> {
    let mut pixmap = Pixmap::new(img.width(), img.height())
        .ok_or_else(|| Error::Render(format!("bad image size {}x{}", img.width(), img.height())))?;
    for (dst, src) in pixmap.pixels_mut().iter_mut().zip(img.pixels()) {
        let [r, g, b, a] = src.0;
        *dst = tiny_skia::ColorU8::from_rgba(r, g, b, a).premultiply();
    }
    Ok(pixmap)
}

/// Premultiplied pixmap → straight-alpha RGBA8 (for PNG/JPEG encoding).
pub fn pixmap_to_rgba(pixmap: &Pixmap) -> image::RgbaImage {
    let mut img = image::RgbaImage::new(pixmap.width(), pixmap.height());
    for (dst, src) in img.pixels_mut().zip(pixmap.pixels()) {
        let c = src.demultiply();
        *dst = image::Rgba([c.red(), c.green(), c.blue(), c.alpha()]);
    }
    img
}

/// A core-drawn layer's local box at `scale` (1.0 = export size) as a
/// straight-alpha RGBA image of `text::text_raster_size(layer, scale)`, for
/// the editor's `render_layer_preview`: text, sticker or fill, the same
/// pixels export draws. An error for an image or shape layer, and rather
/// than allocate more than `text::MAX_TEXT_PIXELS`.
pub fn layer_preview(layer: &Layer, scale: f32, fonts: &FontSet) -> Result<image::RgbaImage> {
    match &layer.kind {
        LayerKind::Text { .. } => text::render_text_layer(layer, scale, fonts),
        LayerKind::Sticker { .. } => {
            full_raster(layer, scale, |win, put| stickers::rasterize_sticker(layer, scale, win, put))
        }
        LayerKind::Fill { .. } => full_raster(layer, scale, |win, put| fill::rasterize_fill(layer, scale, win, put)),
        LayerKind::Image { .. } | LayerKind::Shape { .. } => {
            Err(Error::Render(format!("layer {} is not drawn by the core in the preview", layer.id)))
        }
    }
}

/// The whole raster of a windowed rasteriser (`rasterize_sticker`,
/// `rasterize_fill`), with `render_text_layer`'s checks.
fn full_raster(
    layer: &Layer,
    scale: f32,
    rasterize: impl FnOnce(TextWindow, &mut dyn FnMut(u32, u32, [u8; 4])) -> Result<()>,
) -> Result<image::RgbaImage> {
    if !(scale.is_finite() && scale > 0.0) {
        return Err(Error::Render(format!("layer {}: scale {scale} must be positive", layer.id)));
    }
    let (w, h) = text::text_raster_size(layer, scale);
    if w as u64 * h as u64 > text::MAX_TEXT_PIXELS {
        return Err(Error::Render(format!(
            "layer {}: raster {w}x{h} at scale {scale} is too large (limit {} pixels)",
            layer.id,
            text::MAX_TEXT_PIXELS
        )));
    }
    let mut out = image::RgbaImage::new(w, h);
    rasterize(TextWindow { x: 0, y: 0, w, h }, &mut |x, y, px| out.put_pixel(x, y, image::Rgba(px)))?;
    Ok(out)
}

/// The single drawing path. `world_to_target` must be an integer translation.
fn draw_layers(
    project: &Project,
    layer_indices: &[usize],
    world_to_target: Affine,
    width: u32,
    height: u32,
    images: &dyn ImageProvider,
    fonts: &FontSet,
) -> Result<Pixmap> {
    let (tx, ty) = integer_offset(world_to_target)?;
    let mut target =
        Pixmap::new(width, height).ok_or_else(|| Error::Render(format!("bad target size {width}x{height}")))?;
    target.fill(color(project.background));

    let (world_w, world_h) = geometry::world_size(project);
    for &i in layer_indices {
        let layer = &project.layers[i];
        let Some(raster) = rasterize_layer(layer, world_w, world_h, images, fonts)? else { continue };
        composite(&mut target, &raster, raster.x as i64 + tx, raster.y as i64 + ty, layer)?;
    }
    Ok(target)
}

/// Draws `raster` with its top-left at integer target pixel (x, y), applying
/// the layer's opacity and blend mode.
///
/// Clips to the target here rather than via `Pixmap::draw_pixmap`: tiny-skia
/// 0.11 rounds a negative rect origin toward zero (`floor(x) + 0.5` cast to
/// i32), which paints one extra column/row whenever a layer starts left of or
/// above the target, i.e. on every slide after a seam-crossing layer.
fn composite(target: &mut Pixmap, raster: &LayerRaster, x: i64, y: i64, layer: &Layer) -> Result<()> {
    let x0 = x.max(0);
    let y0 = y.max(0);
    let x1 = (x + raster.pixmap.width() as i64).min(target.width() as i64);
    let y1 = (y + raster.pixmap.height() as i64).min(target.height() as i64);
    if x1 <= x0 || y1 <= y0 {
        return Ok(());
    }
    // All four edges are non-negative integers below 2^24, so exact in f32.
    let rect = tiny_skia::Rect::from_ltrb(x0 as f32, y0 as f32, x1 as f32, y1 as f32)
        .ok_or_else(|| Error::Render("composite rect".into()))?;
    let paint = Paint {
        // Integer translation: nearest is an exact copy.
        shader: Pattern::new(
            raster.pixmap.as_ref(),
            SpreadMode::Pad,
            FilterQuality::Nearest,
            layer.opacity.clamp(0.0, 1.0),
            tiny_skia::Transform::from_translate(x as f32, y as f32),
        ),
        blend_mode: blend_mode(layer.blend),
        anti_alias: false,
        force_hq_pipeline: false,
    };
    target.fill_rect(rect, &paint, tiny_skia::Transform::identity(), None);
    Ok(())
}

/// A layer drawn in isolation, placed at integer world position (x, y).
struct LayerRaster {
    x: u32,
    y: u32,
    pixmap: Pixmap,
}

/// Draws one layer (content, crop, mask, filter, frame; no opacity or blend)
/// into a pixmap covering its world bounds clipped to the world. Independent
/// of the target.
///
/// The order is the contract draw.ts mirrors (`frame.rs`):
/// 1. clip = the mask ∩ the frame's `clip` (even-odd);
/// 2. the content (an image after `adjust::blur_source` when blurred);
/// 3. the filter table, on this raster (image layers with a filter only);
/// 4. the frame's `paper` (even-odd) in `Frame::color`, under the same clip.
///
/// Each step is a pure function of this raster or of the source image, so
/// the raster stays seam-exact. With no frame, filter or blur, steps 1–2
/// are exactly the Slice B drawing and steps 3–4 do nothing.
fn rasterize_layer(
    layer: &Layer,
    world_w: u32,
    world_h: u32,
    images: &dyn ImageProvider,
    fonts: &FontSet,
) -> Result<Option<LayerRaster>> {
    let t = &layer.transform;
    if layer.opacity.is_nan() || layer.opacity <= 0.0 || t.width == 0.0 || t.height == 0.0 {
        return Ok(None);
    }
    let b = geometry::layer_world_bounds(t);
    let x0 = b.x.floor().max(0.0);
    let y0 = b.y.floor().max(0.0);
    let x1 = (b.x + b.w).ceil().min(world_w as f64);
    let y1 = (b.y + b.h).ceil().min(world_h as f64);
    if !(x1 > x0 && y1 > y0) {
        return Ok(None);
    }
    let (x0, y0) = (x0 as u32, y0 as u32);
    let (w, h) = (x1 as u32 - x0, y1 as u32 - y0);
    let mut pixmap = Pixmap::new(w, h).ok_or_else(|| Error::Render(format!("layer {} too large", layer.id)))?;

    let world_to_raster = Affine::translate(-(x0 as f64), -(y0 as f64));
    let local = geometry::layer_local_to_world(t).then(world_to_raster);

    // 1. The clip: the mask, then the frame's clip intersected with it.
    let frame = layer.frame.as_ref().map(|f| (f, frame::frame_geometry(f, layer.mask.as_ref(), t.width, t.height)));
    let mut mask = match geometry::layer_mask_path(layer) {
        Some(cmds) => {
            let mut m = Mask::new(w, h).ok_or_else(|| Error::Render("mask alloc".into()))?;
            if let Some(path) = to_path(&cmds) {
                m.fill_path(&path, FillRule::Winding, true, to_skia(local));
            }
            Some(m)
        }
        None => None,
    };
    if let Some(cmds) = frame.as_ref().and_then(|(_, g)| g.clip.as_deref()) {
        let path = to_path(cmds);
        match (&mut mask, path) {
            (Some(m), Some(path)) => m.intersect_path(&path, FillRule::EvenOdd, true, to_skia(local)),
            (None, Some(path)) => {
                let mut m = Mask::new(w, h).ok_or_else(|| Error::Render("mask alloc".into()))?;
                m.fill_path(&path, FillRule::EvenOdd, true, to_skia(local));
                mask = Some(m);
            }
            // A clip with no area shows nothing, as an empty mask path does.
            (_, None) => mask = Some(Mask::new(w, h).ok_or_else(|| Error::Render("mask alloc".into()))?),
        }
    }

    let box_path = PathBuilder::from_rect(
        tiny_skia::Rect::from_xywh(0.0, 0.0, t.width.abs() as f32, t.height.abs() as f32)
            .ok_or_else(|| Error::Render(format!("layer {} has a degenerate box", layer.id)))?,
    );

    // 2. The content.
    match &layer.kind {
        LayerKind::Image { asset, src_width, src_height, crop, adjust: image_adjust } => {
            let (need_w, need_h) = geometry::layer_decode_size(layer)
                .ok_or_else(|| Error::Render(format!("layer {}: no decode size", layer.id)))?;
            let mut img = images.image_for(asset, need_w, need_h)?;
            let blur = image_adjust.map_or(0.0, |a| a.blur);
            if blur > 0.0 {
                // The cache may hand back a larger decode: `blur_source`
                // resamples to exactly the blur size first, as the preview does.
                let size = geometry::blur_source_size(*src_width, *src_height, blur);
                img = Arc::new(adjust::blur_source(&img, size, blur));
            }
            let bytes = premultiplied(&img)?;
            let src = PixmapRef::from_bytes(&bytes, img.width(), img.height())
                .ok_or_else(|| Error::Render(format!("bad image size {}x{}", img.width(), img.height())))?;
            let to_raster = geometry::image_to_world(t, crop, img.width(), img.height()).then(world_to_raster);
            let paint = Paint {
                shader: Pattern::new(src, SpreadMode::Pad, FilterQuality::Bilinear, 1.0, to_skia(to_raster)),
                anti_alias: true,
                ..Paint::default()
            };
            fill_local(&mut pixmap, &box_path, &paint, local, FillRule::Winding, mask.as_ref())?;
        }
        LayerKind::Shape { shape, fill } => {
            let mut paint = Paint::default();
            paint.set_color(color(*fill));
            paint.anti_alias = true;
            let path = match shape {
                ShapeKind::Rect => Some(box_path),
                // Same curve as an ellipse mask, so Konva draws it identically.
                ShapeKind::Ellipse => to_path(&geometry::mask_path(&ModelMask::Ellipse, t.width, t.height)),
            };
            if let Some(path) = path {
                fill_local(&mut pixmap, &path, &paint, local, FillRule::Winding, mask.as_ref())?;
            }
        }
        LayerKind::Text { .. } => draw_windowed(&mut pixmap, layer, local, &box_path, mask.as_ref(), |win, put| {
            text::rasterize_text(layer, 1.0, win, fonts, put)
        })?,
        LayerKind::Sticker { .. } => draw_windowed(&mut pixmap, layer, local, &box_path, mask.as_ref(), |win, put| {
            stickers::rasterize_sticker(layer, 1.0, win, put)
        })?,
        LayerKind::Fill { .. } => draw_windowed(&mut pixmap, layer, local, &box_path, mask.as_ref(), |win, put| {
            fill::rasterize_fill(layer, 1.0, win, put)
        })?,
    }

    // 3. The filter, on this layer's pixels only.
    if let LayerKind::Image { adjust: Some(ImageAdjust { filter: Some(filter), amount, .. }), .. } = &layer.kind {
        adjust::apply_lut_in_place(&mut pixmap, &adjust::filter_lut(*filter, *amount));
    }

    // 4. The frame's paper, under the same clip.
    if let Some((f, g)) = &frame
        && let Some(paper) = to_path(&g.paper)
    {
        let mut paint = Paint::default();
        paint.set_color(color(f.color));
        paint.anti_alias = true;
        fill_local(&mut pixmap, &paper, &paint, local, FillRule::EvenOdd, mask.as_ref())?;
    }
    Ok(Some(LayerRaster { x: x0, y: y0, pixmap }))
}

/// Draws a core-rasterised layer (text, sticker, fill) into its layer
/// raster: `rasterize` fills a window of the box's raster at scale 1, which
/// is then mapped into the box like an image.
///
/// Only the part of the box this raster can show is rasterised, so a box
/// enlarged far past the world costs no more than the world. The window
/// depends only on the layer and the world, never on the target slide, which
/// keeps slides identical to the panorama.
fn draw_windowed(
    pixmap: &mut Pixmap,
    layer: &Layer,
    local: Affine,
    box_path: &tiny_skia::Path,
    mask: Option<&Mask>,
    rasterize: impl FnOnce(TextWindow, &mut dyn FnMut(u32, u32, [u8; 4])) -> Result<()>,
) -> Result<()> {
    let Some(win) = text_window(layer, local, pixmap.width(), pixmap.height())? else { return Ok(()) };
    let mut src =
        Pixmap::new(win.w, win.h).ok_or_else(|| Error::Render(format!("layer {}: window {win:?}", layer.id)))?;
    let row = win.w as usize;
    let px = src.pixels_mut();
    rasterize(win, &mut |x, y, [r, g, b, a]| {
        px[y as usize * row + x as usize] = tiny_skia::ColorU8::from_rgba(r, g, b, a).premultiply();
    })?;
    // At scale 1.0 a bitmap pixel is a local unit, offset by the window.
    let to_raster = Affine::translate(win.x as f64, win.y as f64).then(local);
    let paint = Paint {
        shader: Pattern::new(src.as_ref(), SpreadMode::Pad, FilterQuality::Bilinear, 1.0, to_skia(to_raster)),
        anti_alias: true,
        ..Paint::default()
    };
    fill_local(pixmap, box_path, &paint, local, FillRule::Winding, mask)
}

/// Pixels of the text box (at scale 1) that can land in a `w`×`h` layer
/// raster, plus a margin for bilinear sampling. `None` if none can.
fn text_window(layer: &Layer, local_to_raster: Affine, w: u32, h: u32) -> Result<Option<text::TextWindow>> {
    /// Bilinear reads one pixel either side; two keeps edge samples unpadded.
    const MARGIN: f64 = 2.0;
    let inv = local_to_raster
        .invert()
        .ok_or_else(|| Error::Render(format!("layer {}: transform is not invertible", layer.id)))?;
    let corners = [(0.0, 0.0), (w as f64, 0.0), (0.0, h as f64), (w as f64, h as f64)].map(|(x, y)| inv.apply(x, y));
    let (box_w, box_h) = text::text_raster_size(layer, 1.0);
    let lo = |i: usize| corners.iter().map(|c| if i == 0 { c.0 } else { c.1 }).fold(f64::INFINITY, f64::min);
    let hi = |i: usize| corners.iter().map(|c| if i == 0 { c.0 } else { c.1 }).fold(f64::NEG_INFINITY, f64::max);
    let x0 = (lo(0) - MARGIN).floor().max(0.0);
    let y0 = (lo(1) - MARGIN).floor().max(0.0);
    let x1 = (hi(0) + MARGIN).ceil().min(box_w as f64);
    let y1 = (hi(1) + MARGIN).ceil().min(box_h as f64);
    if !(x1 > x0 && y1 > y0) {
        return Ok(None);
    }
    Ok(Some(text::TextWindow { x: x0 as u32, y: y0 as u32, w: (x1 - x0) as u32, h: (y1 - y0) as u32 }))
}

/// Fills a path given in the layer's local box, mapped by `local_to_raster`.
///
/// The path is moved into raster space first and filled with the identity:
/// tiny-skia post-concatenates a fill's transform onto the shader's, so
/// passing `local_to_raster` to `fill_path` would apply it to the pattern a
/// second time. This way a pattern's transform is exactly the
/// `geometry::image_to_world(..)` (or local) map, as the preview uses it.
fn fill_local(
    pixmap: &mut Pixmap,
    local_path: &tiny_skia::Path,
    paint: &Paint,
    local_to_raster: Affine,
    rule: FillRule,
    mask: Option<&Mask>,
) -> Result<()> {
    let Some(path) = local_path.clone().transform(to_skia(local_to_raster)) else {
        return Err(Error::Render("layer transform is not finite".into()));
    };
    pixmap.fill_path(&path, paint, rule, tiny_skia::Transform::identity(), mask);
    Ok(())
}

/// Pixels as a premultiplied pixmap. Opaque images (every photo) are already
/// premultiplied, so they are borrowed instead of copied.
fn premultiplied(img: &image::RgbaImage) -> Result<Cow<'_, [u8]>> {
    if img.pixels().all(|p| p[3] == 255) {
        Ok(Cow::Borrowed(img.as_raw()))
    } else {
        Ok(Cow::Owned(rgba_to_pixmap(img)?.take()))
    }
}

fn integer_offset(m: Affine) -> Result<(i64, i64)> {
    let is_int_translation =
        m.a == 1.0 && m.b == 0.0 && m.c == 0.0 && m.d == 1.0 && m.e == m.e.trunc() && m.f == m.f.trunc();
    if !is_int_translation {
        return Err(Error::Render(format!("world→target must be an integer translation, got {:?}", m.to_array())));
    }
    Ok((m.e as i64, m.f as i64))
}

fn to_skia(m: Affine) -> tiny_skia::Transform {
    tiny_skia::Transform::from_row(m.a as f32, m.b as f32, m.c as f32, m.d as f32, m.e as f32, m.f as f32)
}

fn to_path(cmds: &[PathCmd]) -> Option<tiny_skia::Path> {
    let mut pb = PathBuilder::new();
    for cmd in cmds {
        match *cmd {
            PathCmd::MoveTo { x, y } => pb.move_to(x as f32, y as f32),
            PathCmd::LineTo { x, y } => pb.line_to(x as f32, y as f32),
            PathCmd::CubicTo { x1, y1, x2, y2, x, y } => {
                pb.cubic_to(x1 as f32, y1 as f32, x2 as f32, y2 as f32, x as f32, y as f32)
            }
            PathCmd::Close => pb.close(),
        }
    }
    pb.finish()
}

fn color(c: Rgba8) -> tiny_skia::Color {
    tiny_skia::Color::from_rgba8(c.r, c.g, c.b, c.a)
}

fn blend_mode(b: BlendMode) -> tiny_skia::BlendMode {
    match b {
        BlendMode::Normal => tiny_skia::BlendMode::SourceOver,
        BlendMode::Multiply => tiny_skia::BlendMode::Multiply,
        BlendMode::Screen => tiny_skia::BlendMode::Screen,
        BlendMode::Overlay => tiny_skia::BlendMode::Overlay,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::model::{Aspect, AssetId, CropRect, Transform};

    /// One in-memory image for every asset id, returned at full size.
    struct OneImage(Arc<image::RgbaImage>);

    impl ImageProvider for OneImage {
        fn image_for(&self, _: &AssetId, _: u32, _: u32) -> Result<Arc<image::RgbaImage>> {
            Ok(self.0.clone())
        }
    }

    const RED: [u8; 4] = [255, 0, 0, 255];
    const GREEN: [u8; 4] = [0, 255, 0, 255];
    const BLUE: [u8; 4] = [0, 0, 255, 255];
    const WHITE: [u8; 4] = [255, 255, 255, 255];

    /// 2×2 quadrants of `px`-pixel blocks: red, green / blue, white.
    fn quadrants(px: u32) -> OneImage {
        OneImage(Arc::new(image::RgbaImage::from_fn(2 * px, 2 * px, |x, y| {
            image::Rgba(match (x < px, y < px) {
                (true, true) => RED,
                (false, true) => GREEN,
                (true, false) => BLUE,
                (false, false) => WHITE,
            })
        })))
    }

    fn tf(cx: f64, cy: f64, w: f64, h: f64, rot: f64, flip_x: bool, flip_y: bool) -> Transform {
        Transform { cx, cy, width: w, height: h, rotation_deg: rot, flip_x, flip_y }
    }

    fn image_layer(t: Transform, crop: CropRect) -> Layer {
        Layer {
            id: "img".into(),
            kind: LayerKind::Image { asset: AssetId("a".into()), src_width: 100, src_height: 100, crop, adjust: None },
            transform: t,
            opacity: 1.0,
            blend: BlendMode::Normal,
            mask: None,
            locked: false,
            hidden: false,
            frame: None,
        }
    }

    fn project(layers: Vec<Layer>) -> Project {
        let mut p = Project::new("p", Aspect::Portrait4x5, 3);
        p.background = Rgba8::BLACK;
        p.layers = layers;
        p
    }

    fn px(p: &Pixmap, x: u32, y: u32) -> [u8; 4] {
        let c = p.pixel(x, y).unwrap().demultiply();
        [c.red(), c.green(), c.blue(), c.alpha()]
    }

    fn slide(p: &Project, i: u32, images: &dyn ImageProvider) -> Pixmap {
        render_slide(p, i, images, &FontSet::bundled()).unwrap()
    }

    #[test]
    fn image_is_placed_unflipped() {
        let p = project(vec![image_layer(tf(540.0, 675.0, 400.0, 400.0, 0.0, false, false), CropRect::FULL)]);
        let s = slide(&p, 0, &quadrants(50));
        assert_eq!(px(&s, 400, 520), RED);
        assert_eq!(px(&s, 680, 520), GREEN);
        assert_eq!(px(&s, 400, 830), BLUE);
        assert_eq!(px(&s, 680, 830), WHITE);
        assert_eq!(px(&s, 330, 675), [0, 0, 0, 255], "outside the box is background");
    }

    #[test]
    fn flips_mirror_the_image_once() {
        let p = project(vec![image_layer(tf(540.0, 675.0, 400.0, 400.0, 0.0, true, false), CropRect::FULL)]);
        let s = slide(&p, 0, &quadrants(50));
        assert_eq!(px(&s, 400, 520), GREEN);
        assert_eq!(px(&s, 680, 520), RED);
        let p = project(vec![image_layer(tf(540.0, 675.0, 400.0, 400.0, 0.0, false, true), CropRect::FULL)]);
        let s = slide(&p, 0, &quadrants(50));
        assert_eq!(px(&s, 400, 520), BLUE);
        assert_eq!(px(&s, 400, 830), RED);
    }

    #[test]
    fn rotation_is_clockwise_and_applied_once() {
        let p = project(vec![image_layer(tf(540.0, 675.0, 400.0, 400.0, 90.0, false, false), CropRect::FULL)]);
        let s = slide(&p, 0, &quadrants(50));
        // Clockwise quarter turn: top-left (red) goes to top-right.
        assert_eq!(px(&s, 680, 520), RED);
        assert_eq!(px(&s, 400, 520), BLUE);
        assert_eq!(px(&s, 680, 830), GREEN);
    }

    #[test]
    fn crop_shows_only_the_source_rect() {
        let crop = CropRect { x: 0.5, y: 0.0, w: 0.5, h: 0.5 };
        let p = project(vec![image_layer(tf(540.0, 675.0, 400.0, 400.0, 0.0, false, false), crop)]);
        let s = slide(&p, 0, &quadrants(50));
        for (x, y) in [(360, 500), (720, 500), (360, 860), (720, 860), (540, 675)] {
            assert_eq!(px(&s, x, y), GREEN, "({x},{y})");
        }
    }

    #[test]
    fn ellipse_mask_clips_corners() {
        let mut l = image_layer(tf(540.0, 675.0, 400.0, 400.0, 0.0, false, false), CropRect::FULL);
        l.mask = Some(ModelMask::Ellipse);
        let s = slide(&project(vec![l]), 0, &quadrants(50));
        assert_eq!(px(&s, 345, 480), [0, 0, 0, 255], "corner is masked out");
        assert_eq!(px(&s, 450, 560), RED, "inside the ellipse");
    }

    #[test]
    fn opacity_and_blend_apply_at_composite() {
        let mut white = image_layer(tf(540.0, 675.0, 400.0, 400.0, 0.0, false, false), CropRect::FULL);
        white.kind = LayerKind::Shape { shape: ShapeKind::Rect, fill: Rgba8::WHITE };
        white.opacity = 0.5;
        let s = slide(&project(vec![white.clone()]), 0, &quadrants(1));
        let [r, g, b, a] = px(&s, 540, 675);
        assert!((127..=128).contains(&r) && r == g && g == b && a == 255, "{:?}", [r, g, b, a]);

        // White multiplied over black stays black.
        white.opacity = 1.0;
        white.blend = BlendMode::Multiply;
        assert_eq!(px(&slide(&project(vec![white.clone()]), 0, &quadrants(1)), 540, 675), [0, 0, 0, 255]);
        white.blend = BlendMode::Screen;
        assert_eq!(px(&slide(&project(vec![white]), 0, &quadrants(1)), 540, 675), WHITE);
    }

    #[test]
    fn layer_starting_left_of_a_slide_paints_no_extra_column() {
        // World x ∈ [880, 1280): slide 1 columns 0..200.
        let mut l = image_layer(tf(1080.0, 675.0, 400.0, 400.0, 0.0, false, false), CropRect::FULL);
        l.kind = LayerKind::Shape { shape: ShapeKind::Rect, fill: Rgba8::WHITE };
        let s = slide(&project(vec![l]), 1, &quadrants(1));
        assert_eq!(px(&s, 199, 675), WHITE);
        assert_eq!(px(&s, 200, 675), [0, 0, 0, 255]);
    }

    #[test]
    fn slide_out_of_range_is_an_error() {
        let p = project(Vec::new());
        assert!(render_slide(&p, 3, &quadrants(1), &FontSet::bundled()).is_err());
    }

    #[test]
    fn layer_preview_dispatches_text_sticker_and_fill_at_the_text_raster_size() {
        let fonts = FontSet::bundled();
        let mut l = image_layer(tf(0.0, 0.0, 300.5, 100.2, 0.0, false, false), CropRect::FULL);
        assert!(layer_preview(&l, 1.0, &fonts).is_err(), "images are not core-drawn previews");
        l.kind = LayerKind::Shape { shape: ShapeKind::Rect, fill: Rgba8::WHITE };
        assert!(layer_preview(&l, 1.0, &fonts).is_err(), "nor are shapes");

        l.kind = LayerKind::Text {
            text: "Hi".into(),
            font: "Inter".into(),
            font_size: 48.0,
            line_height: 1.2,
            color: Rgba8::BLACK,
            align: crate::model::TextAlign::Left,
            weight: 400,
            outline: None,
            shadow: None,
        };
        assert_eq!(layer_preview(&l, 0.5, &fonts).unwrap(), text::render_text_layer(&l, 0.5, &fonts).unwrap());

        l.kind = LayerKind::Sticker { sticker: "heart".into(), tint: None };
        assert_eq!(layer_preview(&l, 0.5, &fonts).unwrap().dimensions(), text::text_raster_size(&l, 0.5));
        l.kind = LayerKind::Fill { fill: crate::model::Fill::Paper { base: Rgba8::WHITE, seed: 1 } };
        assert_eq!(layer_preview(&l, 1.0, &fonts).unwrap().dimensions(), (301, 101));
        assert!(layer_preview(&l, 0.0, &fonts).is_err());
        assert!(layer_preview(&l, f32::NAN, &fonts).is_err());
    }

    // ---- Slice C: frames, filters, blur, stickers, fills ---------------------

    use crate::model::{Fill, FilterId, Frame, FrameStyle};

    const PHOTO: [u8; 4] = [40, 160, 90, 255];
    const PAPER: Rgba8 = Rgba8 { r: 250, g: 245, b: 235, a: 255 };
    const BLACK: [u8; 4] = [0, 0, 0, 255];

    /// One flat colour for every asset id.
    fn flat(c: [u8; 4]) -> OneImage {
        OneImage(Arc::new(image::RgbaImage::from_pixel(64, 64, image::Rgba(c))))
    }

    fn with_adjust(mut l: Layer, adj: ImageAdjust) -> Layer {
        if let LayerKind::Image { adjust, .. } = &mut l.kind {
            *adjust = Some(adj);
        }
        l
    }

    /// Coverage of `cmds` (local box px) on a `w × h` mask, as render.rs fills it.
    fn coverage(cmds: &[PathCmd], rule: FillRule, w: u32, h: u32) -> Mask {
        let mut m = Mask::new(w, h).unwrap();
        if let Some(p) = to_path(cmds) {
            m.fill_path(&p, rule, true, tiny_skia::Transform::identity());
        }
        m
    }

    #[test]
    fn frames_clip_and_paper_follow_the_contract_for_every_style_and_mask() {
        // Box at whole world pixels: local (x, y) = world (340 + x, 525 + y).
        let (w, h) = (400u32, 300u32);
        let masks = [
            None,
            Some(ModelMask::RoundedRect { radius: 40.0 }),
            Some(ModelMask::Ellipse),
            Some(ModelMask::Arch),
            Some(ModelMask::Blob { variant: 0 }),
            Some(ModelMask::Blob { variant: 1 }),
            Some(ModelMask::Blob { variant: 2 }),
        ];
        for style in [FrameStyle::Thin, FrameStyle::Film, FrameStyle::Polaroid, FrameStyle::Torn] {
            for mask in &masks {
                let frame = Frame { style, color: PAPER, size: 0.1 };
                let mut l = image_layer(tf(540.0, 675.0, w as f64, h as f64, 0.0, false, false), CropRect::FULL);
                l.mask = mask.clone();
                l.frame = Some(frame);
                let s = slide(&project(vec![l]), 0, &flat(PHOTO));

                let g = frame::frame_geometry(&frame, mask.as_ref(), w as f64, h as f64);
                let m = mask
                    .as_ref()
                    .map(|m| coverage(&geometry::mask_path(m, w as f64, h as f64), FillRule::Winding, w, h));
                let c = g.clip.as_ref().map(|c| coverage(c, FillRule::EvenOdd, w, h));
                let p = coverage(&g.paper, FillRule::EvenOdd, w, h);
                let at = |m: &Option<Mask>, i: usize| m.as_ref().map_or(255, |m| m.data()[i]);
                let (mut photo, mut paper, mut hidden) = (0, 0, 0);
                for y in 0..h {
                    for x in 0..w {
                        let i = (y * w + x) as usize;
                        let (mv, cv, pv) = (at(&m, i), at(&c, i), p.data()[i]);
                        let got = px(&s, 340 + x, 525 + y);
                        let ctx = || format!("{style:?} {mask:?} at local ({x},{y})");
                        if mv == 0 || cv == 0 {
                            assert_eq!(got, BLACK, "clipped away: {}", ctx());
                            hidden += 1;
                        } else if mv == 255 && cv == 255 && pv == 255 {
                            assert_eq!(got, [PAPER.r, PAPER.g, PAPER.b, 255], "paper: {}", ctx());
                            paper += 1;
                        } else if mv == 255 && cv == 255 && pv == 0 {
                            assert_eq!(got, PHOTO, "photo: {}", ctx());
                            photo += 1;
                        }
                    }
                }
                assert!(photo > 0 && paper > 0, "{style:?} {mask:?}: photo {photo}, paper {paper}");
                if mask.is_some() || matches!(style, FrameStyle::Film | FrameStyle::Torn) {
                    assert!(hidden > 0, "{style:?} {mask:?} hides nothing");
                }
            }
        }
    }

    #[test]
    fn the_polaroid_window_shows_the_photo_over_a_deeper_bottom() {
        // Box world x 340..740, y 525..825; frame width d = 0.1 · 300 = 30.
        let mut l = image_layer(tf(540.0, 675.0, 400.0, 300.0, 0.0, false, false), CropRect::FULL);
        l.frame = Some(Frame { style: FrameStyle::Polaroid, color: PAPER, size: 0.1 });
        let s = slide(&project(vec![l]), 0, &flat(PHOTO));
        let paper = [PAPER.r, PAPER.g, PAPER.b, 255];
        assert_eq!(px(&s, 540, 650), PHOTO, "the window shows the photo");
        assert_eq!(px(&s, 540, 530), paper, "top margin");
        assert_eq!(px(&s, 345, 650), paper, "left margin");
        assert_eq!(px(&s, 540, 525 + 32), PHOTO, "just inside the top margin");
        assert_eq!(px(&s, 540, 825 - 32), paper, "the bottom margin is deeper");
    }

    #[test]
    fn film_holes_are_transparent() {
        let (w, h) = (600u32, 300u32);
        let frame = Frame { style: FrameStyle::Film, color: Rgba8::BLACK, size: 0.15 };
        let mut l = image_layer(tf(540.0, 675.0, w as f64, h as f64, 0.0, false, false), CropRect::FULL);
        l.frame = Some(frame);
        let mut p = project(vec![l]);
        p.background = Rgba8::WHITE;
        let s = slide(&p, 0, &flat(PHOTO));
        let clip = frame::frame_geometry(&frame, None, w as f64, h as f64).clip.expect("film clips its holes");
        let c = coverage(&clip, FillRule::EvenOdd, w, h);
        let holes: Vec<usize> = (0..c.data().len()).filter(|&i| c.data()[i] == 0).collect();
        assert!(holes.len() > 100, "film has holes");
        for i in holes {
            let (x, y) = (i as u32 % w, i as u32 / w);
            assert_eq!(px(&s, 240 + x, 525 + y), WHITE, "hole at local ({x},{y}) shows the background");
        }
    }

    #[test]
    fn mono_filter_is_grey_and_amount_zero_changes_nothing() {
        let t = tf(540.0, 675.0, 400.0, 400.0, 0.0, false, false);
        let base = slide(&project(vec![image_layer(t, CropRect::FULL)]), 0, &quadrants(50));
        let adj = |filter, amount| ImageAdjust { filter: Some(filter), amount, blur: 0.0 };
        for f in crate::adjust::FILTERS {
            let l = with_adjust(image_layer(t, CropRect::FULL), adj(f.id, 0.0));
            assert_eq!(slide(&project(vec![l]), 0, &quadrants(50)).data(), base.data(), "{:?} at 0", f.id);
        }
        let mono = with_adjust(image_layer(t, CropRect::FULL), adj(FilterId::Mono, 1.0));
        let s = slide(&project(vec![mono]), 0, &quadrants(50));
        for (x, y) in [(400, 520), (680, 520), (400, 830), (680, 830)] {
            let [r, g, b, _] = px(&s, x, y);
            assert!(r == g && g == b, "({x},{y}) = {:?}", [r, g, b]);
        }
        assert_ne!(px(&s, 400, 520), px(&s, 680, 520), "red and green stay distinct greys");
    }

    #[test]
    fn a_blurred_photo_decodes_small_and_resamples_to_the_blur_size() {
        use std::sync::Mutex;
        /// Returns a 400×300 image whatever is asked, like a cache holding a larger decode.
        struct Recording(Mutex<Vec<(u32, u32)>>, Arc<image::RgbaImage>);
        impl ImageProvider for Recording {
            fn image_for(&self, _: &AssetId, w: u32, h: u32) -> Result<Arc<image::RgbaImage>> {
                self.0.lock().unwrap().push((w, h));
                Ok(self.1.clone())
            }
        }
        let big = image::RgbaImage::from_fn(400, 300, |x, _| image::Rgba(if x < 200 { RED } else { BLUE }));
        let images = Recording(Mutex::new(Vec::new()), Arc::new(big));
        let mut l = image_layer(tf(540.0, 675.0, 1000.0, 750.0, 0.0, false, false), CropRect::FULL);
        if let LayerKind::Image { src_width, src_height, .. } = &mut l.kind {
            (*src_width, *src_height) = (4000, 3000);
        }
        let l = with_adjust(l, ImageAdjust { filter: None, amount: 0.0, blur: 0.05 });
        let s = slide(&project(vec![l.clone()]), 0, &images);
        assert_eq!(*images.0.lock().unwrap(), vec![geometry::layer_decode_size(&l).unwrap()]);
        assert!(geometry::layer_decode_size(&l).unwrap().0 <= geometry::blur_source_size(4000, 3000, 0.05).0);
        // The red/blue edge is soft, the far sides keep their colour.
        let [r, _, b, _] = px(&s, 540, 675);
        assert!(r > 60 && b > 60, "the edge is blurred: {r} {b}");
        assert_eq!(px(&s, 60, 675), RED);
        assert_eq!(px(&s, 1020, 675), BLUE);
    }

    fn sticker_layer(t: Transform, id: &str) -> Layer {
        let mut l = image_layer(t, CropRect::FULL);
        l.id = format!("st-{id}");
        l.kind = LayerKind::Sticker { sticker: id.into(), tint: Some(Rgba8 { r: 200, g: 30, b: 60, a: 255 }) };
        l
    }

    fn fill_layer(t: Transform, fill: Fill) -> Layer {
        let mut l = image_layer(t, CropRect::FULL);
        l.id = "bg-1".into();
        l.kind = LayerKind::Fill { fill };
        l
    }

    #[test]
    fn stickers_and_fills_are_drawn_in_their_box() {
        let heart = sticker_layer(tf(540.0, 675.0, 200.0, 180.0, 0.0, false, false), "heart-filled");
        let s = slide(&project(vec![heart]), 0, &flat(PHOTO));
        assert_eq!(px(&s, 540, 675), [200, 30, 60, 255], "the heart's middle");
        assert_eq!(px(&s, 445, 590), BLACK, "outside the heart's curve");

        let grad = Fill::Linear { from: Rgba8::WHITE, to: Rgba8::WHITE, angle_deg: 0.0 };
        let bg = fill_layer(tf(540.0, 675.0, 1080.0, 1350.0, 0.0, false, false), grad);
        let s = slide(&project(vec![bg]), 0, &flat(PHOTO));
        assert!(s.pixels().iter().all(|p| p.demultiply() == tiny_skia::ColorU8::from_rgba(255, 255, 255, 255)));
    }

    #[test]
    fn frames_filters_blur_stickers_and_fills_stay_seam_exact() {
        let fonts = FontSet::bundled();
        let images = quadrants(50);
        let bg = fill_layer(
            tf(1620.0, 675.0, 3240.0, 1350.0, 0.0, false, false),
            Fill::Linear {
                from: Rgba8 { r: 250, g: 220, b: 200, a: 255 },
                to: Rgba8 { r: 80, g: 90, b: 160, a: 255 },
                angle_deg: 20.0,
            },
        );
        let mut photo = with_adjust(
            image_layer(
                tf(1080.3, 600.7, 700.0, 520.0, 12.0, false, false),
                CropRect { x: 0.1, y: 0.0, w: 0.8, h: 0.9 },
            ),
            ImageAdjust { filter: Some(FilterId::Film), amount: 0.8, blur: 0.02 },
        );
        photo.mask = Some(ModelMask::Arch);
        photo.frame = Some(Frame { style: FrameStyle::Thin, color: PAPER, size: 0.05 });
        let mut polaroid = with_adjust(
            image_layer(tf(2160.6, 800.2, 500.0, 600.0, -7.0, true, false), CropRect::FULL),
            ImageAdjust { filter: Some(FilterId::Noir), amount: 1.0, blur: 0.0 },
        );
        polaroid.frame = Some(Frame { style: FrameStyle::Film, color: Rgba8::BLACK, size: 0.12 });
        let sticker = sticker_layer(tf(2159.5, 400.25, 300.0, 250.0, -8.0, false, false), "sparkle");
        let mut grain = fill_layer(
            tf(1620.0, 675.0, 3240.0, 1350.0, 0.0, false, false),
            Fill::Grain { base: Rgba8 { r: 128, g: 128, b: 128, a: 255 }, amount: 0.5, seed: 9 },
        );
        grain.blend = BlendMode::Overlay;
        grain.opacity = 0.4;
        let p = project(vec![bg, photo, polaroid, sticker, grain]);

        let pano = render_reference_panorama(&p, &images, &fonts).unwrap();
        let (sw, sh) = p.aspect.slide_size();
        for i in 0..p.slide_count {
            let s = slide(&p, i, &images);
            for y in 0..sh {
                let row = |pix: &Pixmap, x0: u32, stride: u32| {
                    let start = ((y * stride + x0) * 4) as usize;
                    pix.data()[start..start + (sw * 4) as usize].to_vec()
                };
                assert!(
                    row(&s, 0, sw) == row(&pano, i * sw, pano.width()),
                    "slide {i} row {y} differs from the panorama"
                );
            }
        }
    }

    #[test]
    fn pixmap_round_trip_is_exact_for_opaque_and_transparent() {
        let img = image::RgbaImage::from_fn(3, 1, |x, _| {
            image::Rgba([[10, 20, 30, 255], [0, 0, 0, 0], [200, 100, 50, 255]][x as usize])
        });
        assert_eq!(pixmap_to_rgba(&rgba_to_pixmap(&img).unwrap()), img);
    }
}
