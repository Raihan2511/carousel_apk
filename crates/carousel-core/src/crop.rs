//! Crop-in-frame maths (Phase 2, P8): not behind `engine`; the preview calls
//! it through `carousel-wasm`. The layer box never moves: these only change
//! `LayerKind::Image::crop`. The UI turns screen deltas into local ones with
//! `worldToLocal` and does no maths of its own.
//!
//! Every result is a `CropRect` inside `[0, 1]²` whose aspect in source
//! pixels (`w·src_w : h·src_h`) is the box's (`|box_w| : |box_h|`), so the
//! photo is never stretched and always covers the box.
//!
//! A crop of the box's aspect is `cover_crop`'s size times a zoom factor
//! `s` in `[1 / MAX_CROP_ZOOM, 1]`. `pan_crop` and `zoom_crop` first bring
//! any crop to that form (`fit`): one already in it keeps its exact numbers;
//! one of another aspect keeps its centre and its area in source pixels.
//! With a degenerate box or source (zero, or not finite) no aspect exists:
//! the crop is only clamped into `[0, 1]²`.

use crate::model::CropRect;

/// `zoom_crop` stops at this many times `cover_crop`'s magnification.
const MAX_CROP_ZOOM: f64 = 16.0;

/// The largest centred crop of a `src_w × src_h` original with the box's
/// aspect: the photo covers the box, cropped on one axis only.
pub fn cover_crop(src_w: u32, src_h: u32, box_w: f64, box_h: f64) -> CropRect {
    match cover_size(src_w, src_h, box_w, box_h) {
        Some((w, h)) => CropRect { x: (1.0 - w) / 2.0, y: (1.0 - h) / 2.0, w, h },
        None => CropRect::FULL,
    }
}

/// `crop` after dragging the photo by `(dx, dy)` local box px inside its box
/// (`+dx` moves the photo right, so the crop moves left), clamped so the
/// crop stays inside `[0, 1]²`. Size and aspect are unchanged.
pub fn pan_crop(crop: &CropRect, box_w: f64, box_h: f64, src_w: u32, src_h: u32, dx: f64, dy: f64) -> CropRect {
    let c = fit(crop, src_w, src_h, box_w, box_h);
    // A local px is `crop.w / box_w` of the original's width (signed: a
    // negative box draws the photo mirrored in local space).
    let x = c.x - finite_or_zero(dx * c.w / box_w);
    let y = c.y - finite_or_zero(dy * c.h / box_h);
    place(x, y, c.w, c.h)
}

/// `crop` after zooming the photo by `k` (> 1 zooms in, the photo grows)
/// about the local box point `(fx, fy)`, which stays over the same photo
/// pixel where the clamp allows. The crop never grows past the largest crop
/// of the box's aspect (`cover_crop`'s size) and stays inside `[0, 1]²`.
/// It never shrinks past `1 / 16` of that size either. A `k` that is not a
/// finite positive number zooms nothing.
#[allow(clippy::too_many_arguments)]
pub fn zoom_crop(
    crop: &CropRect,
    box_w: f64,
    box_h: f64,
    src_w: u32,
    src_h: u32,
    k: f64,
    fx: f64,
    fy: f64,
) -> CropRect {
    let c = fit(crop, src_w, src_h, box_w, box_h);
    let Some((cw, ch)) = cover_size(src_w, src_h, box_w, box_h) else {
        return c;
    };
    if !(k.is_finite() && k > 0.0) {
        return c;
    }
    let s = (c.w / cw / k).clamp(1.0 / MAX_CROP_ZOOM, 1.0);
    let (w, h) = (s * cw, s * ch);
    // The focal point as a fraction of the box; the original's point under
    // it stays under it.
    let (u, v) = (finite_or_zero(fx / box_w), finite_or_zero(fy / box_h));
    place(c.x + u * c.w - u * w, c.y + v * c.h - v * h, w, h)
}

