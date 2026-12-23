//! Collage layouts (Phase 2, P7): pure data and maths, no pixels, not behind
//! `engine` (the preview reads them through `carousel-wasm`).
//!
//! A collage is just image layers with cover crops and optional masks: a
//! layout only says where the cells go. There are no empty frames and no
//! groups.

use serde::Serialize;

use crate::error::{Error, Result};
use crate::geometry::Rect;
use crate::model::Aspect;

/// One collage template (`list_layouts`).
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutInfo {
    /// Stable id saved nowhere but used by the UI, e.g. `"split2v"`.
    pub id: &'static str,
    pub label: &'static str,
    /// Slides the template spans, 1..=3.
    pub slides: u32,
    /// Photo cells in fill order (the first photo goes in the first cell),
    /// normalised to the span: `x` 0..1 across all `slides` slides, `y` 0..1
    /// down the slide height. Before `gap` and `margin` are applied.
    pub cells: &'static [Rect],
}

/// A cell from its normalised edges.
const fn cell(x0: f64, y0: f64, x1: f64, y1: f64) -> Rect {
    Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

const THIRD: f64 = 1.0 / 3.0;
const TWO_THIRDS: f64 = 2.0 / 3.0;

/// Every template, in the order the Layout sheet shows them. One slide:
/// split2v (two side by side), split2h (two stacked), trio (one tall on the
/// left, two stacked on the right), trioCols, grid4 (2 × 2), mosaic5 (two
/// over three). Two slides: bridge2 (a wide cell across the seam between two
/// tall ones), strip4 (a band of four). Three slides: span3 (a panorama
/// across both seams over two halves), pano5 (five columns; the second and
/// fourth cross the seams).
pub static LAYOUTS: &[LayoutInfo] = &[
    LayoutInfo { id: "split2v", label: "Side by side", slides: 1, cells: &[cell(0.0, 0.0, 0.5, 1.0), cell(0.5, 0.0, 1.0, 1.0)] },
    LayoutInfo { id: "split2h", label: "Stacked", slides: 1, cells: &[cell(0.0, 0.0, 1.0, 0.5), cell(0.0, 0.5, 1.0, 1.0)] },
    LayoutInfo {
        id: "trio",
        label: "Trio",
        slides: 1,
        cells: &[cell(0.0, 0.0, 0.5, 1.0), cell(0.5, 0.0, 1.0, 0.5), cell(0.5, 0.5, 1.0, 1.0)],
    },
    LayoutInfo {
        id: "trioCols",
        label: "Columns",
        slides: 1,
        cells: &[cell(0.0, 0.0, THIRD, 1.0), cell(THIRD, 0.0, TWO_THIRDS, 1.0), cell(TWO_THIRDS, 0.0, 1.0, 1.0)],
    },
    LayoutInfo {
        id: "grid4",
        label: "Grid",
        slides: 1,
        cells: &[
            cell(0.0, 0.0, 0.5, 0.5),
            cell(0.5, 0.0, 1.0, 0.5),
            cell(0.0, 0.5, 0.5, 1.0),
            cell(0.5, 0.5, 1.0, 1.0),
        ],
    },
    LayoutInfo {
        id: "mosaic5",
        label: "Mosaic",
        slides: 1,
        cells: &[
            cell(0.0, 0.0, 0.5, 0.55),
            cell(0.5, 0.0, 1.0, 0.55),
            cell(0.0, 0.55, THIRD, 1.0),
            cell(THIRD, 0.55, TWO_THIRDS, 1.0),
            cell(TWO_THIRDS, 0.55, 1.0, 1.0),
        ],
    },
    LayoutInfo {
        id: "bridge2",
        label: "Bridge",
        slides: 2,
        cells: &[cell(0.25, 0.0, 0.75, 1.0), cell(0.0, 0.0, 0.25, 1.0), cell(0.75, 0.0, 1.0, 1.0)],
    },
    LayoutInfo {
        id: "span3",
        label: "Panorama",
        slides: 3,
        cells: &[cell(0.0, 0.0, 1.0, 0.62), cell(0.0, 0.62, 0.5, 1.0), cell(0.5, 0.62, 1.0, 1.0)],
    },
    LayoutInfo {
        id: "strip4",
        label: "Strip",
        slides: 2,
        cells: &[
            cell(0.0, 0.2, 0.25, 0.8),
            cell(0.25, 0.2, 0.5, 0.8),
            cell(0.5, 0.2, 0.75, 0.8),
            cell(0.75, 0.2, 1.0, 0.8),
        ],
    },
    LayoutInfo {
        id: "pano5",
        label: "Five across",
        slides: 3,
        cells: &[
            cell(0.0, 0.0, 0.2, 1.0),
            cell(0.2, 0.0, 0.4, 1.0),
            cell(0.4, 0.0, 0.6, 1.0),
            cell(0.6, 0.0, 0.8, 1.0),
            cell(0.8, 0.0, 1.0, 1.0),
        ],
    },
];

/// Every template, in the order the Layout sheet shows them.
pub fn list_layouts() -> &'static [LayoutInfo] {
    LAYOUTS
}

