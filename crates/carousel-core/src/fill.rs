//! Fill layers (Phase 2, P5): linear and radial gradients, paper and grain,
//! drawn by the core into the layer box on the same windowed path as text.
//! Each is a pure function of the local pixel position, so a slide equals
//! the crop of the panorama and a window equals the crop of the full render.
//!
//! Positions are layer-local (export pixels), so a fill looks the same at
//! any preview scale. Noise is a fixed integer hash of the position and the
//! seed: no random state, the same pixels on every run and every device.

use crate::error::{Error, Result};
use crate::model::{Fill, Layer, LayerKind, Rgba8};
use crate::text::{self, TextWindow};

/// Rasterise only `window` of a fill layer's raster at `scale`, calling
/// `put(x, y, straight_rgba)` once per pixel with window-relative (x, y),
/// exactly like `text::rasterize_text`: the full raster is
/// `text::text_raster_size(layer, scale)`, the window must lie inside it, and
/// every pixel equals the same pixel of the full render. An error for a
/// layer that is not a fill.
pub fn rasterize_fill(
    layer: &Layer,
    scale: f32,
    window: TextWindow,
    mut put: impl FnMut(u32, u32, [u8; 4]),
) -> Result<()> {
    let LayerKind::Fill { fill } = &layer.kind else {
        return Err(Error::Render(format!("layer {} is not a fill layer", layer.id)));
    };
    check_window(layer, scale, window)?;
    let shader = Shader::new(fill, layer.transform.width.abs() as f32, layer.transform.height.abs() as f32);
    for y in 0..window.h {
        let ry = window.y + y;
        for x in 0..window.w {
            let rx = window.x + x;
            // The pixel centre in local box units.
            let lx = (rx as f32 + 0.5) / scale;
            let ly = (ry as f32 + 0.5) / scale;
            put(x, y, shader.at(lx, ly, rx, ry));
        }
    }
    Ok(())
}

/// The checks every windowed rasteriser makes (`text::rasterize_text`'s):
/// a positive scale and a non-empty `window` inside the full raster.
/// Returns the full raster's size.
pub(crate) fn check_window(layer: &Layer, scale: f32, window: TextWindow) -> Result<(u32, u32)> {
    if !(scale.is_finite() && scale > 0.0) {
        return Err(Error::Render(format!("layer {}: scale {scale} must be positive", layer.id)));
    }
    let (w, h) = text::text_raster_size(layer, scale);
    if window.w == 0
        || window.h == 0
        || window.x as u64 + window.w as u64 > w as u64
        || window.y as u64 + window.h as u64 > h as u64
    {
        return Err(Error::Render(format!("layer {}: window {window:?} is outside its {w}x{h} raster", layer.id)));
    }
    Ok((w, h))
}

/// A fill set up for one box.
enum Shader {
    /// Colour at `t` = `(p − centre)·dir / len + 0.5`.
    Linear {
        from: [f32; 4],
        to: [f32; 4],
        centre: (f32, f32),
        dir: (f32, f32),
        len: f32,
    },
    /// `t` = elliptical distance from the centre, 1 at the corners.
    Radial {
        inner: [f32; 4],
        outer: [f32; 4],
        centre: (f32, f32),
        radii: (f32, f32),
    },
    Paper {
        base: Rgba8,
        seed: u32,
        fibre: (f32, f32),
    },
    Grain {
        base: Rgba8,
        amount: f32,
        seed: u32,
    },
}

/// Fibre directions for paper (unit vectors), picked by the seed: a table,
/// not `sin`/`cos`, so the texture is the same on every libm.
const FIBRES: [(f32, f32); 4] = [(1.0, 0.0), (0.966, 0.259), (0.966, -0.259), (0.866, 0.5)];

