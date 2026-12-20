//! The single source of geometric truth (plan §4).
//!
//! The Konva preview calls these through `carousel-wasm`; the export renderer
//! calls them directly. Neither side may compute a transform any other way, or
//! preview and export drift apart.
//!
//! Matrix convention is canvas `setTransform(a, b, c, d, e, f)`:
//! `x' = a·x + c·y + e`, `y' = b·x + d·y + f`. tiny-skia's
//! `Transform::from_row(sx=a, ky=b, kx=c, sy=d, tx=e, ty=f)` is the same.

use serde::{Deserialize, Serialize};

use crate::model::{Aspect, CropRect, Layer, Mask, Project, Transform};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Affine {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub e: f64,
    pub f: f64,
}

impl Affine {
    pub const IDENTITY: Affine = Affine { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: 0.0, f: 0.0 };

    pub const fn translate(tx: f64, ty: f64) -> Affine {
        Affine { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: tx, f: ty }
    }

    pub const fn scale(sx: f64, sy: f64) -> Affine {
        Affine { a: sx, b: 0.0, c: 0.0, d: sy, e: 0.0, f: 0.0 }
    }

    /// Clockwise in screen space (y down).
    pub fn rotate_deg(deg: f64) -> Affine {
        let r = deg.to_radians();
        let (s, c) = r.sin_cos();
        Affine { a: c, b: s, c: -s, d: c, e: 0.0, f: 0.0 }
    }

    /// `self` first, then `next`.
    pub fn then(self, next: Affine) -> Affine {
        let m = self;
        let n = next;
        Affine {
            a: n.a * m.a + n.c * m.b,
            b: n.b * m.a + n.d * m.b,
            c: n.a * m.c + n.c * m.d,
            d: n.b * m.c + n.d * m.d,
            e: n.a * m.e + n.c * m.f + n.e,
            f: n.b * m.e + n.d * m.f + n.f,
        }
    }

    pub fn apply(&self, x: f64, y: f64) -> (f64, f64) {
        (self.a * x + self.c * y + self.e, self.b * x + self.d * y + self.f)
    }

    pub fn invert(&self) -> Option<Affine> {
        let det = self.a * self.d - self.b * self.c;
        if det.abs() < 1e-12 {
            return None;
        }
        let inv = 1.0 / det;
        Some(Affine {
            a: self.d * inv,
            b: -self.b * inv,
            c: -self.c * inv,
            d: self.a * inv,
            e: (self.c * self.f - self.d * self.e) * inv,
            f: (self.b * self.e - self.a * self.f) * inv,
        })
    }

    pub fn to_array(&self) -> [f64; 6] {
        [self.a, self.b, self.c, self.d, self.e, self.f]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn intersects(&self, o: &Rect) -> bool {
        self.x < o.x + o.w && o.x < self.x + self.w && self.y < o.y + o.h && o.y < self.y + self.h
    }
}

/// Path commands shared by the Konva clip and the tiny-skia clip.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum PathCmd {
    MoveTo { x: f64, y: f64 },
    LineTo { x: f64, y: f64 },
    CubicTo { x1: f64, y1: f64, x2: f64, y2: f64, x: f64, y: f64 },
    Close,
}

/// World size of the whole panorama in pixels.
pub fn world_size(project: &Project) -> (u32, u32) {
    let (w, h) = project.aspect.slide_size();
    (w * project.slide_count, h)
}

/// World rectangle covered by slide `index`.
pub fn slide_rect(aspect: Aspect, index: u32) -> Rect {
    let (w, h) = aspect.slide_size();
    Rect { x: (index * w) as f64, y: 0.0, w: w as f64, h: h as f64 }
}

/// World → slide pixel space. Integer translation only, so slicing a reference
/// panorama and rendering a slide directly sample identically (seam test T2).
pub fn world_to_slide(aspect: Aspect, index: u32) -> Affine {
    let (w, _) = aspect.slide_size();
    Affine::translate(-((index * w) as f64), 0.0)
}

/// Local box (0..width, 0..height) → world.
pub fn layer_local_to_world(t: &Transform) -> Affine {
    let fx = if t.flip_x { -1.0 } else { 1.0 };
    let fy = if t.flip_y { -1.0 } else { 1.0 };
    Affine::translate(-t.width / 2.0, -t.height / 2.0)
        .then(Affine::scale(fx, fy))
        .then(Affine::rotate_deg(t.rotation_deg))
        .then(Affine::translate(t.cx, t.cy))
}

