//! Frames (Phase 2, P2): vector overlays inside a layer's box, as paths the
//! export (tiny-skia) and the preview (Konva) both draw. Not behind
//! `engine`; the preview gets them through `carousel-wasm`.
//!
//! The photo still maps to the whole box (`geometry::image_to_world` is
//! untouched); the paper covers its edges. Drawing order, the same in
//! render.rs and draw.ts:
//! 1. clip to the mask (`geometry::mask_path`, non-zero as today), then,
//!    when `clip` is `Some`, intersect with `clip` filled **even-odd**;
//! 2. the content;
//! 3. the filter (image layers with `adjust.filter` only);
//! 4. `paper` filled **even-odd** with `Frame::color`, under the same clip
//!    (so the paper never shows outside the mask or inside a film hole).
//!
//! No frame (`Layer::frame == None`) means no extra clip and no paper: the
//! layer draws exactly as before.

use serde::{Deserialize, Serialize};

use crate::geometry::{PathCmd, map_path, mask_path};
use crate::model::{Frame, FrameStyle, MAX_FRAME_SIZE, Mask};

/// A frame's paths in the layer's local box (0..w, 0..h). Both are closed
/// and use the even-odd rule.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameGeometry {
    /// Extra clip, intersected with the mask's: the film's sprocket holes,
    /// the torn edge. `None` = the mask alone.
    pub clip: Option<Vec<PathCmd>>,
    /// The frame itself. Empty = nothing to fill.
    pub paper: Vec<PathCmd>,
}

/// Polaroid: the bottom margin is this many frame widths deep (less on a
/// box too short for it, see `frame_geometry`).
const POLAROID_BOTTOM: f64 = 3.0;
/// Film: sprocket holes, in frame widths (the band is 1 deep): width,
/// height, corner radius, and the pitch between hole centres.
const FILM_HOLE_W: f64 = 0.5;
const FILM_HOLE_H: f64 = 0.4;
const FILM_HOLE_R: f64 = 0.08;
const FILM_PITCH: f64 = 1.0;
/// At most this many holes per row (a hair-thin frame on a wide box).
const FILM_MAX_HOLES: f64 = 400.0;
/// Torn: a tooth every this many frame widths along the edge, each this
/// deep, min and max (< 1, so the paper band is never cut through).
const TORN_STEP: f64 = 0.6;
const TORN_DEPTH: (f64, f64) = (0.06, 0.45);
/// At most this many teeth per side (a hair-thin frame on a big box).
const TORN_MAX_TEETH: u32 = 400;
/// Torn: the fixed seed of the tooth pattern. Same box, same teeth, in
/// export and preview alike.
const TORN_SEED: u32 = 0x5eed_7042;