impl Shader {
    fn new(fill: &Fill, w: f32, h: f32) -> Self {
        let centre = (w / 2.0, h / 2.0);
        match *fill {
            Fill::Linear { from, to, angle_deg } => {
                let a = if angle_deg.is_finite() { f64::from(angle_deg).to_radians() } else { 0.0 };
                // Clockwise with y down, so 90° runs top to bottom.
                let dir = (a.cos() as f32, a.sin() as f32);
                // CSS's gradient line: the box's corners land on 0 and 1.
                let len = (w * dir.0.abs() + h * dir.1.abs()).max(f32::MIN_POSITIVE);
                Shader::Linear { from: premul(from), to: premul(to), centre, dir, len }
            }
            Fill::Radial { inner, outer } => Shader::Radial {
                inner: premul(inner),
                outer: premul(outer),
                centre,
                // An ellipse with the box's aspect through its corners.
                radii: (
                    (centre.0 * std::f32::consts::SQRT_2).max(f32::MIN_POSITIVE),
                    (centre.1 * std::f32::consts::SQRT_2).max(f32::MIN_POSITIVE),
                ),
            },
            Fill::Paper { base, seed } => Shader::Paper { base, seed, fibre: FIBRES[(hash(0, 0, seed) % 4) as usize] },
            Fill::Grain { base, amount, seed } => {
                Shader::Grain { base, amount: if amount.is_finite() { amount.clamp(0.0, 1.0) } else { 0.0 }, seed }
            }
        }
    }

    /// Straight RGBA at local point (lx, ly), which is raster pixel (rx, ry).
    fn at(&self, lx: f32, ly: f32, rx: u32, ry: u32) -> [u8; 4] {
        match *self {
            Shader::Linear { from, to, centre, dir, len } => {
                let t = ((lx - centre.0) * dir.0 + (ly - centre.1) * dir.1) / len + 0.5;
                gradient(from, to, t, rx, ry)
            }
            Shader::Radial { inner, outer, centre, radii } => {
                let (dx, dy) = ((lx - centre.0) / radii.0, (ly - centre.1) / radii.1);
                gradient(inner, outer, (dx * dx + dy * dy).sqrt(), rx, ry)
            }
            Shader::Paper { base, seed, fibre } => {
                // Soft mottling at two sizes.
                let cloud = 0.6 * value_noise(lx / 90.0, ly / 90.0, seed)
                    + 0.4 * value_noise(lx / 23.0, ly / 23.0, seed ^ 1)
                    - 0.5;
                // Fibres: noise stretched along one direction.
                let (u, v) = (lx * fibre.0 + ly * fibre.1, ly * fibre.0 - lx * fibre.1);
                let fibres = value_noise(u / 60.0, v / 1.6, seed ^ 2) - 0.5;
                // Tooth: a little per-pixel speckle.
                let tooth = unit(hash(lx.floor() as i32, ly.floor() as i32, seed ^ 3)) - 0.5;
                let d = 0.05 * cloud + 0.022 * fibres + 0.02 * tooth;
                shade(base, |c| c * (1.0 + d))
            }
            Shader::Grain { base, amount, seed } => {
                let (cx, cy) = (lx.floor() as i32, ly.floor() as i32);
                // Triangular noise in -1..1, the same for R, G and B (monochrome).
                let n = unit(hash(cx, cy, seed)) + unit(hash(cx, cy, seed ^ 0xA5A5_A5A5)) - 1.0;
                let d = amount * 0.22 * n * 255.0;
                shade(base, |c| c + d)
            }
        }
    }
}

/// Straight 0..1 RGBA premultiplied, for interpolation without dark fringes.
fn premul(c: Rgba8) -> [f32; 4] {
    let a = c.a as f32 / 255.0;
    [c.r as f32 / 255.0 * a, c.g as f32 / 255.0 * a, c.b as f32 / 255.0 * a, a]
}

/// `a`..`b` at `t` (clamped), dithered by under half a level so 8-bit
/// banding breaks up; a flat colour stays exactly flat.
fn gradient(a: [f32; 4], b: [f32; 4], t: f32, rx: u32, ry: u32) -> [u8; 4] {
    let t = if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.0 };
    let p: [f32; 4] = std::array::from_fn(|i| a[i] + t * (b[i] - a[i]));
    if p[3] <= 0.0 {
        return [0, 0, 0, 0];
    }
    let dither = (unit(hash(rx as i32, ry as i32, 0x5EED)) - 0.5) * 0.99;
    let ch = |v: f32| ((v / p[3]) * 255.0 + dither).round().clamp(0.0, 255.0) as u8;
    [ch(p[0]), ch(p[1]), ch(p[2]), (p[3] * 255.0).round().clamp(0.0, 255.0) as u8]
}

