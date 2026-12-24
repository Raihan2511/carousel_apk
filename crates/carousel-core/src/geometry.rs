//! The single source of geometric truth (plan §4).
//!
//! The Konva preview calls these through `carousel-wasm`; the export renderer
//! calls them directly. Neither side may compute a transform any other way, or
//! preview and export drift apart.
//!
//! Matrix convention is canvas `setTransform(a, b, c, d, e, f)`:
//! `x' = a·x + c·y + e`, `y' = b·x + d·y + f`. tiny-skia's
//! `Transform::from_row(sx=a, ky=b, kx=c, sy=d, tx=e, ty=f)` is the same.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::model::{Aspect, BLOB_VARIANTS, CropRect, Layer, LayerKind, Mask, Project, TextInk, Transform};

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
    world_bounds_of(&layer_local_to_world(t), &Rect { x: 0.0, y: 0.0, w: t.width, h: t.height })
}

/// Axis-aligned bounds of local rect `r` mapped by `m`.
pub(crate) fn world_bounds_of(m: &Affine, r: &Rect) -> Rect {
    let pts = [
        m.apply(r.x, r.y),
        m.apply(r.x + r.w, r.y),
        m.apply(r.x, r.y + r.h),
        m.apply(r.x + r.w, r.y + r.h),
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

/// Longest edge a blurred photo is decoded and blurred at (Phase 2, P4).
pub const MAX_BLUR_SOURCE_EDGE: u32 = 1024;

/// σ, in pixels of the resampled source, that `blur_source_size` keeps: a
/// blur this wide hides any resampling, so more pixels would only cost time.
const BLUR_SOURCE_SIGMA_PX: f64 = 16.0;
/// `blur_source_size` never goes below this long edge, however wide the blur.
const MIN_BLUR_SOURCE_EDGE: u32 = 64;

/// The size a photo with `adjust.blur = blur` is resampled to before it is
/// blurred, in export and preview alike: the oriented original scaled so its
/// long edge is at most `MAX_BLUR_SOURCE_EDGE` (never up), keeping its
/// aspect. `blur <= 0` (sharp) gives the original size.
///
/// The long edge is `L = clamp(⌈16 / blur⌉, 64, MAX_BLUR_SOURCE_EDGE)`, so
/// σ = `blur · L` is about 16 px there: a wider blur needs fewer pixels
/// (blur 0.01 → 1024, 0.025 → 640, 0.05 → 320, 0.1 → 160). An original
/// whose long edge is already `≤ L` keeps its size; otherwise the short edge
/// is rounded, at least 1. Non-increasing in `blur`.
pub fn blur_source_size(src_w: u32, src_h: u32, blur: f32) -> (u32, u32) {
    let (w, h) = (src_w.max(1), src_h.max(1));
    // An unreadable (NaN) blur is no blur.
    if blur.is_nan() || blur <= 0.0 {
        return (w, h);
    }
    let edge = (BLUR_SOURCE_SIGMA_PX / blur as f64)
        .ceil()
        .clamp(MIN_BLUR_SOURCE_EDGE as f64, MAX_BLUR_SOURCE_EDGE as f64) as u32;
    let long = w.max(h);
    if long <= edge {
        return (w, h);
    }
    let short = |s: u32| ((s as f64 * edge as f64 / long as f64).round() as u32).clamp(1, edge);
    if w >= h { (edge, short(h)) } else { (short(w), edge) }
}

/// What export decodes an image layer's original at: `required_decode_size`,
/// capped at `blur_source_size` when the layer is blurred, so a blurred
/// background across the whole canvas decodes small. `None` for a layer that
/// is not an image.
pub fn layer_decode_size(layer: &Layer) -> Option<(u32, u32)> {
    match &layer.kind {
        LayerKind::Image { src_width, src_height, crop, adjust, .. } => {
            let (w, h) = required_decode_size(&layer.transform, crop, *src_width, *src_height);
            match adjust {
                Some(a) if a.blur > 0.0 => {
                    let (bw, bh) = blur_source_size(*src_width, *src_height, a.blur);
                    Some((w.min(bw), h.min(bh)))
                }
                _ => Some((w, h)),
            }
        }
        _ => None,
    }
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

// ---- Seam Safe (Slice B, B6) ---------------------------------------------------

/// The fix keeps a box this far (world px) inside its slide.
pub const SEAM_SAFE_PAD: f64 = 24.0;
/// A box must cross a line by more than this (world px) to be cut by it, so a
/// box snapped flush to a seam is not.
pub const CUT_EPS: f64 = 0.5;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CutKind {
    /// Between two slides: Instagram shows the halves on different swipes.
    Seam,
    /// The edge of the canvas: whatever is past it is not exported.
    CanvasEdge,
}

/// A line a box crosses. `X` = the vertical line `x = pos`, `Y` = the
/// horizontal line `y = pos` (world px), as for snap guides.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cut {
    pub kind: CutKind,
    pub axis: SnapAxis,
    pub pos: f64,
}

/// Add `(dx, dy)` to the layer's centre (world px).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Nudge {
    pub dx: f64,
    pub dy: f64,
}

/// What a box crosses, and the smallest move that clears it. `fix` is `None`
/// when nothing is cut, or when the box does not fit inside a slide with
/// `pad` to spare (wider or taller than the slide less `2·pad`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutCheck {
    pub cuts: Vec<Cut>,
    pub fix: Option<Nudge>,
}

/// `cut_check` of one layer, by id.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerCuts {
    pub layer_id: String,
    pub cuts: Vec<Cut>,
    pub fix: Option<Nudge>,
}

/// The cuts of a layer's axis-aligned (rotated) bounds `b`:
/// - a seam `s = i·w` (0 < i < N) when `b.x < s − EPS` and `b.x + b.w > s + EPS`;
/// - a canvas edge when a side of `b` pokes past the world by more than EPS.
///
/// A box wholly off the canvas (overlapping it by EPS or less) is not cut:
/// it is simply not exported. Order: x cuts by position, then y cuts.
///
/// The fix moves the box into slide `k` (the slide under the box's centre,
/// clamped to the canvas; a centre exactly on a seam picks the right-hand
/// slide), i.e. into `[k·w + pad, (k+1)·w − pad] × [pad, H − pad]`, by the
/// smallest shift on each axis. A negative or NaN `pad` counts as 0.
pub fn cut_check(aspect: Aspect, slide_count: u32, t: &Transform, pad: f64) -> CutCheck {
    cut_check_rects(aspect, slide_count, &[layer_world_bounds(t)], pad)
}