/// Paths of `frame` on a `w × h` box with `mask` (`None` = no mask).
/// `d = size · min(|w|, |h|)` is the frame width, with `size` clamped to
/// `0..=MAX_FRAME_SIZE` (NaN = 0); `d = 0` gives no clip and no paper.
/// Each subpath is closed; paper and clip are both filled even-odd.
///
/// - `Thin`: paper = the mask's path minus the mask's path on the box inset
///   by `d` (a rounded rect's inner radius is `radius − d`; a `Path` mask is
///   scaled about the box centre onto the inset box), so it follows the
///   mask. No mask = the box. `clip` = `None`.
/// - `Polaroid`: paper = the box minus a window inset `d` on the top, left
///   and right and `min(3d, (|h| − d) / 2)` at the bottom. `clip` = `None`.
/// - `Film`: paper = a band `d` deep along the top and one along the bottom,
///   each with a row of rounded sprocket holes (`0.5d × 0.4d`, one per `d`,
///   centred in the band and along the edge). `clip` = the box with the same
///   holes, so they are see-through (no photo, no paper).
/// - `Torn`: `clip` = a jagged outline just inside the box (teeth about
///   `0.6d` apart, `0.06d..0.45d` deep, from a fixed seed); paper = that
///   outline minus the box inset by `d`, a band with a torn outer edge.
///
/// `Film`, `Polaroid` and `Torn` ignore the mask (the renderer still clips
/// to it). Everything lies inside the box's extent; a negative `w` or `h`
/// shifts the paths onto it the right way up, as `mask_path` does for arch
/// and blob.
pub fn frame_geometry(frame: &Frame, mask: Option<&Mask>, w: f64, h: f64) -> FrameGeometry {
    let size = if frame.size > 0.0 { frame.size.min(MAX_FRAME_SIZE) as f64 } else { 0.0 };
    let (aw, ah) = (w.abs(), h.abs());
    let d = size * aw.min(ah);
    if d.is_nan() || d <= 0.0 {
        return FrameGeometry { clip: None, paper: Vec::new() };
    }
    let (ox, oy) = (w.min(0.0), h.min(0.0));
    let shift = |cmds: Vec<PathCmd>| map_path(&cmds, |x, y| (x + ox, y + oy));
    match frame.style {
        FrameStyle::Thin => FrameGeometry { clip: None, paper: thin_paper(mask, w, h, d) },
        FrameStyle::Polaroid => {
            let bottom = (POLAROID_BOTTOM * d).min((ah - d) / 2.0);
            let mut paper = rect(0.0, 0.0, aw, ah);
            paper.extend(rect(d, d, aw - d, ah - bottom));
            FrameGeometry { clip: None, paper: shift(paper) }
        }
        FrameStyle::Film => {
            let holes = film_holes(aw, ah, d);
            let mut clip = rect(0.0, 0.0, aw, ah);
            clip.extend_from_slice(&holes);
            let mut paper = rect(0.0, 0.0, aw, d);
            paper.extend(rect(0.0, ah - d, aw, ah));
            paper.extend(holes);
            FrameGeometry { clip: Some(shift(clip)), paper: shift(paper) }
        }
        FrameStyle::Torn => {
            let edge = torn_outline(aw, ah, d);
            let mut paper = edge.clone();
            paper.extend(rect(d, d, aw - d, ah - d));
            FrameGeometry { clip: Some(shift(edge)), paper: shift(paper) }
        }
    }
}

/// `Thin`'s paper: the mask on the box, then the mask on the box inset by `d`.
fn thin_paper(mask: Option<&Mask>, w: f64, h: f64, d: f64) -> Vec<PathCmd> {
    let mask = mask.unwrap_or(&Mask::Rect);
    let (aw, ah) = (w.abs(), h.abs());
    let (iw, ih) = (aw - 2.0 * d, ah - 2.0 * d);
    let mut paper;
    let inner;
    if let Mask::Path { commands } = mask {
        // Absolute local points: shrink them about the box centre.
        let (cx, cy, sx, sy) = (w / 2.0, h / 2.0, iw / aw, ih / ah);
        paper = commands.clone();
        inner = map_path(commands, |x, y| (cx + (x - cx) * sx, cy + (y - cy) * sy));
    } else {
        let (ox, oy) = (w.min(0.0), h.min(0.0));
        let inset = match mask {
            Mask::RoundedRect { radius } => Mask::RoundedRect { radius: (radius - d).max(0.0) },
            m => m.clone(),
        };
        paper = map_path(&mask_path(mask, aw, ah), |x, y| (x + ox, y + oy));
        inner = map_path(&mask_path(&inset, iw, ih), |x, y| (x + ox + d, y + oy + d));
    }
    paper.extend(inner);
    paper
}

/// A closed rectangle from `(x0, y0)` to `(x1, y1)`.
fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Vec<PathCmd> {
    vec![
        PathCmd::MoveTo { x: x0, y: y0 },
        PathCmd::LineTo { x: x1, y: y0 },
        PathCmd::LineTo { x: x1, y: y1 },
        PathCmd::LineTo { x: x0, y: y1 },
        PathCmd::Close,
    ]
}