/// `cover_crop`'s `(w, h)`: `None` when the box or the source has no aspect.
fn cover_size(src_w: u32, src_h: u32, box_w: f64, box_h: f64) -> Option<(f64, f64)> {
    let (bw, bh) = (box_w.abs(), box_h.abs());
    if src_w == 0 || src_h == 0 || !(bw.is_finite() && bh.is_finite() && bw > 0.0 && bh > 0.0) {
        return None;
    }
    // Box aspect over source aspect: > 1 = the box is the wider one.
    let r = (bw / bh) / (src_w as f64 / src_h as f64);
    Some(if r < 1.0 { (r, 1.0) } else { (1.0, 1.0 / r) })
}

/// `crop` at the box's aspect, `cover_crop`'s size times `s ≤ 1`, inside
/// `[0, 1]²`. See the module doc.
fn fit(crop: &CropRect, src_w: u32, src_h: u32, box_w: f64, box_h: f64) -> CropRect {
    let Some((cw, ch)) = cover_size(src_w, src_h, box_w, box_h) else {
        let w = clamp01(crop.w);
        let h = clamp01(crop.h);
        return place(crop.x, crop.y, w, h);
    };
    let (mut w, mut h) = (crop.w, crop.h);
    let same_aspect = (w * ch - h * cw).abs() <= 1e-12 * (w * ch).abs().max(h * cw);
    if !(same_aspect && w > 0.0 && w <= cw && h <= ch) {
        // Keep the area (w·h, so the zoom) and the centre.
        let area = w * h;
        let s = if area.is_finite() && area > 0.0 { (area / (cw * ch)).sqrt() } else { 1.0 };
        let s = s.clamp(1.0 / MAX_CROP_ZOOM, 1.0);
        (w, h) = (s * cw, s * ch);
    }
    let (cx, cy) = (crop.x + crop.w / 2.0, crop.y + crop.h / 2.0);
    if same_aspect && w == crop.w {
        place(crop.x, crop.y, w, h)
    } else {
        place(cx - w / 2.0, cy - h / 2.0, w, h)
    }
}

/// A `w × h` crop at `(x, y)` moved the least to lie inside `[0, 1]²`
/// (`w, h ≤ 1`); a NaN position goes to 0.
fn place(x: f64, y: f64, w: f64, h: f64) -> CropRect {
    let (x, y) = (finite_or_zero(x), finite_or_zero(y));
    CropRect { x: x.clamp(0.0, (1.0 - w).max(0.0)), y: y.clamp(0.0, (1.0 - h).max(0.0)), w, h }
}

fn clamp01(v: f64) -> f64 {
    if v.is_nan() { 1.0 } else { v.clamp(0.0, 1.0) }
}