/// Axis-aligned world bounds of a layer's (rotated) box.
pub fn layer_world_bounds(t: &Transform) -> Rect {
    let m = layer_local_to_world(t);
    let pts = [
        m.apply(0.0, 0.0),
        m.apply(t.width, 0.0),
        m.apply(0.0, t.height),
        m.apply(t.width, t.height),
    ];
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for (x, y) in pts {
        x0 = x0.min(x);
        y0 = y0.min(y);
        x1 = x1.max(x);
        y1 = y1.max(y);
    }
    Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/// Indices (bottom first) of layers whose bounds touch slide `index`.
/// Export uses this to decode only what the slide needs.
pub fn layers_on_slide(project: &Project, index: u32) -> Vec<usize> {
    let s = slide_rect(project.aspect, index);
    project
        .layers
        .iter()
        .enumerate()
        .filter(|(_, l)| layer_world_bounds(&l.transform).intersects(&s))
        .map(|(i, _)| i)
        .collect()
}

/// Maps pixel coordinates of the image actually being drawn (a proxy in the
/// preview, a size-matched decode in export) to world space, honouring crop.
/// `img_w`/`img_h` are that image's real pixel size, so the same call works
/// for any resolution of the same oriented original.
pub fn image_to_world(t: &Transform, crop: &CropRect, img_w: u32, img_h: u32) -> Affine {
    let cx = crop.x * img_w as f64;
    let cy = crop.y * img_h as f64;
    let cw = (crop.w * img_w as f64).max(1e-9);
    let ch = (crop.h * img_h as f64).max(1e-9);
    Affine::translate(-cx, -cy)
        .then(Affine::scale(t.width / cw, t.height / ch))
        .then(layer_local_to_world(t))
}

/// Smallest decode size of the *whole oriented original* that still gives at
/// least one source pixel per output pixel for this layer. Capped at the
/// original size: we never upscale on decode.
pub fn required_decode_size(t: &Transform, crop: &CropRect, src_w: u32, src_h: u32) -> (u32, u32) {
    let need_w = (t.width.abs() / crop.w.max(1e-9)).ceil();
    let need_h = (t.height.abs() / crop.h.max(1e-9)).ceil();
    // Keep the original aspect: take the larger of the two scale factors.
    let s = (need_w / src_w as f64).max(need_h / src_h as f64).min(1.0);
    (((src_w as f64) * s).ceil().max(1.0) as u32, ((src_h as f64) * s).ceil().max(1.0) as u32)
}

/// Bezier constant for a quarter circle.
const KAPPA: f64 = 0.552_284_749_830_793_4;

/// Clip path of a mask in the layer's local box.
pub fn mask_path(mask: &Mask, w: f64, h: f64) -> Vec<PathCmd> {
    match mask {
        Mask::Rect => rect_path(w, h),
        Mask::RoundedRect { radius } => {
            let r = radius.max(0.0).min(w / 2.0).min(h / 2.0);
            if r <= 0.0 {
                return rect_path(w, h);
            }
            let k = r * KAPPA;
            vec![
                PathCmd::MoveTo { x: r, y: 0.0 },
                PathCmd::LineTo { x: w - r, y: 0.0 },
                PathCmd::CubicTo { x1: w - r + k, y1: 0.0, x2: w, y2: r - k, x: w, y: r },
                PathCmd::LineTo { x: w, y: h - r },
                PathCmd::CubicTo { x1: w, y1: h - r + k, x2: w - r + k, y2: h, x: w - r, y: h },
                PathCmd::LineTo { x: r, y: h },
                PathCmd::CubicTo { x1: r - k, y1: h, x2: 0.0, y2: h - r + k, x: 0.0, y: h - r },
                PathCmd::LineTo { x: 0.0, y: r },
                PathCmd::CubicTo { x1: 0.0, y1: r - k, x2: r - k, y2: 0.0, x: r, y: 0.0 },
                PathCmd::Close,
            ]
        }
        Mask::Ellipse => {
            let (rx, ry) = (w / 2.0, h / 2.0);
            let (kx, ky) = (rx * KAPPA, ry * KAPPA);
            vec![
                PathCmd::MoveTo { x: w, y: ry },
                PathCmd::CubicTo { x1: w, y1: ry + ky, x2: rx + kx, y2: h, x: rx, y: h },
                PathCmd::CubicTo { x1: rx - kx, y1: h, x2: 0.0, y2: ry + ky, x: 0.0, y: ry },
                PathCmd::CubicTo { x1: 0.0, y1: ry - ky, x2: rx - kx, y2: 0.0, x: rx, y: 0.0 },
                PathCmd::CubicTo { x1: rx + kx, y1: 0.0, x2: w, y2: ry - ky, x: w, y: ry },
                PathCmd::Close,
            ]
        }
        Mask::Path { commands } => commands.clone(),
    }
}

fn rect_path(w: f64, h: f64) -> Vec<PathCmd> {
    vec![
        PathCmd::MoveTo { x: 0.0, y: 0.0 },
        PathCmd::LineTo { x: w, y: 0.0 },
        PathCmd::LineTo { x: w, y: h },
        PathCmd::LineTo { x: 0.0, y: h },
        PathCmd::Close,
    ]
}

/// Convenience for callers holding a whole layer.
pub fn layer_mask_path(layer: &Layer) -> Option<Vec<PathCmd>> {
    layer
        .mask
        .as_ref()
        .map(|m| mask_path(m, layer.transform.width, layer.transform.height))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(cx: f64, cy: f64, w: f64, h: f64, rot: f64) -> Transform {
        Transform { cx, cy, width: w, height: h, rotation_deg: rot, flip_x: false, flip_y: false }
    }

    fn close(a: (f64, f64), b: (f64, f64)) -> bool {
        (a.0 - b.0).abs() < 1e-9 && (a.1 - b.1).abs() < 1e-9
    }

    #[test]
    fn local_to_world_unrotated_places_box_around_centre() {
        let m = layer_local_to_world(&t(500.0, 400.0, 200.0, 100.0, 0.0));
        assert!(close(m.apply(0.0, 0.0), (400.0, 350.0)));
        assert!(close(m.apply(200.0, 100.0), (600.0, 450.0)));
    }

    #[test]
    fn rotation_is_clockwise_about_centre() {
        let m = layer_local_to_world(&t(0.0, 0.0, 2.0, 2.0, 90.0));
        // Local top-left (-1,-1 from centre) rotates clockwise to (1,-1).
        assert!(close(m.apply(0.0, 0.0), (1.0, -1.0)));
    }

    #[test]
    fn flip_x_mirrors_horizontally() {
        let mut tr = t(10.0, 10.0, 4.0, 2.0, 0.0);
        tr.flip_x = true;
        let m = layer_local_to_world(&tr);
        assert!(close(m.apply(0.0, 0.0), (12.0, 9.0)));
    }

    #[test]
    fn invert_round_trips() {
        let m = layer_local_to_world(&t(321.0, 99.0, 640.0, 480.0, 33.0));
        let inv = m.invert().unwrap();
        let p = inv.apply(m.apply(17.0, 230.0).0, m.apply(17.0, 230.0).1);
        assert!(close(p, (17.0, 230.0)));
    }

    #[test]
    fn image_to_world_is_resolution_independent() {
        let tr = t(1080.0, 675.0, 1600.0, 1200.0, 12.0);
        let crop = CropRect { x: 0.1, y: 0.2, w: 0.5, h: 0.5 };
        let full = image_to_world(&tr, &crop, 4000, 3000);
        let proxy = image_to_world(&tr, &crop, 1600, 1200);
        // Same relative point in both images lands on the same world point.
        assert!(close(full.apply(2000.0, 1500.0), proxy.apply(800.0, 600.0)));
    }

    #[test]
    fn layers_on_slide_finds_seam_crossers() {
        let mut p = Project::new("p", Aspect::Portrait4x5, 3);
        p.layers.push(Layer {
            id: "a".into(),
            kind: crate::model::LayerKind::Shape { shape: crate::model::ShapeKind::Rect, fill: crate::model::Rgba8::BLACK },
            transform: t(1080.0, 675.0, 400.0, 400.0, 0.0), // straddles seam 0|1
            opacity: 1.0,
            blend: crate::model::BlendMode::Normal,
            mask: None,
        });
        assert_eq!(layers_on_slide(&p, 0), vec![0]);
        assert_eq!(layers_on_slide(&p, 1), vec![0]);
        assert!(layers_on_slide(&p, 2).is_empty());
    }

    #[test]
    fn decode_size_never_upscales_and_keeps_aspect() {
        let tr = t(0.0, 0.0, 540.0, 405.0, 0.0);
        assert_eq!(required_decode_size(&tr, &CropRect::FULL, 4000, 3000), (540, 405));
        let big = t(0.0, 0.0, 8000.0, 6000.0, 0.0);
        assert_eq!(required_decode_size(&big, &CropRect::FULL, 4000, 3000), (4000, 3000));
        let crop = CropRect { x: 0.0, y: 0.0, w: 0.25, h: 0.25 };
        assert_eq!(required_decode_size(&tr, &crop, 4000, 3000), (2160, 1620));
    }
}