/// The film's sprocket holes on an `aw × ah` box, top row then bottom row,
/// left to right: as many as fit at `FILM_PITCH · d` apart (at most
/// `FILM_MAX_HOLES`), centred.
fn film_holes(aw: f64, ah: f64, d: f64) -> Vec<PathCmd> {
    let pitch = (FILM_PITCH * d).max(aw / FILM_MAX_HOLES);
    let (hw, hh) = (FILM_HOLE_W * d, FILM_HOLE_H * d);
    let n = ((aw / pitch).floor() as u32).max(1);
    let left = (aw - n as f64 * pitch) / 2.0 + (pitch - hw) / 2.0;
    let hole = mask_path(&Mask::RoundedRect { radius: FILM_HOLE_R * d }, hw, hh);
    let mut cmds = Vec::new();
    for top in [(d - hh) / 2.0, ah - d + (d - hh) / 2.0] {
        for i in 0..n {
            let x = left + i as f64 * pitch;
            cmds.extend(map_path(&hole, |px, py| (px + x, py + top)));
        }
    }
    cmds
}

/// A deterministic number in `0..=1` for tooth `i` of the torn edge
/// (lowbias32 integer hash, so wasm and native agree to the bit).
fn torn_noise(i: u32) -> f64 {
    let mut x = i.wrapping_mul(0x9e37_79b9) ^ TORN_SEED;
    x ^= x >> 16;
    x = x.wrapping_mul(0x7feb_352d);
    x ^= x >> 15;
    x = x.wrapping_mul(0x846c_a68b);
    x ^= x >> 16;
    x as f64 / u32::MAX as f64
}