/// `base` with `f` applied to each colour channel (0..255), alpha kept.
fn shade(base: Rgba8, f: impl Fn(f32) -> f32) -> [u8; 4] {
    let ch = |c: u8| f(c as f32).round().clamp(0.0, 255.0) as u8;
    [ch(base.r), ch(base.g), ch(base.b), base.a]
}

/// Smooth value noise in 0..1: hashed lattice values, smoothstep-blended.
fn value_noise(x: f32, y: f32, seed: u32) -> f32 {
    let (x0, y0) = (x.floor(), y.floor());
    let (fx, fy) = (x - x0, y - y0);
    let (sx, sy) = (fx * fx * (3.0 - 2.0 * fx), fy * fy * (3.0 - 2.0 * fy));
    let (ix, iy) = (x0 as i32, y0 as i32);
    let v = |dx: i32, dy: i32| unit(hash(ix.wrapping_add(dx), iy.wrapping_add(dy), seed));
    let top = v(0, 0) + sx * (v(1, 0) - v(0, 0));
    let bottom = v(0, 1) + sx * (v(1, 1) - v(0, 1));
    top + sy * (bottom - top)
}

/// A well-mixed 32-bit hash of a lattice point and a seed (murmur3's finaliser).
fn hash(x: i32, y: i32, seed: u32) -> u32 {
    let mut h = fmix(seed.wrapping_add(0x9E37_79B9));
    h = fmix(h ^ y as u32);
    fmix(h.wrapping_add(0x85EB_CA6B) ^ x as u32)
}

fn fmix(mut h: u32) -> u32 {
    h ^= h >> 16;
    h = h.wrapping_mul(0x85EB_CA6B);
    h ^= h >> 13;
    h = h.wrapping_mul(0xC2B2_AE35);
    h ^ (h >> 16)
}