/// Smallest shift that puts `[a, b]` inside `[lo, hi]`; `None` if it is longer.
fn shift_into(a: f64, b: f64, lo: f64, hi: f64) -> Option<f64> {
    if b - a > hi - lo {
        None
    } else if a < lo {
        Some(lo - a)
    } else if b > hi {
        Some(hi - b)
    } else {
        Some(0.0)
    }
}

/// `cut_check` of several world rects that move together (the ink of one
/// text layer, line by line; Phase 2, P10). Each rect is axis-aligned, in
/// world px, and is cut by the same rules as `cut_check`'s box (a rect wholly
/// off the canvas is not cut). `cuts` is the union of every rect's cuts,
/// without repeats, ordered as in `cut_check`. `fix` is computed as
/// `cut_check` computes it, on the union of the rects' bounds; `None` when
/// nothing is cut or the union does not fit. So
/// `cut_check_rects(a, n, &[layer_world_bounds(t)], pad) == cut_check(a, n, t, pad)`.
pub fn cut_check_rects(aspect: Aspect, slide_count: u32, rects: &[Rect], pad: f64) -> CutCheck {
    let (w, h) = aspect.slide_size();
    let (w, h) = (w as f64, h as f64);
    let world_w = slide_count as f64 * w;

    // Which lines any rect crosses: left edge, seams 1..N, right edge, top, bottom.
    let seams = slide_count.saturating_sub(1) as usize;
    let (mut left, mut right, mut top, mut bottom) = (false, false, false, false);
    let mut seam = vec![false; seams];
    for r in rects {
        let (x0, x1, y0, y1) = (r.x, r.x + r.w, r.y, r.y + r.h);
        let off_canvas = x1 <= CUT_EPS || x0 >= world_w - CUT_EPS || y1 <= CUT_EPS || y0 >= h - CUT_EPS;
        if off_canvas {
            continue;
        }
        left |= x0 < -CUT_EPS;
        for (i, cut) in seam.iter_mut().enumerate() {
            let s = (i + 1) as f64 * w;
            *cut |= x0 < s - CUT_EPS && x1 > s + CUT_EPS;
        }
        right |= x1 > world_w + CUT_EPS;
        top |= y0 < -CUT_EPS;
        bottom |= y1 > h + CUT_EPS;
    }

    let mut cuts = Vec::new();
    let edge = |axis, pos| Cut { kind: CutKind::CanvasEdge, axis, pos };
    if left {
        cuts.push(edge(SnapAxis::X, 0.0));
    }
    for (i, _) in seam.iter().enumerate().filter(|(_, cut)| **cut) {
        cuts.push(Cut { kind: CutKind::Seam, axis: SnapAxis::X, pos: (i + 1) as f64 * w });
    }
    if right {
        cuts.push(edge(SnapAxis::X, world_w));
    }
    if top {
        cuts.push(edge(SnapAxis::Y, 0.0));
    }
    if bottom {
        cuts.push(edge(SnapAxis::Y, h));
    }
    if cuts.is_empty() {
        return CutCheck { cuts, fix: None };
    }

    // Something was cut, so `rects` is not empty.
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for r in rects {
        x0 = x0.min(r.x);
        y0 = y0.min(r.y);
        x1 = x1.max(r.x + r.w);
        y1 = y1.max(r.y + r.h);
    }
    let pad = pad.max(0.0);
    let last = slide_count.max(1) - 1;
    // `as u32` saturates: a centre left of the canvas lands on slide 0.
    let k = (((x0 + x1) / 2.0 / w).floor().max(0.0) as u32).min(last) as f64;
    let fix = match (shift_into(x0, x1, k * w + pad, (k + 1.0) * w - pad), shift_into(y0, y1, pad, h - pad)) {
        (Some(dx), Some(dy)) => Some(Nudge { dx, dy }),
        _ => None,
    };
    CutCheck { cuts, fix }
}

/// `text_cut_issues` on ink (Phase 2, P10): a text layer is checked with
/// `cut_check_rects` on its `ink[layer.id].lines` (local box px, mapped to
/// world by the layer's transform and taken as axis-aligned bounds). A layer
/// with no entry in `ink` (not measured yet) falls back to its box, as in
/// `text_cut_issues`, so this is never less strict than the box was. Same
/// filter, order and `SEAM_SAFE_PAD` as `text_cut_issues`. A measured layer
/// with no lines has no ink, so nothing of it is cut.
pub fn text_cut_issues_ink(project: &Project, ink: &HashMap<String, TextInk>) -> Vec<LayerCuts> {
    text_cut_issues_by(project, |l| match ink.get(&l.id) {
        Some(ink) => {
            let m = layer_local_to_world(&l.transform);
            ink.lines.iter().map(|r| world_bounds_of(&m, r)).collect()
        }
        None => vec![layer_world_bounds(&l.transform)],
    })
}

/// Visible text layers (hidden ones and empty text draw nothing) whose box is
/// cut by a seam or the canvas edge, bottom first, with `SEAM_SAFE_PAD` fixes.
/// `locked` is ignored, like everywhere in the core. Box-based (B6): the core
/// shrinks a text box to its text, so the box stands in for the ink.
pub fn text_cut_issues(project: &Project) -> Vec<LayerCuts> {
    text_cut_issues_by(project, |l| vec![layer_world_bounds(&l.transform)])
}

/// `text_cut_issues` with each layer checked on `rects(layer)` (world px).
fn text_cut_issues_by(project: &Project, rects: impl Fn(&Layer) -> Vec<Rect>) -> Vec<LayerCuts> {
    project
        .layers
        .iter()
        .filter(|l| !l.hidden && matches!(&l.kind, LayerKind::Text { text, .. } if !text.trim().is_empty()))
        .filter_map(|l| {
            let c = cut_check_rects(project.aspect, project.slide_count, &rects(l), SEAM_SAFE_PAD);
            (!c.cuts.is_empty()).then(|| LayerCuts { layer_id: l.id.clone(), cuts: c.cuts, fix: c.fix })
        })
        .collect()
}

/// Instagram's profile grid shows a centred crop of a post's first slide at
/// this width : height (unconfirmed, plan risk 8: one constant).
pub const PROFILE_GRID_ASPECT: (f64, f64) = (3.0, 4.0);