fn finite_or_zero(v: f64) -> f64 {
    if v.is_finite() { v } else { 0.0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tiny deterministic generator for the property loops (xorshift64*).
    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> f64 {
            self.0 ^= self.0 >> 12;
            self.0 ^= self.0 << 25;
            self.0 ^= self.0 >> 27;
            (self.0.wrapping_mul(0x2545_f491_4f6c_dd1d) >> 11) as f64 / (1u64 << 53) as f64
        }

        fn range(&mut self, lo: f64, hi: f64) -> f64 {
            lo + (hi - lo) * self.next()
        }
    }

    fn assert_valid(c: &CropRect, src_w: u32, src_h: u32, box_w: f64, box_h: f64, what: &str) {
        let eps = 1e-9;
        assert!(c.x >= -eps && c.y >= -eps && c.w > 0.0 && c.h > 0.0, "{what}: {c:?}");
        assert!(c.x + c.w <= 1.0 + eps && c.y + c.h <= 1.0 + eps, "{what}: {c:?}");
        let crop_aspect = c.w * src_w as f64 / (c.h * src_h as f64);
        let box_aspect = box_w.abs() / box_h.abs();
        assert!((crop_aspect / box_aspect - 1.0).abs() < 1e-9, "{what}: {c:?} aspect {crop_aspect} vs {box_aspect}");
    }

    const SOURCES: [(u32, u32); 6] = [(4000, 3000), (3000, 4000), (1080, 1080), (6000, 1000), (1, 1), (97, 1531)];
    const BOXES: [(f64, f64); 6] = [(400.0, 300.0), (300.0, 300.0), (200.0, 900.0), (1080.0, 1350.0), (-500.0, 250.0), (0.5, 0.25)];

    #[test]
    fn a_cover_crop_fills_the_box_at_its_aspect() {
        for (sw, sh) in SOURCES {
            for (bw, bh) in BOXES {
                let c = cover_crop(sw, sh, bw, bh);
                assert_valid(&c, sw, sh, bw, bh, "cover");
                // Cropped on one axis only, and centred.
                assert!(c.w == 1.0 || c.h == 1.0, "{c:?}");
                assert!((c.x + c.w / 2.0 - 0.5).abs() < 1e-12 && (c.y + c.h / 2.0 - 0.5).abs() < 1e-12, "{c:?}");
            }
        }
        assert_eq!(cover_crop(4000, 3000, 400.0, 300.0), CropRect::FULL);
        assert_eq!(cover_crop(4000, 3000, 300.0, 300.0), CropRect { x: 0.125, y: 0.0, w: 0.75, h: 1.0 });
        assert_eq!(cover_crop(3000, 3000, 300.0, 600.0), CropRect { x: 0.25, y: 0.0, w: 0.5, h: 1.0 });
        assert_eq!(cover_crop(3000, 3000, 600.0, 300.0), CropRect { x: 0.0, y: 0.25, w: 1.0, h: 0.5 });
        // No aspect to keep: the whole photo.
        assert_eq!(cover_crop(0, 3000, 300.0, 300.0), CropRect::FULL);
        assert_eq!(cover_crop(4000, 3000, 0.0, 300.0), CropRect::FULL);
        assert_eq!(cover_crop(4000, 3000, f64::NAN, 300.0), CropRect::FULL);
    }

    #[test]
    fn pan_and_zoom_stay_inside_and_keep_the_aspect() {
        let mut rng = Rng(0x00c1_c0de);
        let mut checked = 0;
        for (sw, sh) in SOURCES {
            for (bw, bh) in BOXES {
                for _ in 0..200 {
                    // Any start, even a stretched or out-of-range crop.
                    let start = CropRect {
                        x: rng.range(-0.5, 1.2),
                        y: rng.range(-0.5, 1.2),
                        w: rng.range(0.0, 1.5),
                        h: rng.range(0.0, 1.5),
                    };
                    let (dx, dy) = (rng.range(-2.0, 2.0) * bw, rng.range(-2.0, 2.0) * bh);
                    let panned = pan_crop(&start, bw, bh, sw, sh, dx, dy);
                    assert_valid(&panned, sw, sh, bw, bh, "pan");
                    let k = rng.range(0.05, 8.0);
                    let (fx, fy) = (rng.range(0.0, 1.0) * bw, rng.range(0.0, 1.0) * bh);
                    let zoomed = zoom_crop(&panned, bw, bh, sw, sh, k, fx, fy);
                    assert_valid(&zoomed, sw, sh, bw, bh, "zoom");
                    let cover = cover_crop(sw, sh, bw, bh);
                    assert!(zoomed.w <= cover.w + 1e-12 && zoomed.h <= cover.h + 1e-12, "{zoomed:?} > {cover:?}");
                    // Panning a crop of the box's aspect keeps its size exactly.
                    let again = pan_crop(&zoomed, bw, bh, sw, sh, -dx, dy / 3.0);
                    assert_eq!((again.w, again.h), (zoomed.w, zoomed.h));
                    checked += 1;
                }
            }
        }
        assert_eq!(checked, 7200);
    }

    #[test]
    fn panning_moves_the_photo_with_the_finger() {
        // 4000 × 3000 in a 300² box: the cover crop is 0.75 wide, 225 px of
        // local box per 0.75 → 1 local px = 0.0025 of the photo's width.
        let cover = cover_crop(4000, 3000, 300.0, 300.0);
        let right = pan_crop(&cover, 300.0, 300.0, 4000, 3000, 10.0, 0.0);
        assert!((right.x - (0.125 - 0.025)).abs() < 1e-12, "{right:?}");
        let left = pan_crop(&cover, 300.0, 300.0, 4000, 3000, -10.0, 0.0);
        assert!((left.x - (0.125 + 0.025)).abs() < 1e-12, "{left:?}");
        // Clamped at the photo's edge; no room vertically.
        assert_eq!(pan_crop(&cover, 300.0, 300.0, 4000, 3000, 1e6, 50.0).x, 0.0);
        assert_eq!(pan_crop(&cover, 300.0, 300.0, 4000, 3000, -1e6, 50.0).x, 0.25);
        assert_eq!(pan_crop(&cover, 300.0, 300.0, 4000, 3000, 0.0, 50.0).y, 0.0);
        // A degenerate drag moves nothing.
        assert_eq!(pan_crop(&cover, 300.0, 300.0, 4000, 3000, f64::NAN, f64::INFINITY), cover);
    }

    #[test]
    fn zooming_keeps_the_focal_point_over_the_same_photo_pixel() {
        let (bw, bh, sw, sh) = (400.0, 300.0, 4000, 3000);
        let cover = cover_crop(sw, sh, bw, bh);
        // The photo point under local (fx, fy).
        let under = |c: &CropRect, fx: f64, fy: f64| (c.x + fx / bw * c.w, c.y + fy / bh * c.h);
        let z = zoom_crop(&cover, bw, bh, sw, sh, 2.0, 100.0, 75.0);
        assert!((z.w - 0.5).abs() < 1e-12 && (z.h - 0.5).abs() < 1e-12, "{z:?}");
        let (a, b) = (under(&cover, 100.0, 75.0), under(&z, 100.0, 75.0));
        assert!((a.0 - b.0).abs() < 1e-12 && (a.1 - b.1).abs() < 1e-12, "{a:?} vs {b:?}");
        // Zooming back out about the same point returns to the cover crop.
        let back = zoom_crop(&z, bw, bh, sw, sh, 0.5, 100.0, 75.0);
        for (p, q) in [(back.x, 0.0), (back.y, 0.0), (back.w, 1.0), (back.h, 1.0)] {
            assert!((p - q).abs() < 1e-12, "{back:?}");
        }
        // Never past the cover crop, never past 16×, and a bad k zooms nothing.
        assert_eq!(zoom_crop(&cover, bw, bh, sw, sh, 0.1, 0.0, 0.0), cover);
        let deep = zoom_crop(&cover, bw, bh, sw, sh, 1e9, 200.0, 150.0);
        assert!((deep.w - 1.0 / 16.0).abs() < 1e-12, "{deep:?}");
        for k in [0.0, -2.0, f64::NAN, f64::INFINITY] {
            assert_eq!(zoom_crop(&z, bw, bh, sw, sh, k, 10.0, 10.0), z, "k {k}");
        }
        // Zooming in at a corner keeps that corner.
        let corner = zoom_crop(&cover, bw, bh, sw, sh, 4.0, bw, bh);
        assert!((corner.x + corner.w - 1.0).abs() < 1e-12 && (corner.y + corner.h - 1.0).abs() < 1e-12, "{corner:?}");
    }

    #[test]
    fn a_crop_of_another_aspect_keeps_its_centre_and_area() {
        // A stretched quarter of the photo (0.5 × 0.5 of 4000 × 3000 in a 300² box).
        let c = CropRect { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
        let p = pan_crop(&c, 300.0, 300.0, 4000, 3000, 0.0, 0.0);
        assert_valid(&p, 4000, 3000, 300.0, 300.0, "fit");
        assert!((p.w * p.h - 0.25).abs() < 1e-12, "{p:?}");
        assert!((p.x + p.w / 2.0 - 0.5).abs() < 1e-12 && (p.y + p.h / 2.0 - 0.5).abs() < 1e-12, "{p:?}");
        // With no box aspect the crop is only clamped.
        let wild = CropRect { x: -1.0, y: 0.5, w: 2.0, h: 0.8 };
        let p = pan_crop(&wild, 0.0, 300.0, 4000, 3000, 5.0, 0.0);
        assert_eq!((p.x, p.w, p.h), (0.0, 1.0, 0.8));
        assert!((p.y - 0.2).abs() < 1e-12, "{p:?}");
    }
}
