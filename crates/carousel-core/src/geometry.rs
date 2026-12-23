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

/// Indices (bottom first) of visible layers whose bounds touch slide `index`.
/// Export uses this to decode only what the slide needs. The only place the
/// core honours `Layer::hidden` (Slice B, B2).
pub fn layers_on_slide(project: &Project, index: u32) -> Vec<usize> {
    let s = slide_rect(project.aspect, index);
    project
        .layers
        .iter()
        .enumerate()
        .filter(|(_, l)| !l.hidden && layer_world_bounds(&l.transform).intersects(&s))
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

// ---- snapping (Slice A, D5) --------------------------------------------------

/// `X` = a vertical guide at `x = pos`; `Y` = a horizontal guide at `y = pos`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SnapAxis {
    X,
    Y,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SnapKind {
    Seam,
    SlideCentre,
    CanvasEdge,
}

impl SnapKind {
    /// Tie-break on equal distance: lower wins (Seam > CanvasEdge > SlideCentre).
    const fn rank(self) -> u8 {
        match self {
            SnapKind::Seam => 0,
            SnapKind::CanvasEdge => 1,
            SnapKind::SlideCentre => 2,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapGuide {
    pub axis: SnapAxis,
    /// World pixels.
    pub pos: f64,
    pub kind: SnapKind,
}

/// Add `(dx, dy)` to the layer's centre to snap it; `guides` are the lines to
/// draw. Nothing in reach on an axis means `0` and no guides on that axis.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapResult {
    pub dx: f64,
    pub dy: f64,
    pub guides: Vec<SnapGuide>,
}

/// Two targets count as hit by the same offset if they agree this closely
/// (world pixels); absorbs float rounding of `edge + offset`.
const SNAP_EPS: f64 = 1e-6;

/// Snaps a layer's axis-aligned (rotated) bounds to the slide grid. x: left,
/// centre and right against seams `i·w` (0 < i < N), slide centres
/// `(i + ½)·w` and canvas edges `0, N·w`. y: top, middle and bottom against
/// `0` and `H` (canvas edges) and `H/2` (slide centre). Each axis on its own;
/// the nearest target within `threshold` (inclusive) wins, ties go
/// Seam > CanvasEdge > SlideCentre. `guides` lists every target the chosen
/// offset lands an edge on exactly, x guides first.
pub fn snap_move(aspect: Aspect, slide_count: u32, t: &Transform, threshold: f64) -> SnapResult {
    let (w, h) = aspect.slide_size();
    let (w, h) = (w as f64, h as f64);
    let b = layer_world_bounds(t);

    let mut xs: Vec<(f64, SnapKind)> = vec![(0.0, SnapKind::CanvasEdge), (slide_count as f64 * w, SnapKind::CanvasEdge)];
    xs.extend((1..slide_count).map(|i| (i as f64 * w, SnapKind::Seam)));
    xs.extend((0..slide_count).map(|i| ((i as f64 + 0.5) * w, SnapKind::SlideCentre)));
    let ys = [(0.0, SnapKind::CanvasEdge), (h, SnapKind::CanvasEdge), (h / 2.0, SnapKind::SlideCentre)];

    let mut guides = Vec::new();
    let dx = snap_axis(SnapAxis::X, [b.x, b.x + b.w / 2.0, b.x + b.w], &xs, threshold, &mut guides);
    let dy = snap_axis(SnapAxis::Y, [b.y, b.y + b.h / 2.0, b.y + b.h], &ys, threshold, &mut guides);
    SnapResult { dx, dy, guides }
}

/// Offset for one axis (0 if nothing is in reach); pushes its guides,
/// ordered by position.
fn snap_axis(
    axis: SnapAxis,
    edges: [f64; 3],
    targets: &[(f64, SnapKind)],
    threshold: f64,
    guides: &mut Vec<SnapGuide>,
) -> f64 {
    let mut best: Option<(f64, SnapKind)> = None;
    for &e in &edges {
        for &(pos, kind) in targets {
            let d = pos - e;
            // False for a NaN distance or threshold, so those never snap.
            let in_reach = d.abs() <= threshold;
            let better = match best {
                None => true,
                Some((bd, bk)) => d.abs() < bd.abs() || (d.abs() == bd.abs() && kind.rank() < bk.rank()),
            };
            if in_reach && better {
                best = Some((d, kind));
            }
        }
    }
    let Some((offset, _)) = best else {
        return 0.0;
    };
    let start = guides.len();
    for &(pos, kind) in targets {
        if edges.iter().any(|e| (e + offset - pos).abs() < SNAP_EPS) {
            guides.push(SnapGuide { axis, pos, kind });
        }
    }
    guides[start..].sort_by(|a, b| a.pos.total_cmp(&b.pos));
    offset
}

/// Snaps a rotation to the nearest multiple of 90° if it is within
/// `threshold_deg` (inclusive), else returns `deg` unchanged. Whole turns are
/// kept (358° → 360°, not 0°) so a twist gesture never jumps.
pub fn snap_rotation_deg(deg: f64, threshold_deg: f64) -> f64 {
    // `+ 0.0` turns the -0.0 of e.g. `(-1.0 / 90).round() * 90` into 0.0.
    let target = (deg / 90.0).round() * 90.0 + 0.0;
    if (deg - target).abs() <= threshold_deg { target } else { deg }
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
            locked: false,
            hidden: false,
        });
        assert_eq!(layers_on_slide(&p, 0), vec![0]);
        assert_eq!(layers_on_slide(&p, 1), vec![0]);
        assert!(layers_on_slide(&p, 2).is_empty());

        // Hidden: on no slide. Locked: drawn as usual.
        p.layers[0].locked = true;
        assert_eq!(layers_on_slide(&p, 0), vec![0]);
        p.layers[0].hidden = true;
        assert!((0..3).all(|i| layers_on_slide(&p, i).is_empty()));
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

    // Snapping. 4:5 × 3: seams at x = 1080, 2160; slide centres 540, 1620,
    // 2700; canvas 0..3240 × 0..1350; middle y = 675. cy = 400 with height 100
    // keeps y out of reach unless a test says otherwise.

    const P45: Aspect = Aspect::Portrait4x5;

    fn guide(axis: SnapAxis, pos: f64, kind: SnapKind) -> SnapGuide {
        SnapGuide { axis, pos, kind }
    }

    #[test]
    fn left_edge_snaps_to_a_seam_within_threshold_only() {
        // Left edge 8 px right of seam 1080: exactly at the threshold, so it snaps.
        let r = snap_move(P45, 3, &t(1188.0, 400.0, 200.0, 100.0, 0.0), 8.0);
        assert_eq!(r, SnapResult { dx: -8.0, dy: 0.0, guides: vec![guide(SnapAxis::X, 1080.0, SnapKind::Seam)] });
        // Half a pixel further: nothing.
        let r = snap_move(P45, 3, &t(1188.5, 400.0, 200.0, 100.0, 0.0), 8.0);
        assert_eq!(r, SnapResult { dx: 0.0, dy: 0.0, guides: vec![] });
        // A NaN threshold (e.g. a 0 view scale upstream) never snaps.
        let r = snap_move(P45, 3, &t(1080.0, 675.0, 200.0, 100.0, 0.0), f64::NAN);
        assert_eq!(r, SnapResult { dx: 0.0, dy: 0.0, guides: vec![] });
    }

    #[test]
    fn centre_snaps_to_slide_centre_on_both_axes() {
        let r = snap_move(P45, 3, &t(1625.0, 672.0, 300.0, 100.0, 0.0), 8.0);
        assert_eq!(r.dx, -5.0);
        assert_eq!(r.dy, 3.0);
        assert_eq!(
            r.guides,
            vec![guide(SnapAxis::X, 1620.0, SnapKind::SlideCentre), guide(SnapAxis::Y, 675.0, SnapKind::SlideCentre)]
        );
    }

    #[test]
    fn nearest_target_wins() {
        // Left edge 1074 is 6 from seam 1080; right edge 1617 is 3 from centre 1620.
        let r = snap_move(P45, 3, &t(1345.5, 400.0, 543.0, 100.0, 0.0), 8.0);
        assert_eq!(r.dx, 3.0);
        assert_eq!(r.guides, vec![guide(SnapAxis::X, 1620.0, SnapKind::SlideCentre)]);
    }

    #[test]
    fn ties_prefer_seam_then_canvas_edge_then_slide_centre() {
        // x: left -5 is 5 from canvas edge 0, centre 1085 is 5 from seam 1080
        // (right 2175 is 15 from seam 2160).
        let r = snap_move(P45, 3, &t(1085.0, 400.0, 2180.0, 100.0, 0.0), 8.0);
        assert_eq!(r.dx, -5.0);
        assert_eq!(r.guides, vec![guide(SnapAxis::X, 1080.0, SnapKind::Seam)]);
        // y: top 5 is 5 from canvas edge 0, middle 670 is 5 from slide centre 675.
        let r = snap_move(P45, 3, &t(1300.0, 670.0, 100.0, 1330.0, 0.0), 8.0);
        assert_eq!(r.dy, -5.0);
        assert_eq!(r.guides, vec![guide(SnapAxis::Y, 0.0, SnapKind::CanvasEdge)]);
        // x: left 1625 is 5 from centre 1620, right 3235 is 5 from canvas edge 3240.
        let r = snap_move(P45, 3, &t(2430.0, 400.0, 1610.0, 100.0, 0.0), 8.0);
        assert_eq!(r.dx, 5.0);
        assert_eq!(r.guides, vec![guide(SnapAxis::X, 3240.0, SnapKind::CanvasEdge)]);
    }

    #[test]
    fn guides_list_every_target_hit_by_the_chosen_offset() {
        // One slide wide, 2 px right of slide 1: left, centre and right all land.
        let r = snap_move(P45, 3, &t(1622.0, 400.0, 1080.0, 100.0, 0.0), 8.0);
        assert_eq!(r.dx, -2.0);
        assert_eq!(
            r.guides,
            vec![
                guide(SnapAxis::X, 1080.0, SnapKind::Seam),
                guide(SnapAxis::X, 1620.0, SnapKind::SlideCentre),
                guide(SnapAxis::X, 2160.0, SnapKind::Seam),
            ]
        );
        // Full height, 1 px low: top and bottom are canvas edges, middle the slide centre.
        let r = snap_move(P45, 3, &t(1300.0, 676.0, 100.0, 1350.0, 0.0), 8.0);
        assert_eq!(r.dy, -1.0);
        let ys: Vec<_> = r.guides.iter().filter(|g| g.axis == SnapAxis::Y).map(|g| (g.pos, g.kind)).collect();
        assert_eq!(ys, vec![(0.0, SnapKind::CanvasEdge), (675.0, SnapKind::SlideCentre), (1350.0, SnapKind::CanvasEdge)]);
    }

    #[test]
    fn rotated_layer_snaps_by_its_axis_aligned_bounds() {
        // 200² at 45°: the AABB half-width is 100·√2, so its left edge is 3 px
        // right of seam 1080 (the unrotated box would be ~44 px away).
        let cx = 1080.0 + 100.0 * std::f64::consts::SQRT_2 + 3.0;
        let r = snap_move(P45, 3, &t(cx, 400.0, 200.0, 200.0, 45.0), 8.0);
        assert!((r.dx + 3.0).abs() < 1e-9, "{r:?}");
        assert_eq!(r.guides, vec![guide(SnapAxis::X, 1080.0, SnapKind::Seam)]);
        assert_eq!(snap_move(P45, 3, &t(cx, 400.0, 200.0, 200.0, 0.0), 8.0).dx, 0.0);
    }

    #[test]
    fn snapping_uses_the_aspect_and_slide_count() {
        // 3:4 is 1440 tall: a bottom edge at 1437 snaps to 1440, not 4:5's 1350.
        let r = snap_move(Aspect::Portrait3x4, 2, &t(300.0, 1387.0, 100.0, 100.0, 0.0), 8.0);
        assert_eq!(r.dy, 3.0);
        assert_eq!(r.guides, vec![guide(SnapAxis::Y, 1440.0, SnapKind::CanvasEdge)]);
        // With two slides x = 2160 is the canvas edge, not a seam.
        let r = snap_move(Aspect::Portrait3x4, 2, &t(2058.0, 400.0, 200.0, 100.0, 0.0), 8.0);
        assert_eq!(r.dx, 2.0);
        assert_eq!(r.guides, vec![guide(SnapAxis::X, 2160.0, SnapKind::CanvasEdge)]);
    }

    #[test]
    fn rotation_snaps_to_quarter_turns_within_threshold() {
        assert_eq!(snap_rotation_deg(88.0, 4.0), 90.0);
        assert_eq!(snap_rotation_deg(80.0, 4.0), 80.0);
        assert_eq!(snap_rotation_deg(94.0, 4.0), 90.0);
        assert_eq!(snap_rotation_deg(45.0, 4.0), 45.0);
        assert_eq!(snap_rotation_deg(358.0, 4.0), 360.0);
        assert_eq!(snap_rotation_deg(-181.0, 4.0), -180.0);
        let zero = snap_rotation_deg(-2.0, 4.0);
        assert_eq!(zero, 0.0);
        assert!(zero.is_sign_positive(), "no -0");
    }
}