/// The part of a slide the profile grid shows, in slide-local pixels: the
/// largest centred rectangle of `PROFILE_GRID_ASPECT` inside the slide.
pub fn profile_grid_crop(aspect: Aspect) -> Rect {
    let (w, h) = aspect.slide_size();
    let (w, h) = (w as f64, h as f64);
    let (gw, gh) = PROFILE_GRID_ASPECT;
    if w * gh > h * gw {
        // Wider than the grid cell: full height, sides cropped.
        let cw = h * gw / gh;
        Rect { x: (w - cw) / 2.0, y: 0.0, w: cw, h }
    } else {
        let ch = w * gh / gw;
        Rect { x: 0.0, y: (h - ch) / 2.0, w, h: ch }
    }
}

/// Bezier constant for a quarter circle.
const KAPPA: f64 = 0.552_284_749_830_793_4;

/// Anchors of the `Mask::Blob` shapes in a unit square (y down), clockwise
/// from the top. Plain numbers, no trig, so wasm and native agree to the bit.
const BLOBS: [&[(f64, f64)]; BLOB_VARIANTS as usize] = [
    &[(0.5, 0.0), (0.872, 0.353), (0.857, 0.835), (0.37, 0.899), (0.001, 0.469)],
    &[(0.563, 0.004), (0.909, 0.367), (0.772, 0.649), (0.588, 0.962), (0.145, 0.725), (0.024, 0.345), (0.323, 0.221)],
    &[(0.5, 0.08), (0.864, 0.158), (0.861, 0.617), (0.621, 0.97), (0.208, 0.774), (0.024, 0.345)],
];

/// Clip path of a mask in the layer's local box. Every path is closed.
///
/// - `Arch`: the box's sides and bottom, topped by a half ellipse as wide as
///   the box and `min(w/2, h)` tall (a half circle when the box is tall
///   enough).
/// - `Blob { variant }`: preset `variant % BLOB_VARIANTS`, a closed
///   Catmull-Rom curve through `BLOBS` as cubics, stretched so its control
///   points span the box exactly; the curve stays inside the box.
///
/// Both cover the box's own extent when `w` or `h` is negative, the right
/// way up (shifted, not mirrored).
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
        Mask::Arch => {
            let (aw, ah) = (w.abs(), h.abs());
            let (rx, ry) = (aw / 2.0, (aw / 2.0).min(ah));
            let (kx, ky) = (rx * KAPPA, ry * KAPPA);
            let cmds = [
                PathCmd::MoveTo { x: 0.0, y: ah },
                PathCmd::LineTo { x: 0.0, y: ry },
                PathCmd::CubicTo { x1: 0.0, y1: ry - ky, x2: rx - kx, y2: 0.0, x: rx, y: 0.0 },
                PathCmd::CubicTo { x1: rx + kx, y1: 0.0, x2: aw, y2: ry - ky, x: aw, y: ry },
                PathCmd::LineTo { x: aw, y: ah },
                PathCmd::Close,
            ];
            map_path(&cmds, |x, y| (x + w.min(0.0), y + h.min(0.0)))
        }
        Mask::Blob { variant } => blob_path(BLOBS[(variant % BLOB_VARIANTS) as usize], w, h),
    }
}

/// A closed uniform Catmull-Rom curve through `anchors` (as cubics), its
/// control points' bounds stretched onto the box. A cubic stays inside the
/// hull of its control points, so the curve stays inside the box.
fn blob_path(anchors: &[(f64, f64)], w: f64, h: f64) -> Vec<PathCmd> {
    let n = anchors.len();
    let at = |i: usize| anchors[i % n];
    // Segment i runs anchors i → i+1 with controls a and b.
    let segs: Vec<[(f64, f64); 3]> = (0..n)
        .map(|i| {
            let (p0, p1, p2, p3) = (at(i + n - 1), at(i), at(i + 1), at(i + 2));
            let a = (p1.0 + (p2.0 - p0.0) / 6.0, p1.1 + (p2.1 - p0.1) / 6.0);
            let b = (p2.0 - (p3.0 - p1.0) / 6.0, p2.1 - (p3.1 - p1.1) / 6.0);
            [a, b, p2]
        })
        .collect();
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for &(x, y) in segs.iter().flatten() {
        x0 = x0.min(x);
        y0 = y0.min(y);
        x1 = x1.max(x);
        y1 = y1.max(y);
    }
    let (sx, sy) = (w.abs() / (x1 - x0), h.abs() / (y1 - y0));
    let (ox, oy) = (w.min(0.0), h.min(0.0));
    let fit = |(x, y): (f64, f64)| ((x - x0) * sx + ox, (y - y0) * sy + oy);
    let start = fit(at(0));
    let mut cmds = vec![PathCmd::MoveTo { x: start.0, y: start.1 }];
    for [a, b, p] in segs {
        let (a, b, p) = (fit(a), fit(b), fit(p));
        cmds.push(PathCmd::CubicTo { x1: a.0, y1: a.1, x2: b.0, y2: b.1, x: p.0, y: p.1 });
    }
    cmds.push(PathCmd::Close);
    cmds
}

