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

use tiny_skia::{FillRule, FilterQuality, Mask, Paint, PathBuilder, Pattern, Pixmap, PixmapRef, SpreadMode};

use crate::error::{Error, Result};
use crate::geometry::{self, Affine, PathCmd};
use crate::model::{BlendMode, Layer, LayerKind, Mask as ModelMask, Project, Rgba8, ShapeKind};
use crate::platform::ImageProvider;
use crate::text::{self, FontSet};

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

/// Draws one layer (content, crop, mask; no opacity or blend) into a pixmap
/// covering its world bounds clipped to the world. Independent of the target.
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

    let mask = match geometry::layer_mask_path(layer) {
        Some(cmds) => {
            let mut m = Mask::new(w, h).ok_or_else(|| Error::Render("mask alloc".into()))?;
            if let Some(path) = to_path(&cmds) {
                m.fill_path(&path, FillRule::Winding, true, to_skia(local));
            }
            Some(m)
        }
        None => None,
    };

    let box_path = PathBuilder::from_rect(
        tiny_skia::Rect::from_xywh(0.0, 0.0, t.width.abs() as f32, t.height.abs() as f32)
            .ok_or_else(|| Error::Render(format!("layer {} has a degenerate box", layer.id)))?,
    );

    match &layer.kind {
        LayerKind::Image { asset, src_width, src_height, crop } => {
            let (need_w, need_h) = geometry::required_decode_size(t, crop, *src_width, *src_height);
            let img = images.image_for(asset, need_w, need_h)?;
            let bytes = premultiplied(&img)?;
            let src = PixmapRef::from_bytes(&bytes, img.width(), img.height())
                .ok_or_else(|| Error::Render(format!("bad image size {}x{}", img.width(), img.height())))?;
            let to_raster = geometry::image_to_world(t, crop, img.width(), img.height()).then(world_to_raster);
            let paint = Paint {
                shader: Pattern::new(src, SpreadMode::Pad, FilterQuality::Bilinear, 1.0, to_skia(to_raster)),
                anti_alias: true,
                ..Paint::default()
            };
            fill_local(&mut pixmap, &box_path, &paint, local, mask.as_ref())?;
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
                fill_local(&mut pixmap, &path, &paint, local, mask.as_ref())?;
            }
        }
        LayerKind::Text { .. } => {
            // Only the part of the box this raster can show, so a text box
            // enlarged far past the world costs no more than the world.
            // The window depends only on the layer and the world, never on
            // the target slide, which keeps slides identical to the panorama.
            let Some(win) = text_window(layer, local, w, h)? else { return Ok(Some(LayerRaster { x: x0, y: y0, pixmap })) };
            let mut src = Pixmap::new(win.w, win.h)
                .ok_or_else(|| Error::Render(format!("layer {}: text window {win:?}", layer.id)))?;
            let row = win.w as usize;
            let px = src.pixels_mut();
            text::rasterize_text(layer, 1.0, win, fonts, |x, y, [r, g, b, a]| {
                px[y as usize * row + x as usize] = tiny_skia::ColorU8::from_rgba(r, g, b, a).premultiply();
            })?;
            // At scale 1.0 a bitmap pixel is a local unit, offset by the window.
            let to_raster = Affine::translate(win.x as f64, win.y as f64).then(local);
            let paint = Paint {
                shader: Pattern::new(src.as_ref(), SpreadMode::Pad, FilterQuality::Bilinear, 1.0, to_skia(to_raster)),
                anti_alias: true,
                ..Paint::default()
            };
            fill_local(&mut pixmap, &box_path, &paint, local, mask.as_ref())?;
        }
    }
    Ok(Some(LayerRaster { x: x0, y: y0, pixmap }))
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
    mask: Option<&Mask>,
) -> Result<()> {
    let Some(path) = local_path.clone().transform(to_skia(local_to_raster)) else {
        return Err(Error::Render("layer transform is not finite".into()));
    };
    pixmap.fill_path(&path, paint, FillRule::Winding, tiny_skia::Transform::identity(), mask);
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
            kind: LayerKind::Image { asset: AssetId("a".into()), src_width: 100, src_height: 100, crop },
            transform: t,
            opacity: 1.0,
            blend: BlendMode::Normal,
            mask: None,
            locked: false,
            hidden: false,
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
    fn pixmap_round_trip_is_exact_for_opaque_and_transparent() {
        let img = image::RgbaImage::from_fn(3, 1, |x, _| {
            image::Rgba([[10, 20, 30, 255], [0, 0, 0, 0], [200, 100, 50, 255]][x as usize])
        });
        assert_eq!(pixmap_to_rgba(&rgba_to_pixmap(&img).unwrap()), img);
    }
}