/// The torn edge on an `aw × ah` box: one closed polygon, clockwise from the
/// top-left. Each corner is pushed in by the least depth on both axes; along
/// each side, teeth about `TORN_STEP · d` apart (jittered by a fifth of
/// their spacing) are pushed in by a seeded depth in `TORN_DEPTH · d`.
fn torn_outline(aw: f64, ah: f64, d: f64) -> Vec<PathCmd> {
    let (lo, hi) = (TORN_DEPTH.0 * d, TORN_DEPTH.1 * d);
    // (corner, direction along the side, inward normal, length), clockwise.
    let sides = [
        ((0.0, 0.0), (1.0, 0.0), (0.0, 1.0), aw),
        ((aw, 0.0), (0.0, 1.0), (-1.0, 0.0), ah),
        ((aw, ah), (-1.0, 0.0), (0.0, -1.0), aw),
        ((0.0, ah), (0.0, -1.0), (1.0, 0.0), ah),
    ];
    let mut pts: Vec<(f64, f64)> = Vec::new();
    let mut tooth = 0u32;
    for ((sx, sy), (ux, uy), (nx, ny), len) in sides {
        // In along this side's normal and along the side (the previous side's normal).
        pts.push((sx + (ux + nx) * lo, sy + (uy + ny) * lo));
        let n = ((len / (TORN_STEP * d)).round() as u32).clamp(2, TORN_MAX_TEETH);
        let gap = len / n as f64;
        for k in 1..n {
            tooth += 1;
            let along = gap * (k as f64 + (torn_noise(2 * tooth) - 0.5) * 0.4);
            let inward = lo + (hi - lo) * torn_noise(2 * tooth + 1);
            pts.push((sx + ux * along + nx * inward, sy + uy * along + ny * inward));
        }
    }
    let mut cmds: Vec<PathCmd> = pts
        .iter()
        .enumerate()
        .map(|(k, &(x, y))| if k == 0 { PathCmd::MoveTo { x, y } } else { PathCmd::LineTo { x, y } })
        .collect();
    cmds.push(PathCmd::Close);
    cmds
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Rgba8;

    fn frame(style: FrameStyle, size: f32) -> Frame {
        Frame { style, color: Rgba8::WHITE, size }
    }

    const STYLES: [FrameStyle; 4] = [FrameStyle::Thin, FrameStyle::Film, FrameStyle::Polaroid, FrameStyle::Torn];

    fn masks() -> Vec<Option<Mask>> {
        vec![
            None,
            Some(Mask::Rect),
            Some(Mask::RoundedRect { radius: 30.0 }),
            Some(Mask::Ellipse),
            Some(Mask::Arch),
            Some(Mask::Blob { variant: 0 }),
            Some(Mask::Blob { variant: 1 }),
            Some(Mask::Blob { variant: 2 }),
        ]
    }

    /// The subpaths of `cmds` flattened to polygons (cubics in 32 steps).
    /// Panics unless every subpath starts with a move and ends with a close.
    fn polygons(cmds: &[PathCmd]) -> Vec<Vec<(f64, f64)>> {
        let mut out: Vec<Vec<(f64, f64)>> = Vec::new();
        let mut open = false;
        for c in cmds {
            match *c {
                PathCmd::MoveTo { x, y } => {
                    assert!(!open, "subpath not closed before a move");
                    out.push(vec![(x, y)]);
                    open = true;
                }
                PathCmd::LineTo { x, y } => {
                    assert!(open, "line outside a subpath");
                    out.last_mut().unwrap().push((x, y));
                }
                PathCmd::CubicTo { x1, y1, x2, y2, x, y } => {
                    assert!(open, "cubic outside a subpath");
                    let poly = out.last_mut().unwrap();
                    let (x0, y0) = *poly.last().unwrap();
                    for i in 1..=32 {
                        let t = i as f64 / 32.0;
                        let m = 1.0 - t;
                        let (a, b, c, d) = (m * m * m, 3.0 * m * m * t, 3.0 * m * t * t, t * t * t);
                        poly.push((a * x0 + b * x1 + c * x2 + d * x, a * y0 + b * y1 + c * y2 + d * y));
                    }
                }
                PathCmd::Close => {
                    assert!(open, "close outside a subpath");
                    open = false;
                }
            }
        }
        assert!(!open, "last subpath not closed");
        out
    }

    /// Even-odd fill test of point `p` against the whole path.
    fn inside(cmds: &[PathCmd], p: (f64, f64)) -> bool {
        let mut odd = false;
        for poly in polygons(cmds) {
            for i in 0..poly.len() {
                let (a, b) = (poly[i], poly[(i + 1) % poly.len()]);
                if (a.1 > p.1) != (b.1 > p.1) && p.0 < a.0 + (p.1 - a.1) * (b.0 - a.0) / (b.1 - a.1) {
                    odd = !odd;
                }
            }
        }
        odd
    }

    #[test]
    fn every_frame_path_is_closed_and_inside_the_box() {
        for style in STYLES {
            for mask in masks() {
                for (w, h) in [(400.0, 300.0), (90.0, 600.0), (1080.0, 1350.0), (-200.0, 150.0), (120.0, -80.0)] {
                    for size in [0.01, 0.06, 0.25, 1.0] {
                        let g = frame_geometry(&frame(style, size), mask.as_ref(), w, h);
                        assert!(!g.paper.is_empty(), "{style:?} {mask:?}");
                        let (x0, x1, y0, y1) = (w.min(0.0), w.max(0.0), h.min(0.0), h.max(0.0));
                        for path in std::iter::once(&g.paper).chain(g.clip.as_ref()) {
                            for poly in polygons(path) {
                                for (x, y) in poly {
                                    let ok = x >= x0 - 1e-9 && x <= x1 + 1e-9 && y >= y0 - 1e-9 && y <= y1 + 1e-9;
                                    assert!(ok, "{style:?} {mask:?} {w}×{h} size {size}: ({x}, {y})");
                                }
                            }
                        }
                        assert_eq!(g.clip.is_some(), matches!(style, FrameStyle::Film | FrameStyle::Torn));
                    }
                }
            }
        }
    }

    #[test]
    fn no_size_is_no_frame_and_the_size_is_clamped() {
        for style in STYLES {
            for size in [0.0, -0.1, f32::NAN] {
                let g = frame_geometry(&frame(style, size), None, 400.0, 300.0);
                assert_eq!(g, FrameGeometry { clip: None, paper: vec![] }, "{style:?} {size}");
            }
            assert_eq!(frame_geometry(&frame(style, 0.1), None, 0.0, 300.0).paper, vec![]);
            assert_eq!(
                frame_geometry(&frame(style, 1.0), None, 400.0, 300.0),
                frame_geometry(&frame(style, MAX_FRAME_SIZE), None, 400.0, 300.0)
            );
        }
    }

    #[test]
    fn a_thin_frame_is_a_band_that_follows_the_mask() {
        // 400 × 300 at 0.1: the band is 30 wide.
        for mask in masks() {
            let g = frame_geometry(&frame(FrameStyle::Thin, 0.1), mask.as_ref(), 400.0, 300.0);
            assert!(!inside(&g.paper, (200.0, 150.0)), "{mask:?}: the middle is open");
            // Halfway into the band at the middle of the left side (every mask reaches it).
            let outer = crate::geometry::mask_path(mask.as_ref().unwrap_or(&Mask::Rect), 400.0, 300.0);
            let left = (0..400).map(|x| x as f64 * 0.5).find(|&x| inside(&outer, (x, 150.0))).unwrap();
            assert!(inside(&g.paper, (left + 10.0, 150.0)), "{mask:?}: band at {left}");
            assert!(!inside(&g.paper, (left + 45.0, 150.0)), "{mask:?}: past the band");
        }
        // Rect: exactly the 30 px ring.
        let g = frame_geometry(&frame(FrameStyle::Thin, 0.1), None, 400.0, 300.0);
        assert!(inside(&g.paper, (29.0, 150.0)) && !inside(&g.paper, (31.0, 150.0)));
        assert!(inside(&g.paper, (200.0, 271.0)) && !inside(&g.paper, (200.0, 269.0)));
    }

    #[test]
    fn the_thin_inset_lies_inside_the_mask() {
        for mask in masks().into_iter().flatten() {
            for (w, h) in [(400.0, 300.0), (90.0, 600.0), (600.0, 90.0)] {
                let g = frame_geometry(&frame(FrameStyle::Thin, 0.2), Some(&mask), w, h);
                let polys = polygons(&g.paper);
                assert_eq!(polys.len(), 2, "{mask:?}");
                let outer = crate::geometry::mask_path(&mask, w, h);
                for &p in &polys[1] {
                    // Strictly inside: nudge towards the centre by a hair.
                    let q = (p.0 + (w / 2.0 - p.0) * 1e-6, p.1 + (h / 2.0 - p.1) * 1e-6);
                    assert!(inside(&outer, q), "{mask:?} {w}×{h}: inset point {p:?} outside the mask");
                }
            }
        }
        // A path mask is shrunk about the box centre onto the inset box.
        let tri = Mask::Path {
            commands: vec![
                PathCmd::MoveTo { x: 0.0, y: 0.0 },
                PathCmd::LineTo { x: 100.0, y: 0.0 },
                PathCmd::LineTo { x: 0.0, y: 100.0 },
                PathCmd::Close,
            ],
        };
        let g = frame_geometry(&frame(FrameStyle::Thin, 0.125), Some(&tri), 100.0, 100.0);
        assert_eq!(g.paper[4], PathCmd::MoveTo { x: 12.5, y: 12.5 });
        assert_eq!(g.paper[5], PathCmd::LineTo { x: 87.5, y: 12.5 });
    }

    #[test]
    fn a_polaroid_has_a_deeper_bottom_margin() {
        // 400 × 300 at 0.06: 18 at the top and sides, 54 at the bottom.
        let g = frame_geometry(&frame(FrameStyle::Polaroid, 0.06), None, 400.0, 300.0);
        assert_eq!(g.clip, None);
        for (p, paper) in [
            ((200.0, 17.0), true),
            ((200.0, 19.0), false),
            ((17.0, 150.0), true),
            ((19.0, 150.0), false),
            ((383.0, 150.0), true),
            ((381.0, 150.0), false),
            ((200.0, 247.0), true),
            ((200.0, 245.0), false),
            ((200.0, 150.0), false),
        ] {
            assert_eq!(inside(&g.paper, p), paper, "{p:?}");
        }
        // At the largest size the window still keeps half the height less a margin.
        let g = frame_geometry(&frame(FrameStyle::Polaroid, MAX_FRAME_SIZE), None, 400.0, 400.0);
        assert!(!inside(&g.paper, (200.0, 101.0)) && !inside(&g.paper, (200.0, 249.0)));
        assert!(inside(&g.paper, (200.0, 251.0)));
    }

    #[test]
    fn film_holes_are_cut_from_both_clip_and_paper() {
        // 400 × 300 at 0.1: bands 30 deep; 13 holes 15 × 12 per row, pitch 30,
        // centred: the first at x 12.5..27.5, y 9..21 (and 279..291).
        let g = frame_geometry(&frame(FrameStyle::Film, 0.1), None, 400.0, 300.0);
        let clip = g.clip.as_ref().unwrap();
        for hole in [(20.0, 15.0), (20.0, 285.0), (200.0, 15.0), (380.0, 285.0)] {
            assert!(!inside(clip, hole) && !inside(&g.paper, hole), "hole at {hole:?}");
        }
        for band in [(5.0, 15.0), (35.0, 15.0), (200.0, 3.0), (200.0, 27.0), (200.0, 295.0)] {
            assert!(inside(clip, band) && inside(&g.paper, band), "band at {band:?}");
        }
        for photo in [(200.0, 150.0), (200.0, 31.0), (200.0, 269.0)] {
            assert!(inside(clip, photo) && !inside(&g.paper, photo), "photo at {photo:?}");
        }
        assert_eq!(polygons(&g.paper).len(), 2 + 2 * 13);
    }

    #[test]
    fn a_torn_edge_is_jagged_inside_the_box_over_a_paper_band() {
        let g = frame_geometry(&frame(FrameStyle::Torn, 0.1), None, 400.0, 300.0);
        let clip = g.clip.as_ref().unwrap();
        assert_eq!(polygons(clip).len(), 1);
        // The very edge is torn away; the middle is the photo; 0.7·d is paper.
        for edge in [(200.0, 0.5), (0.5, 150.0), (399.5, 150.0), (200.0, 299.5), (0.5, 0.5)] {
            assert!(!inside(clip, edge), "{edge:?}");
        }
        assert!(inside(clip, (200.0, 150.0)) && !inside(&g.paper, (200.0, 150.0)));
        for band in [(200.0, 21.0), (21.0, 150.0), (379.0, 150.0), (200.0, 279.0)] {
            assert!(inside(clip, band) && inside(&g.paper, band), "{band:?}");
        }
        // Jagged: the depth varies along the edge.
        let ys: Vec<f64> = polygons(clip)[0].iter().filter(|p| p.1 < 15.0).map(|p| p.1).collect();
        let (lo, hi) = ys.iter().fold((f64::MAX, f64::MIN), |(a, b), &y| (a.min(y), b.max(y)));
        assert!(ys.len() > 10 && hi - lo > 5.0, "{ys:?}");
        // Fixed seed: the same box gives the same edge.
        assert_eq!(g, frame_geometry(&frame(FrameStyle::Torn, 0.1), None, 400.0, 300.0));
    }

    #[test]
    fn a_hair_thin_frame_has_a_bounded_number_of_teeth_and_holes() {
        for style in [FrameStyle::Film, FrameStyle::Torn] {
            let g = frame_geometry(&frame(style, 1e-7), None, 4000.0, 3000.0);
            assert!(g.paper.len() < 20_000, "{style:?}: {}", g.paper.len());
        }
    }
}