/// `cmds` with every point (end and control points alike) mapped by `f`.
pub(crate) fn map_path(cmds: &[PathCmd], f: impl Fn(f64, f64) -> (f64, f64)) -> Vec<PathCmd> {
    cmds.iter()
        .map(|c| match *c {
            PathCmd::MoveTo { x, y } => {
                let (x, y) = f(x, y);
                PathCmd::MoveTo { x, y }
            }
            PathCmd::LineTo { x, y } => {
                let (x, y) = f(x, y);
                PathCmd::LineTo { x, y }
            }
            PathCmd::CubicTo { x1, y1, x2, y2, x, y } => {
                let ((x1, y1), (x2, y2), (x, y)) = (f(x1, y1), f(x2, y2), f(x, y));
                PathCmd::CubicTo { x1, y1, x2, y2, x, y }
            }
            PathCmd::Close => PathCmd::Close,
        })
        .collect()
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
            frame: None,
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

    // Seam Safe. 4:5 × 3 again: seams 1080, 2160; canvas 0..3240 × 0..1350.

    fn seam(pos: f64) -> Cut {
        Cut { kind: CutKind::Seam, axis: SnapAxis::X, pos }
    }

    fn edge(axis: SnapAxis, pos: f64) -> Cut {
        Cut { kind: CutKind::CanvasEdge, axis, pos }
    }

    fn nudged(tr: Transform, n: Nudge) -> Transform {
        Transform { cx: tr.cx + n.dx, cy: tr.cy + n.dy, ..tr }
    }

    #[test]
    fn a_box_across_a_seam_is_cut_and_moves_into_the_slide_under_its_centre() {
        // 1000..1200: centre 1100 is on slide 1, so it moves right to 1080 + 24.
        let tr = t(1100.0, 400.0, 200.0, 100.0, 0.0);
        let c = cut_check(P45, 3, &tr, SEAM_SAFE_PAD);
        assert_eq!(c, CutCheck { cuts: vec![seam(1080.0)], fix: Some(Nudge { dx: 104.0, dy: 0.0 }) });
        // 990..1190: centre 1090 is still on slide 1.
        let c = cut_check(P45, 3, &t(1090.0, 400.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c.fix, Some(Nudge { dx: 114.0, dy: 0.0 }));
        // 960..1160: centre 1060 is on slide 0, so it moves left to end at 1080 − 24.
        let c = cut_check(P45, 3, &t(1060.0, 400.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c.fix, Some(Nudge { dx: -104.0, dy: 0.0 }));
        // Centre exactly on the seam: the right-hand slide.
        let c = cut_check(P45, 3, &t(1080.0, 400.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c.fix, Some(Nudge { dx: 124.0, dy: 0.0 }));
    }

    #[test]
    fn a_seam_is_cut_only_past_the_epsilon() {
        // Flush against the seam (as snapping leaves it): not cut.
        assert!(cut_check(P45, 3, &t(980.0, 400.0, 200.0, 100.0, 0.0), 24.0).cuts.is_empty());
        assert!(cut_check(P45, 3, &t(1180.0, 400.0, 200.0, 100.0, 0.0), 24.0).cuts.is_empty());
        // Over it by exactly EPS: still not cut. By a little more: cut.
        assert!(cut_check(P45, 3, &t(980.0 + CUT_EPS, 400.0, 200.0, 100.0, 0.0), 24.0).cuts.is_empty());
        assert_eq!(cut_check(P45, 3, &t(980.6, 400.0, 200.0, 100.0, 0.0), 24.0).cuts, vec![seam(1080.0)]);
    }

    #[test]
    fn poking_past_a_canvas_edge_is_cut_on_that_side() {
        let c = cut_check(P45, 3, &t(90.0, 400.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c, CutCheck { cuts: vec![edge(SnapAxis::X, 0.0)], fix: Some(Nudge { dx: 34.0, dy: 0.0 }) });
        let c = cut_check(P45, 3, &t(3200.0, 1340.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c.cuts, vec![edge(SnapAxis::X, 3240.0), edge(SnapAxis::Y, 1350.0)]);
        assert_eq!(c.fix, Some(Nudge { dx: -84.0, dy: -64.0 }));
        let c = cut_check(P45, 3, &t(500.0, 30.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c, CutCheck { cuts: vec![edge(SnapAxis::Y, 0.0)], fix: Some(Nudge { dx: 0.0, dy: 44.0 }) });
        // Flush with the edge is fine.
        assert!(cut_check(P45, 3, &t(100.0, 50.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD).cuts.is_empty());
    }

    #[test]
    fn a_box_too_big_for_a_slide_is_cut_but_has_no_fix() {
        // 1040 wide > 1080 − 2·24: across seam 1080, nowhere to go.
        let c = cut_check(P45, 3, &t(1100.0, 400.0, 1040.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c, CutCheck { cuts: vec![seam(1080.0)], fix: None });
        // Exactly 1080 − 48 wide still fits.
        let c = cut_check(P45, 3, &t(1100.0, 400.0, 1032.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert!(c.fix.is_some());
        // Too tall (1350 − 48 < 1320), poking past the top: no fix either.
        let c = cut_check(P45, 3, &t(500.0, 650.0, 200.0, 1320.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c, CutCheck { cuts: vec![edge(SnapAxis::Y, 0.0)], fix: None });
        // Spanning every seam and both edges.
        let c = cut_check(P45, 3, &t(1620.0, 675.0, 3400.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c.cuts, vec![edge(SnapAxis::X, 0.0), seam(1080.0), seam(2160.0), edge(SnapAxis::X, 3240.0)]);
        assert_eq!(c.fix, None);
    }

    #[test]
    fn a_box_wholly_off_the_canvas_is_not_cut() {
        for tr in [
            t(-200.0, 400.0, 200.0, 100.0, 0.0),
            t(-100.0, 400.0, 200.0, 100.0, 0.0), // touching the left edge from outside
            t(3400.0, 400.0, 200.0, 100.0, 0.0),
            t(500.0, -60.0, 200.0, 100.0, 0.0),
            t(500.0, 1500.0, 200.0, 100.0, 0.0),
            // Across a seam's line, but above the canvas.
            t(1080.0, -100.0, 200.0, 100.0, 0.0),
        ] {
            assert_eq!(cut_check(P45, 3, &tr, SEAM_SAFE_PAD), CutCheck { cuts: vec![], fix: None }, "{tr:?}");
        }
        // Overlapping by 0.4 px (≤ EPS) counts as off.
        assert!(cut_check(P45, 3, &t(-99.6, 400.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD).cuts.is_empty());
        // By 1 px: on the canvas, poking past the left edge, moved fully in.
        let c = cut_check(P45, 3, &t(-99.0, 400.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c, CutCheck { cuts: vec![edge(SnapAxis::X, 0.0)], fix: Some(Nudge { dx: 223.0, dy: 0.0 }) });
    }

    #[test]
    fn a_box_clear_of_every_cut_needs_no_fix() {
        // Within the pad of a seam is fine: the pad only applies to fixes.
        let c = cut_check(P45, 3, &t(970.0, 400.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c, CutCheck { cuts: vec![], fix: None });
    }

    #[test]
    fn rotated_boxes_are_checked_by_their_axis_aligned_bounds() {
        // 200² at 45°: half-width 100·√2 ≈ 141, so a centre 120 left of the seam crosses it.
        let c = cut_check(P45, 3, &t(960.0, 400.0, 200.0, 200.0, 45.0), SEAM_SAFE_PAD);
        assert_eq!(c.cuts, vec![seam(1080.0)]);
        assert!(cut_check(P45, 3, &t(960.0, 400.0, 200.0, 200.0, 0.0), SEAM_SAFE_PAD).cuts.is_empty());
    }

    #[test]
    fn cuts_follow_the_aspect_and_slide_count() {
        // 3:4 is 1440 tall: a bottom at 1400 is fine (4:5's 1350 would cut it).
        let tr = t(500.0, 1350.0, 200.0, 100.0, 0.0);
        assert!(cut_check(Aspect::Portrait3x4, 2, &tr, SEAM_SAFE_PAD).cuts.is_empty());
        assert_eq!(cut_check(P45, 2, &tr, SEAM_SAFE_PAD).cuts, vec![edge(SnapAxis::Y, 1350.0)]);
        // Two slides: 2160 is the right canvas edge, not a seam; one seam only.
        let c = cut_check(Aspect::Portrait3x4, 2, &t(2160.0, 720.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c.cuts, vec![edge(SnapAxis::X, 2160.0)]);
        assert_eq!(c.fix, Some(Nudge { dx: -124.0, dy: 0.0 }));
        let c = cut_check(Aspect::Portrait3x4, 2, &t(1080.0, 1430.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c.cuts, vec![seam(1080.0), edge(SnapAxis::Y, 1440.0)]);
        assert_eq!(c.fix, Some(Nudge { dx: 124.0, dy: -64.0 }));
        // A centre right of the canvas still targets the last slide.
        let c = cut_check(Aspect::Portrait3x4, 2, &t(2240.0, 720.0, 200.0, 100.0, 0.0), SEAM_SAFE_PAD);
        assert_eq!(c.fix, Some(Nudge { dx: -204.0, dy: 0.0 }));
    }

    #[test]
    fn the_pad_is_honoured_and_never_negative() {
        let tr = t(1100.0, 400.0, 200.0, 100.0, 0.0);
        assert_eq!(cut_check(P45, 3, &tr, 0.0).fix, Some(Nudge { dx: 80.0, dy: 0.0 }));
        assert_eq!(cut_check(P45, 3, &tr, -10.0).fix, Some(Nudge { dx: 80.0, dy: 0.0 }));
        assert_eq!(cut_check(P45, 3, &tr, f64::NAN).fix, Some(Nudge { dx: 80.0, dy: 0.0 }));
        assert_eq!(cut_check(P45, 3, &tr, 50.0).fix, Some(Nudge { dx: 130.0, dy: 0.0 }));
    }

    #[test]
    fn a_fixed_box_has_no_cuts() {
        // Property over a grid of sizes, positions, rotations, aspects and pads.
        let mut checked = 0;
        for aspect in [Aspect::Portrait4x5, Aspect::Square, Aspect::Portrait3x4] {
            for n in [2, 3, 7] {
                let (w, h) = aspect.slide_size();
                let world_w = (w * n) as f64;
                for size in [(40.0, 30.0), (300.0, 120.0), (900.0, 400.0), (1031.0, 60.0)] {
                    for rot in [0.0, 17.0, 90.0, 180.0, -33.0] {
                        for pad in [0.0, SEAM_SAFE_PAD, 100.0] {
                            let mut x = -size.0;
                            while x <= world_w + size.0 {
                                for y in [-40.0, 0.0, h as f64 / 2.0, h as f64 + 20.0] {
                                    let tr = t(x, y, size.0, size.1, rot);
                                    let c = cut_check(aspect, n, &tr, pad);
                                    if let Some(fix) = c.fix {
                                        assert!(!c.cuts.is_empty());
                                        let after = cut_check(aspect, n, &nudged(tr, fix), pad);
                                        assert!(after.cuts.is_empty(), "{aspect:?} ×{n} {tr:?} pad {pad}: {after:?}");
                                        checked += 1;
                                    }
                                }
                                x += 37.0;
                            }
                        }
                    }
                }
            }
        }
        assert!(checked > 1000, "only {checked} fixes exercised");
    }

    fn text_layer(id: &str, tr: Transform, text: &str) -> Layer {
        Layer {
            id: id.into(),
            kind: LayerKind::Text {
                text: text.into(),
                font: "Inter".into(),
                font_size: 96.0,
                line_height: 1.2,
                color: crate::model::Rgba8::BLACK,
                align: crate::model::TextAlign::Center,
                weight: 400,
                outline: None,
                shadow: None,
            },
            transform: tr,
            opacity: 1.0,
            blend: crate::model::BlendMode::Normal,
            mask: None,
            locked: false,
            hidden: false,
            frame: None,
        }
    }

    #[test]
    fn text_cut_issues_lists_visible_text_on_a_cut_bottom_first() {
        let mut p = Project::new("p", P45, 3);
        let across = t(1100.0, 400.0, 200.0, 100.0, 0.0);
        p.layers.push(text_layer("b", t(2160.0, 400.0, 200.0, 100.0, 0.0), "second"));
        p.layers.push(text_layer("clear", t(500.0, 400.0, 200.0, 100.0, 0.0), "fine"));
        p.layers.push(text_layer("hidden", across, "hidden"));
        p.layers[2].hidden = true;
        p.layers.push(text_layer("empty", across, " \n"));
        let mut shape = text_layer("shape", across, "");
        shape.kind = LayerKind::Shape { shape: crate::model::ShapeKind::Rect, fill: crate::model::Rgba8::BLACK };
        p.layers.push(shape);
        p.layers.push(text_layer("locked", across, "still exported"));
        p.layers[5].locked = true;
        p.layers.push(text_layer("wide", t(1100.0, 400.0, 1100.0, 100.0, 0.0), "too wide"));
        p.layers.push(text_layer("off", t(-500.0, 400.0, 200.0, 100.0, 0.0), "off canvas"));

        let issues = text_cut_issues(&p);
        let ids: Vec<_> = issues.iter().map(|i| i.layer_id.as_str()).collect();
        assert_eq!(ids, vec!["b", "locked", "wide"]);
        assert_eq!(issues[0].cuts, vec![seam(2160.0)]);
        assert_eq!(issues[0].fix, Some(Nudge { dx: 124.0, dy: 0.0 }));
        assert_eq!(issues[1].fix, Some(Nudge { dx: 104.0, dy: 0.0 }));
        assert_eq!(issues[2].cuts, vec![seam(1080.0)]);
        assert_eq!(issues[2].fix, None);
        assert!(text_cut_issues(&Project::new("e", P45, 3)).is_empty());
    }

    #[test]
    fn profile_grid_crop_is_a_centred_three_by_four() {
        assert_eq!(profile_grid_crop(Aspect::Portrait3x4), Rect { x: 0.0, y: 0.0, w: 1080.0, h: 1440.0 });
        assert_eq!(profile_grid_crop(Aspect::Portrait4x5), Rect { x: 33.75, y: 0.0, w: 1012.5, h: 1350.0 });
        assert_eq!(profile_grid_crop(Aspect::Square), Rect { x: 135.0, y: 0.0, w: 810.0, h: 1080.0 });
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

    // ---- Slice C (lane C1) ---------------------------------------------------

    /// Slice B's `cut_check`, verbatim, before it moved onto `cut_check_rects`.
    fn cut_check_slice_b(aspect: Aspect, slide_count: u32, t: &Transform, pad: f64) -> CutCheck {
        let (w, h) = aspect.slide_size();
        let (w, h) = (w as f64, h as f64);
        let world_w = slide_count as f64 * w;
        let b = layer_world_bounds(t);
        let (x0, x1, y0, y1) = (b.x, b.x + b.w, b.y, b.y + b.h);
        let off_canvas = x1 <= CUT_EPS || x0 >= world_w - CUT_EPS || y1 <= CUT_EPS || y0 >= h - CUT_EPS;
        if off_canvas {
            return CutCheck { cuts: Vec::new(), fix: None };
        }
        let mut cuts = Vec::new();
        let edge = |axis, pos| Cut { kind: CutKind::CanvasEdge, axis, pos };
        if x0 < -CUT_EPS {
            cuts.push(edge(SnapAxis::X, 0.0));
        }
        for i in 1..slide_count {
            let s = i as f64 * w;
            if x0 < s - CUT_EPS && x1 > s + CUT_EPS {
                cuts.push(Cut { kind: CutKind::Seam, axis: SnapAxis::X, pos: s });
            }
        }
        if x1 > world_w + CUT_EPS {
            cuts.push(edge(SnapAxis::X, world_w));
        }
        if y0 < -CUT_EPS {
            cuts.push(edge(SnapAxis::Y, 0.0));
        }
        if y1 > h + CUT_EPS {
            cuts.push(edge(SnapAxis::Y, h));
        }
        if cuts.is_empty() {
            return CutCheck { cuts, fix: None };
        }
        let pad = pad.max(0.0);
        let last = slide_count.max(1) - 1;
        let k = (((x0 + x1) / 2.0 / w).floor().max(0.0) as u32).min(last) as f64;
        let fix = match (shift_into(x0, x1, k * w + pad, (k + 1.0) * w - pad), shift_into(y0, y1, pad, h - pad)) {
            (Some(dx), Some(dy)) => Some(Nudge { dx, dy }),
            _ => None,
        };
        CutCheck { cuts, fix }
    }

    #[test]
    fn cut_check_rects_on_the_box_is_slice_b_cut_check() {
        let mut checked = 0;
        for aspect in [Aspect::Portrait4x5, Aspect::Square, Aspect::Portrait3x4] {
            for n in [0, 1, 2, 3, 7, 20] {
                let (w, h) = aspect.slide_size();
                let world_w = (w * n.max(1)) as f64;
                for size in [(40.0, 30.0), (300.0, 120.0), (900.0, 400.0), (1031.0, 60.0), (3400.0, 1500.0)] {
                    for rot in [0.0, 17.0, 45.0, 90.0, -33.0] {
                        for pad in [0.0, SEAM_SAFE_PAD, -10.0, f64::NAN, 100.0] {
                            let mut x = -size.0;
                            while x <= world_w + size.0 {
                                for y in [-60.0, -40.0, 0.0, 30.0, h as f64 / 2.0, h as f64 - 10.0, h as f64 + 20.0] {
                                    let tr = t(x, y, size.0, size.1, rot);
                                    let old = cut_check_slice_b(aspect, n, &tr, pad);
                                    assert_eq!(cut_check(aspect, n, &tr, pad), old, "{aspect:?} ×{n} {tr:?} pad {pad}");
                                    let rects = cut_check_rects(aspect, n, &[layer_world_bounds(&tr)], pad);
                                    assert_eq!(rects, old, "{aspect:?} ×{n} {tr:?} pad {pad}");
                                    checked += 1;
                                }
                                x += 41.0;
                            }
                        }
                    }
                }
            }
        }
        assert!(checked > 100_000, "only {checked} cases");
    }

    #[test]
    fn cut_check_rects_unions_the_cuts_and_fixes_the_union() {
        let r = |x: f64, y: f64, w: f64, h: f64| Rect { x, y, w, h };
        // No rects: nothing to cut.
        assert_eq!(cut_check_rects(P45, 3, &[], SEAM_SAFE_PAD), CutCheck { cuts: vec![], fix: None });
        // One line clear, one across seam 2160 and the bottom: both cuts, in order.
        let lines = [r(1200.0, 400.0, 300.0, 80.0), r(2100.0, 1300.0, 200.0, 80.0)];
        let c = cut_check_rects(P45, 3, &lines, SEAM_SAFE_PAD);
        assert_eq!(c.cuts, vec![seam(2160.0), edge(SnapAxis::Y, 1350.0)]);
        // The fix is on the union 1200..2300 × 400..1380 (centre 1750, slide 1):
        // 1100 wide does not fit a slide, so no fix.
        assert_eq!(c.fix, None);
        // Two lines across the same seam: one cut, not two.
        let lines = [r(1000.0, 300.0, 200.0, 80.0), r(1020.0, 400.0, 120.0, 80.0)];
        let c = cut_check_rects(P45, 3, &lines, SEAM_SAFE_PAD);
        assert_eq!(c, CutCheck { cuts: vec![seam(1080.0)], fix: Some(Nudge { dx: 104.0, dy: 0.0 }) });
        // A line wholly off the canvas is not cut, but still moves with the fix.
        let lines = [r(-300.0, 300.0, 200.0, 80.0), r(500.0, 300.0, 200.0, 80.0)];
        assert!(cut_check_rects(P45, 3, &lines, SEAM_SAFE_PAD).cuts.is_empty());
        let lines = [r(-300.0, 300.0, 200.0, 80.0), r(-50.0, 300.0, 200.0, 80.0)];
        let c = cut_check_rects(P45, 3, &lines, SEAM_SAFE_PAD);
        assert_eq!(c, CutCheck { cuts: vec![edge(SnapAxis::X, 0.0)], fix: Some(Nudge { dx: 324.0, dy: 0.0 }) });
    }

    #[test]
    fn ink_inside_the_box_clear_of_the_seam_is_not_cut() {
        let mut p = Project::new("p", P45, 3);
        // Box 880..1280 across seam 1080; the centred line's ink is 960..1060.
        p.layers.push(text_layer("a", t(1080.0, 400.0, 400.0, 200.0, 0.0), "hi"));
        assert_eq!(text_cut_issues(&p).len(), 1);
        let ink = |lines: Vec<Rect>| HashMap::from([("a".to_string(), TextInk { lines })]);
        let left = Rect { x: 80.0, y: 60.0, w: 100.0, h: 80.0 };
        assert!(text_cut_issues_ink(&p, &ink(vec![left])).is_empty());
        // Ink across the seam (local 150..250 → world 1030..1130): cut, fixed on the ink.
        let across = Rect { x: 150.0, y: 60.0, w: 100.0, h: 80.0 };
        let issues = text_cut_issues_ink(&p, &ink(vec![left, across]));
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].cuts, vec![seam(1080.0)]);
        // Union 960..1130, centre 1045 on slide 0: right edge to 1080 − 24.
        assert_eq!(issues[0].fix, Some(Nudge { dx: -74.0, dy: 0.0 }));
        // Measured with no ink: nothing to cut. Not measured: the box.
        assert!(text_cut_issues_ink(&p, &ink(vec![])).is_empty());
        assert_eq!(text_cut_issues_ink(&p, &HashMap::new()), text_cut_issues(&p));
        // Hidden layers stay out, as in text_cut_issues.
        p.layers[0].hidden = true;
        assert!(text_cut_issues_ink(&p, &ink(vec![across])).is_empty());
    }

    #[test]
    fn ink_is_mapped_by_the_layer_transform() {
        let mut p = Project::new("p", P45, 3);
        // 400 × 200 rotated 90°: world 980..1180 × 200..600. Local line
        // y 0..40 is the right-hand strip x 1140..1180 after a clockwise turn.
        p.layers.push(text_layer("a", t(1080.0, 400.0, 400.0, 200.0, 90.0), "hi"));
        let ink = |r: Rect| HashMap::from([("a".to_string(), TextInk { lines: vec![r] })]);
        assert!(text_cut_issues_ink(&p, &ink(Rect { x: 0.0, y: 0.0, w: 400.0, h: 40.0 })).is_empty());
        let issues = text_cut_issues_ink(&p, &ink(Rect { x: 0.0, y: 160.0, w: 400.0, h: 40.0 }));
        assert!(issues.is_empty(), "local bottom strip is world 980..1020: {issues:?}");
        let issues = text_cut_issues_ink(&p, &ink(Rect { x: 0.0, y: 60.0, w: 400.0, h: 80.0 }));
        assert_eq!(issues[0].cuts, vec![seam(1080.0)]);
        // Flipped: the local left strip lands on the right.
        p.layers[0].transform = Transform { flip_x: true, ..t(1080.0, 400.0, 400.0, 200.0, 0.0) };
        let issues = text_cut_issues_ink(&p, &ink(Rect { x: 0.0, y: 0.0, w: 100.0, h: 200.0 }));
        assert!(issues.is_empty(), "local 0..100 flipped is world 1180..1280: {issues:?}");
    }

    #[test]
    fn seam_safe_on_ink_is_never_worse_than_on_the_box() {
        // Ink inside the box can only lose cuts, never gain one.
        let mut checked = 0;
        for aspect in [Aspect::Portrait4x5, Aspect::Portrait3x4] {
            let (w, h) = aspect.slide_size();
            for rot in [0.0, 30.0, 90.0, 180.0] {
                for size in [(300.0, 120.0), (900.0, 400.0)] {
                    let mut x = -100.0;
                    while x < (w * 3) as f64 + 100.0 {
                        for y in [20.0, h as f64 / 2.0, h as f64 - 30.0] {
                            let mut p = Project::new("p", aspect, 3);
                            p.layers.push(text_layer("a", t(x, y, size.0, size.1, rot), "ink"));
                            let boxed = text_cut_issues(&p);
                            for lines in [
                                vec![Rect { x: 0.0, y: 0.0, w: size.0, h: size.1 }],
                                vec![Rect { x: size.0 * 0.3, y: 10.0, w: size.0 * 0.4, h: size.1 / 3.0 }],
                                vec![
                                    Rect { x: 5.0, y: 0.0, w: size.0 * 0.5, h: size.1 / 2.0 },
                                    Rect { x: size.0 * 0.25, y: size.1 / 2.0, w: size.0 * 0.75, h: size.1 / 2.0 },
                                ],
                            ] {
                                let ink = HashMap::from([("a".to_string(), TextInk { lines })]);
                                let on_ink = text_cut_issues_ink(&p, &ink);
                                if let Some(i) = on_ink.first() {
                                    let b = &boxed[0];
                                    assert!(i.cuts.iter().all(|c| b.cuts.contains(c)), "{i:?} vs {b:?}");
                                }
                                checked += 1;
                            }
                        }
                        x += 53.0;
                    }
                }
            }
        }
        assert!(checked > 1000, "only {checked} cases");
    }

    #[test]
    fn blur_source_size_shrinks_with_the_blur_and_never_upsizes() {
        assert_eq!(blur_source_size(4000, 3000, 0.0), (4000, 3000));
        assert_eq!(blur_source_size(4000, 3000, -1.0), (4000, 3000));
        assert_eq!(blur_source_size(4000, 3000, f32::NAN), (4000, 3000));
        assert_eq!(blur_source_size(0, 0, 0.0), (1, 1));
        assert_eq!(blur_source_size(4000, 3000, 0.01), (1024, 768));
        assert_eq!(blur_source_size(3000, 4000, 0.05), (240, 320));
        assert_eq!(blur_source_size(4000, 3000, 0.1), (160, 120));
        // Already small: kept.
        assert_eq!(blur_source_size(120, 90, 0.1), (120, 90));
        // A thin panorama keeps at least one pixel.
        assert_eq!(blur_source_size(40000, 10, 0.1), (160, 1));
        for (sw, sh) in [(4000, 3000), (3000, 4000), (1024, 1024), (500, 9000), (64, 48)] {
            let mut prev = (u32::MAX, u32::MAX);
            for i in 0..=100 {
                let blur = i as f32 * 0.001;
                let (w, h) = blur_source_size(sw, sh, blur);
                assert!(w <= sw && h <= sh, "upsized {sw}×{sh} at {blur}");
                if blur > 0.0 {
                    assert!(w.max(h) <= MAX_BLUR_SOURCE_EDGE);
                }
                assert!(w <= prev.0 && h <= prev.1, "grew at {blur}");
                // Scaled as one: the short edge is the long edge's scale, rounded.
                let s = w.max(h) as f64 / sw.max(sh) as f64;
                let off = |a: u32, b: u32| (a as f64 - b as f64 * s).abs();
                assert!(off(w, sw) <= 0.5 + 1e-9 && off(h, sh) <= 0.5 + 1e-9, "{w}×{h} vs {sw}×{sh}");
                prev = (w, h);
            }
        }
    }

    fn image_layer(tr: Transform, adjust: Option<crate::model::ImageAdjust>) -> Layer {
        let mut l = text_layer("img", tr, "");
        l.kind = LayerKind::Image {
            asset: crate::model::AssetId("a".into()),
            src_width: 4000,
            src_height: 3000,
            crop: CropRect::FULL,
            adjust,
        };
        l
    }

    #[test]
    fn layer_decode_size_caps_a_blurred_photo_at_the_blur_size() {
        let canvas = t(1620.0, 675.0, 3240.0, 2430.0, 0.0);
        assert_eq!(layer_decode_size(&image_layer(canvas, None)), Some((3240, 2430)));
        let adjust = |blur| Some(crate::model::ImageAdjust { filter: None, amount: 1.0, blur });
        assert_eq!(layer_decode_size(&image_layer(canvas, adjust(0.0))), Some((3240, 2430)));
        assert_eq!(layer_decode_size(&image_layer(canvas, adjust(0.05))), Some((320, 240)));
        // A small blurred layer already decodes below the blur size.
        let small = t(100.0, 100.0, 200.0, 150.0, 0.0);
        assert_eq!(layer_decode_size(&image_layer(small, adjust(0.01))), Some((200, 150)));
        assert_eq!(layer_decode_size(&text_layer("t", small, "x")), None);
    }

    /// Every point of a path, control points included.
    fn path_points(cmds: &[PathCmd]) -> Vec<(f64, f64)> {
        cmds.iter()
            .flat_map(|c| match *c {
                PathCmd::MoveTo { x, y } | PathCmd::LineTo { x, y } => vec![(x, y)],
                PathCmd::CubicTo { x1, y1, x2, y2, x, y } => vec![(x1, y1), (x2, y2), (x, y)],
                PathCmd::Close => vec![],
            })
            .collect()
    }

    #[test]
    fn arch_and_blob_paths_are_closed_and_inside_the_box() {
        let mut masks = vec![Mask::Arch];
        masks.extend((0..7).map(|variant| Mask::Blob { variant }));
        for mask in &masks {
            for (w, h) in [(100.0, 80.0), (80.0, 300.0), (1080.0, 1350.0), (300.0, 40.0), (-120.0, 90.0), (50.0, -70.0)] {
                let cmds = mask_path(mask, w, h);
                assert!(matches!(cmds[0], PathCmd::MoveTo { .. }), "{mask:?}");
                assert_eq!(cmds.last(), Some(&PathCmd::Close), "{mask:?}");
                assert_eq!(cmds.iter().filter(|c| matches!(c, PathCmd::MoveTo { .. })).count(), 1);
                let (x0, x1, y0, y1) = (w.min(0.0), w.max(0.0), h.min(0.0), h.max(0.0));
                let pts = path_points(&cmds);
                for (x, y) in &pts {
                    assert!(*x >= x0 - 1e-9 && *x <= x1 + 1e-9 && *y >= y0 - 1e-9 && *y <= y1 + 1e-9, "{mask:?} {w}×{h}: ({x}, {y})");
                }
                // It reaches every side of the box.
                let reach = |f: &dyn Fn(&(f64, f64)) -> bool| pts.iter().any(f);
                assert!(reach(&|p| (p.0 - x0).abs() < 1e-9) && reach(&|p| (p.0 - x1).abs() < 1e-9), "{mask:?}");
                assert!(reach(&|p| (p.1 - y0).abs() < 1e-9) && reach(&|p| (p.1 - y1).abs() < 1e-9), "{mask:?}");
            }
        }
        // The variant is taken mod BLOB_VARIANTS; the variants differ.
        assert_eq!(mask_path(&Mask::Blob { variant: 4 }, 10.0, 10.0), mask_path(&Mask::Blob { variant: 1 }, 10.0, 10.0));
        assert_ne!(mask_path(&Mask::Blob { variant: 0 }, 10.0, 10.0), mask_path(&Mask::Blob { variant: 1 }, 10.0, 10.0));
        assert_ne!(mask_path(&Mask::Blob { variant: 1 }, 10.0, 10.0), mask_path(&Mask::Blob { variant: 2 }, 10.0, 10.0));
    }

    #[test]
    fn an_arch_is_a_half_circle_on_a_rectangle() {
        let cmds = mask_path(&Mask::Arch, 200.0, 300.0);
        assert_eq!(cmds[0], PathCmd::MoveTo { x: 0.0, y: 300.0 });
        assert_eq!(cmds[1], PathCmd::LineTo { x: 0.0, y: 100.0 });
        assert!(matches!(cmds[2], PathCmd::CubicTo { x, y, .. } if x == 100.0 && y == 0.0));
        assert!(matches!(cmds[3], PathCmd::CubicTo { x, y, .. } if x == 200.0 && y == 100.0));
        assert_eq!(cmds[4], PathCmd::LineTo { x: 200.0, y: 300.0 });
        // Squat box: the top is a half ellipse as tall as the box.
        let cmds = mask_path(&Mask::Arch, 400.0, 100.0);
        assert_eq!(cmds[1], PathCmd::LineTo { x: 0.0, y: 100.0 });
        assert!(matches!(cmds[2], PathCmd::CubicTo { x, y, .. } if x == 200.0 && y == 0.0));
    }
}