/// A hash as a float in 0..1 (24 bits, exact in f32).
fn unit(h: u32) -> f32 {
    (h >> 8) as f32 / 16_777_216.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{BlendMode, Transform};

    fn fill_layer(fill: Fill, w: f64, h: f64) -> Layer {
        Layer {
            id: "bg-1".into(),
            kind: LayerKind::Fill { fill },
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

    const RED: Rgba8 = Rgba8 { r: 255, g: 0, b: 0, a: 255 };
    const BLUE: Rgba8 = Rgba8 { r: 0, g: 0, b: 255, a: 255 };

    fn all_fills() -> Vec<Fill> {
        vec![
            Fill::Linear { from: RED, to: BLUE, angle_deg: 30.0 },
            Fill::Radial { inner: Rgba8::WHITE, outer: Rgba8 { r: 20, g: 30, b: 60, a: 200 } },
            Fill::Paper { base: Rgba8 { r: 240, g: 232, b: 215, a: 255 }, seed: 7 },
            Fill::Grain { base: Rgba8 { r: 128, g: 128, b: 128, a: 255 }, amount: 0.6, seed: 3 },
        ]
    }

    fn render(layer: &Layer, scale: f32, win: TextWindow) -> image::RgbaImage {
        let mut out = image::RgbaImage::new(win.w, win.h);
        rasterize_fill(layer, scale, win, |x, y, px| out.put_pixel(x, y, image::Rgba(px))).unwrap();
        out
    }

    #[test]
    fn a_window_equals_the_crop_of_the_full_render() {
        for fill in all_fills() {
            for scale in [1.0, 0.37] {
                let l = fill_layer(fill, 301.5, 200.2);
                let (w, h) = text::text_raster_size(&l, scale);
                let full = render(&l, scale, TextWindow { x: 0, y: 0, w, h });
                let win = TextWindow { x: 17 * w / 100, y: 9 * h / 100, w: w / 2, h: h / 3 };
                let part = render(&l, scale, win);
                let crop = image::imageops::crop_imm(&full, win.x, win.y, win.w, win.h).to_image();
                assert_eq!(part, crop, "{fill:?} at {scale}");
            }
        }
    }

    #[test]
    fn linear_runs_clockwise_from_the_left() {
        let px = |angle_deg: f32, x: u32, y: u32| {
            let l = fill_layer(Fill::Linear { from: RED, to: BLUE, angle_deg }, 200.0, 100.0);
            render(&l, 1.0, TextWindow { x, y, w: 1, h: 1 }).get_pixel(0, 0).0
        };
        // Pixel centres are half a pixel in from the ends: within 2 levels.
        let near = |a: [u8; 4], b: [u8; 4]| a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 2);
        assert!(near(px(0.0, 0, 50), [255, 0, 0, 255]), "0°: left is `from`");
        assert!(near(px(0.0, 199, 50), [0, 0, 255, 255]), "0°: right is `to`");
        assert!(near(px(90.0, 100, 0), [255, 0, 0, 255]), "90°: top is `from`");
        assert!(near(px(90.0, 100, 99), [0, 0, 255, 255]), "90°: bottom is `to`");
        let [r, _, b, _] = px(0.0, 100, 50);
        assert!(r.abs_diff(b) <= 3, "the middle is half way: {r} {b}");
    }

    #[test]
    fn radial_is_inner_at_the_centre_and_outer_at_the_corners() {
        let outer = Rgba8 { r: 0, g: 0, b: 0, a: 255 };
        let l = fill_layer(Fill::Radial { inner: Rgba8::WHITE, outer }, 300.0, 100.0);
        let img = render(&l, 1.0, TextWindow { x: 0, y: 0, w: 300, h: 100 });
        assert!(img.get_pixel(150, 50)[0] >= 253, "{:?}", img.get_pixel(150, 50));
        assert!(img.get_pixel(0, 0)[0] <= 3, "{:?}", img.get_pixel(0, 0));
        assert!(img.get_pixel(299, 99)[0] <= 3);
    }

    #[test]
    fn a_flat_gradient_is_exactly_flat() {
        let c = Rgba8 { r: 37, g: 120, b: 201, a: 255 };
        let l = fill_layer(Fill::Linear { from: c, to: c, angle_deg: 45.0 }, 64.0, 64.0);
        let img = render(&l, 1.0, TextWindow { x: 0, y: 0, w: 64, h: 64 });
        assert!(img.pixels().all(|p| p.0 == [37, 120, 201, 255]));
    }

    #[test]
    fn paper_is_subtle_and_grain_is_monochrome() {
        let base = Rgba8 { r: 240, g: 232, b: 215, a: 255 };
        let l = fill_layer(Fill::Paper { base, seed: 7 }, 200.0, 200.0);
        let img = render(&l, 1.0, TextWindow { x: 0, y: 0, w: 200, h: 200 });
        let spread = img.pixels().map(|p| p[1]).max().unwrap() - img.pixels().map(|p| p[1]).min().unwrap();
        assert!((3..=40).contains(&spread), "paper texture visible but faint: {spread}");
        let other = render(
            &fill_layer(Fill::Paper { base, seed: 8 }, 200.0, 200.0),
            1.0,
            TextWindow { x: 0, y: 0, w: 200, h: 200 },
        );
        assert_ne!(img, other, "the seed changes the texture");

        let grey = Rgba8 { r: 128, g: 128, b: 128, a: 255 };
        let l = fill_layer(Fill::Grain { base: grey, amount: 1.0, seed: 3 }, 100.0, 100.0);
        let img = render(&l, 1.0, TextWindow { x: 0, y: 0, w: 100, h: 100 });
        assert!(img.pixels().all(|p| p[0] == p[1] && p[1] == p[2] && p[3] == 255));
        assert!(img.pixels().any(|p| p[0] < 110) && img.pixels().any(|p| p[0] > 146));
        let none = fill_layer(Fill::Grain { base: grey, amount: 0.0, seed: 3 }, 100.0, 100.0);
        assert!(
            render(&none, 1.0, TextWindow { x: 0, y: 0, w: 100, h: 100 }).pixels().all(|p| p.0 == [128, 128, 128, 255])
        );
    }

    #[test]
    fn errors_for_a_bad_window_scale_or_kind() {
        let l = fill_layer(all_fills()[0], 10.0, 10.0);
        let put = |_: u32, _: u32, _: [u8; 4]| {};
        assert!(rasterize_fill(&l, 1.0, TextWindow { x: 5, y: 0, w: 6, h: 1 }, put).is_err());
        assert!(rasterize_fill(&l, 0.0, TextWindow { x: 0, y: 0, w: 1, h: 1 }, put).is_err());
        let mut text = l.clone();
        text.kind = LayerKind::Shape { shape: crate::model::ShapeKind::Rect, fill: RED };
        assert!(rasterize_fill(&text, 1.0, TextWindow { x: 0, y: 0, w: 1, h: 1 }, put).is_err());
    }
}