/// World rects (world px) of layout `id`'s cells, in fill order, placed on
/// slides `start_slide..start_slide + slides` of a `slide_count`-slide
/// project of `aspect`. `margin` (world px) is kept between the cells and
/// the span's outer edges (its top and bottom, the left of slide
/// `start_slide` and the right of its last slide); `gap` (world px) between
/// neighbouring cells. Every rect lies inside the world and no two overlap.
///
/// How: a normalised edge `a` maps into the span less its margins. An outer
/// edge (`a` = 0 or 1) lands on the margin exactly. An inner edge is
/// rounded to a whole world px `p` (so cells that touch at `gap` 0 share a
/// pixel-exact line) and the cells on either side stop `gap / 2` short of
/// it, so neighbours are exactly `gap` apart.
///
/// An error (`Error::InvalidArgument`) for an unknown id, when the span
/// runs past the last slide, for a negative or non-finite `gap` or
/// `margin`, or when they leave a cell no room.
pub fn layout_cells(
    aspect: Aspect,
    slide_count: u32,
    id: &str,
    start_slide: u32,
    gap: f64,
    margin: f64,
) -> Result<Vec<Rect>> {
    let layout = LAYOUTS
        .iter()
        .find(|l| l.id == id)
        .ok_or_else(|| Error::InvalidArgument(format!("no layout {id:?}")))?;
    if start_slide as u64 + layout.slides as u64 > slide_count as u64 {
        return Err(Error::InvalidArgument(format!(
            "layout {id:?} spans {} slides from slide {start_slide}, past the last of {slide_count}",
            layout.slides
        )));
    }
    if !(gap.is_finite() && gap >= 0.0 && margin.is_finite() && margin >= 0.0) {
        return Err(Error::InvalidArgument(format!("gap {gap} and margin {margin} must be finite and >= 0")));
    }
    let (sw, sh) = aspect.slide_size();
    let (sw, sh) = (sw as f64, sh as f64);
    let x_axis = Axis { lo: start_slide as f64 * sw, len: layout.slides as f64 * sw, margin, gap };
    let y_axis = Axis { lo: 0.0, len: sh, margin, gap };
    let mut rects = Vec::with_capacity(layout.cells.len());
    for c in layout.cells {
        let (x0, x1) = (x_axis.start(c.x), x_axis.end(c.x + c.w));
        let (y0, y1) = (y_axis.start(c.y), y_axis.end(c.y + c.h));
        if !(x1 > x0 && y1 > y0) {
            return Err(Error::InvalidArgument(format!(
                "gap {gap} and margin {margin} leave layout {id:?} a cell with no room"
            )));
        }
        rects.push(Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
    Ok(rects)
}

/// Normalised edges within this far of 0 or 1 are the span's outer edges.
const EDGE_EPS: f64 = 1e-9;

/// One axis of a layout's span: `lo..lo + len` world px.
struct Axis {
    lo: f64,
    len: f64,
    margin: f64,
    gap: f64,
}

impl Axis {
    /// The rounded world position of inner edge `a` (0 < a < 1). `a` is
    /// snapped to 1e-6 first, so one edge reached as `x` of one cell and
    /// `x + w` of its neighbour lands on the same pixel.
    fn inner(&self, a: f64) -> f64 {
        let a = (a * 1e6).round() / 1e6;
        (self.lo + self.margin + a * (self.len - 2.0 * self.margin)).round()
    }

    /// Where a cell whose normalised start is `a` starts.
    fn start(&self, a: f64) -> f64 {
        if a <= EDGE_EPS { self.lo + self.margin } else { self.inner(a) + self.gap / 2.0 }
    }

    /// Where a cell whose normalised end is `b` ends.
    fn end(&self, b: f64) -> f64 {
        if b >= 1.0 - EDGE_EPS { self.lo + self.len - self.margin } else { self.inner(b) - self.gap / 2.0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ASPECTS: [Aspect; 3] = [Aspect::Portrait4x5, Aspect::Square, Aspect::Portrait3x4];

    #[test]
    fn an_unknown_layout_is_an_error() {
        assert!(matches!(layout_cells(Aspect::Square, 3, "nope", 0, 0.0, 0.0), Err(Error::InvalidArgument(_))));
    }

    #[test]
    fn there_are_ten_templates_with_unique_ids_and_sane_cells() {
        let ids: Vec<&str> = LAYOUTS.iter().map(|l| l.id).collect();
        assert_eq!(
            ids,
            ["split2v", "split2h", "trio", "trioCols", "grid4", "mosaic5", "bridge2", "span3", "strip4", "pano5"]
        );
        assert_eq!(list_layouts().len(), LAYOUTS.len());
        for l in LAYOUTS {
            assert!((1..=3).contains(&l.slides), "{}", l.id);
            assert!(l.cells.len() >= 2 && !l.label.is_empty(), "{}", l.id);
            for (i, a) in l.cells.iter().enumerate() {
                assert!(a.x >= 0.0 && a.y >= 0.0 && a.w > 0.0 && a.h > 0.0, "{} {a:?}", l.id);
                assert!(a.x + a.w <= 1.0 + 1e-12 && a.y + a.h <= 1.0 + 1e-12, "{} {a:?}", l.id);
                for b in &l.cells[i + 1..] {
                    let overlap = a.x + a.w - 1e-9 > b.x && b.x + b.w - 1e-9 > a.x && a.y + a.h - 1e-9 > b.y && b.y + b.h - 1e-9 > a.y;
                    assert!(!overlap, "{}: {a:?} overlaps {b:?}", l.id);
                }
            }
        }
    }

    fn sides(r: &Rect) -> (f64, f64, f64, f64) {
        (r.x, r.x + r.w, r.y, r.y + r.h)
    }

    #[test]
    fn cells_are_inside_the_span_apart_by_the_gap_and_off_the_edges_by_the_margin() {
        let mut checked = 0;
        for aspect in ASPECTS {
            let (sw, sh) = aspect.slide_size();
            let (sw, sh) = (sw as f64, sh as f64);
            for l in LAYOUTS {
                for slide_count in [3, 5] {
                    for start in 0..=slide_count - l.slides {
                        for gap in [0.0, 16.0, 32.0, 7.0] {
                            for margin in [0.0, 16.0, 40.0, 12.5] {
                                let rects = layout_cells(aspect, slide_count, l.id, start, gap, margin).unwrap();
                                assert_eq!(rects.len(), l.cells.len());
                                let (span_x0, span_x1) = (start as f64 * sw, (start + l.slides) as f64 * sw);
                                for (i, (r, c)) in rects.iter().zip(l.cells).enumerate() {
                                    let (x0, x1, y0, y1) = sides(r);
                                    assert!(x0 >= span_x0 + margin && x1 <= span_x1 - margin, "{} {r:?}", l.id);
                                    assert!(y0 >= margin && y1 <= sh - margin, "{} {r:?}", l.id);
                                    // Outer edges sit on the margin exactly.
                                    let (cx0, cx1, cy0, cy1) = sides(c);
                                    if cx0 == 0.0 {
                                        assert_eq!(x0, span_x0 + margin);
                                    }
                                    if (cx1 - 1.0).abs() < 1e-12 {
                                        assert_eq!(x1, span_x1 - margin);
                                    }
                                    if cy0 == 0.0 {
                                        assert_eq!(y0, margin);
                                    }
                                    if (cy1 - 1.0).abs() < 1e-12 {
                                        assert_eq!(y1, sh - margin);
                                    }
                                    for (r2, c2) in rects[i + 1..].iter().zip(&l.cells[i + 1..]) {
                                        let (u0, u1, v0, v1) = sides(r2);
                                        let (cu0, cu1, cv0, cv1) = sides(c2);
                                        // No overlap.
                                        assert!(x1 <= u0 || u1 <= x0 || y1 <= v0 || v1 <= y0, "{}: {r:?} {r2:?}", l.id);
                                        // Neighbours sharing a normalised edge are exactly `gap` apart.
                                        let overlaps_y = cy0 < cv1 && cv0 < cy1;
                                        let overlaps_x = cx0 < cu1 && cu0 < cx1;
                                        if overlaps_y && (cx1 - cu0).abs() < 1e-9 {
                                            assert_eq!(u0 - x1, gap, "{}", l.id);
                                        }
                                        if overlaps_y && (cu1 - cx0).abs() < 1e-9 {
                                            assert_eq!(x0 - u1, gap, "{}", l.id);
                                        }
                                        if overlaps_x && (cy1 - cv0).abs() < 1e-9 {
                                            assert_eq!(v0 - y1, gap, "{}", l.id);
                                        }
                                        if overlaps_x && (cv1 - cy0).abs() < 1e-9 {
                                            assert_eq!(y0 - v1, gap, "{}", l.id);
                                        }
                                    }
                                }
                                // With no gap and no margin the cells of a full-cover
                                // template tile its span exactly.
                                if gap == 0.0 && margin == 0.0 && l.id != "strip4" {
                                    let area: f64 = rects.iter().map(|r| r.w * r.h).sum();
                                    assert_eq!(area, (span_x1 - span_x0) * sh, "{}", l.id);
                                }
                                checked += 1;
                            }
                        }
                    }
                }
            }
        }
        assert!(checked > 1000, "only {checked}");
    }

    #[test]
    fn inner_edges_land_on_whole_pixels() {
        // 4:5 grid4 at gap 16, margin 16: inner area 1048 × 1318, split at
        // 540 and 675; cells stop 8 short of them.
        let r = layout_cells(Aspect::Portrait4x5, 3, "grid4", 1, 16.0, 16.0).unwrap();
        assert_eq!(r[0], Rect { x: 1096.0, y: 16.0, w: 516.0, h: 651.0 });
        assert_eq!(r[3], Rect { x: 1628.0, y: 683.0, w: 516.0, h: 651.0 });
        // trioCols: thirds of 1080 are whole already.
        let r = layout_cells(Aspect::Square, 2, "trioCols", 0, 0.0, 0.0).unwrap();
        assert_eq!(r.iter().map(|c| (c.x, c.w)).collect::<Vec<_>>(), vec![(0.0, 360.0), (360.0, 360.0), (720.0, 360.0)]);
    }

    #[test]
    fn spanning_templates_cross_the_seams() {
        // bridge2 from slide 1 of 3 (4:5): its first cell crosses seam 2160.
        let r = layout_cells(Aspect::Portrait4x5, 3, "bridge2", 1, 16.0, 16.0).unwrap();
        assert!(r[0].x < 2160.0 && r[0].x + r[0].w > 2160.0, "{:?}", r[0]);
        assert!(r[1].x >= 1080.0 && r[2].x + r[2].w <= 3240.0);
        // pano5 and span3 cross both seams of a 3-slide span.
        let r = layout_cells(Aspect::Square, 3, "pano5", 0, 16.0, 16.0).unwrap();
        assert!(r[1].x < 1080.0 && r[1].x + r[1].w > 1080.0);
        assert!(r[3].x < 2160.0 && r[3].x + r[3].w > 2160.0);
        let r = layout_cells(Aspect::Square, 3, "span3", 0, 16.0, 16.0).unwrap();
        assert_eq!((r[0].x, r[0].x + r[0].w), (16.0, 3224.0));
    }

    #[test]
    fn bad_spans_gaps_and_margins_are_errors() {
        let bad = |r: Result<Vec<Rect>>| matches!(r, Err(Error::InvalidArgument(_)));
        assert!(bad(layout_cells(Aspect::Square, 2, "span3", 0, 0.0, 0.0)));
        assert!(bad(layout_cells(Aspect::Square, 3, "bridge2", 2, 0.0, 0.0)));
        assert!(bad(layout_cells(Aspect::Square, 3, "grid4", 3, 0.0, 0.0)));
        assert!(bad(layout_cells(Aspect::Square, 3, "grid4", u32::MAX, 0.0, 0.0)));
        assert!(layout_cells(Aspect::Square, 3, "bridge2", 1, 0.0, 0.0).is_ok());
        for (gap, margin) in [(-1.0, 0.0), (0.0, -1.0), (f64::NAN, 0.0), (0.0, f64::INFINITY), (1080.0, 0.0), (0.0, 540.0)] {
            assert!(bad(layout_cells(Aspect::Square, 3, "grid4", 0, gap, margin)), "{gap} {margin}");
        }
    }
}
