//! Finds faces in a photo (Phase 3, Slice F), on the device and in plain Rust.
//!
//! YuNet (assets/faces/README.md), a small fully convolutional network: this
//! file runs exactly its layers, so there is no inference library. Checked
//! against `tract` on a real photo: every output within 3e-6. It says where
//! faces are, never whose.

use std::path::Path;

use image::RgbImage;
use image::imageops::{self, FilterType};

use crate::error::{Error, Result};
use crate::faces::FaceBox;
use crate::model::AssetId;
use crate::platform::{AppDirs, ImageProvider};

static WEIGHTS: &[u8] = include_bytes!("../../../assets/faces/yunet.f32");

/// Long edges the photo is looked at in: the small one finds faces that fill
/// the picture, the large one the rest (down to about 1/60 of the long edge).
const EDGES: [u32; 2] = [320, 640];
/// Lowest score that counts. On test photos clear faces score 0.81 and up,
/// and a hand holding a phone 0.62.
const MIN_SCORE: f32 = 0.7;
/// Two boxes overlapping more than this (intersection over union) are one face.
const SAME_FACE: f32 = 0.3;
/// Sizes must divide by the network's coarsest stride.
const STRIDE: u32 = 32;

#[derive(Clone, Copy, Debug)]
struct Found {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    score: f32,
}

/// The faces in an upright photo, best first, as fractions of its size.
pub fn find_faces(photo: &RgbImage) -> Vec<FaceBox> {
    let (w, h) = (photo.width() as f32, photo.height() as f32);
    let mut found: Vec<Found> = EDGES.iter().flat_map(|&edge| find_at(photo, edge)).collect();
    found.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept: Vec<Found> = Vec::new();
    for f in found {
        if kept.iter().all(|k| overlap(k, &f) < SAME_FACE) {
            kept.push(f);
        }
    }
    kept.iter()
        .map(|f| FaceBox {
            x: f64::from(f.x / w),
            y: f64::from(f.y / h),
            w: f64::from(f.w / w),
            h: f64::from(f.h / h),
        })
        .collect()
}

/// `find_faces` of a stored asset, remembered next to its proxy.
pub fn faces_of_asset(dirs: &AppDirs, images: &dyn ImageProvider, asset: &AssetId) -> Result<Vec<FaceBox>> {
    let path = dirs.asset_faces(asset);
    if let Some(known) = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
        return Ok(known);
    }
    let photo = match image::open(dirs.asset_proxy(asset)) {
        Ok(proxy) => proxy.to_rgb8(),
        // The OS cleared the cache: decode the original instead.
        Err(_) => image::DynamicImage::ImageRgba8((*images.image_for(asset, EDGES[1], EDGES[1])?).clone()).to_rgb8(),
    };
    let faces = find_faces(&photo);
    if let Err(e) = remember(&path, &faces) {
        log::warn!(target: "CarouselStudio", "faces {}: not cached: {e}", asset.0);
    }
    Ok(faces)
}

fn remember(path: &Path, faces: &[FaceBox]) -> Result<()> {
    let json = serde_json::to_vec(faces).map_err(|e| Error::Decode(e.to_string()))?;
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, json)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// Faces in `photo` shrunk to `edge`, in `photo` pixels; the same face may repeat.
fn find_at(photo: &RgbImage, edge: u32) -> Vec<Found> {
    let (pw, ph) = photo.dimensions();
    if pw == 0 || ph == 0 {
        return Vec::new();
    }
    let s = edge as f32 / pw.max(ph) as f32;
    let side = |v: u32| ((v as f32 * s).round() as u32).max(1);
    let small = imageops::resize(photo, side(pw), side(ph), FilterType::Triangle);
    let padded = |v: u32| (v.div_ceil(STRIDE) * STRIDE) as usize;
    let mut input = Map::new(3, padded(small.width()), padded(small.height()));
    let area = input.w * input.h;
    for (x, y, p) in small.enumerate_pixels() {
        let at = y as usize * input.w + x as usize;
        // The network was trained on 0..=255 BGR.
        for c in 0..3 {
            input.d[c * area + at] = f32::from(p.0[2 - c]);
        }
    }
    let mut out = Vec::new();
    for (i, (class, boxes, object)) in run(&input).iter().enumerate() {
        let stride = (8 << i) as f32;
        let n = class.w * class.h;
        for a in 0..n {
            let score = (sigmoid(class.d[a]) * sigmoid(object.d[a])).sqrt();
            if score < MIN_SCORE {
                continue;
            }
            let cx = ((a % class.w) as f32 + boxes.d[a]) * stride;
            let cy = ((a / class.w) as f32 + boxes.d[n + a]) * stride;
            let (w, h) = (boxes.d[2 * n + a].exp() * stride, boxes.d[3 * n + a].exp() * stride);
            out.push(Found { x: (cx - w / 2.0) / s, y: (cy - h / 2.0) / s, w: w / s, h: h / s, score });
        }
    }
    out
}

fn sigmoid(v: f32) -> f32 {
    1.0 / (1.0 + (-v).exp())
}

/// Intersection over union.
fn overlap(a: &Found, b: &Found) -> f32 {
    let w = (a.x + a.w).min(b.x + b.w) - a.x.max(b.x);
    let h = (a.y + a.h).min(b.y + b.h) - a.y.max(b.y);
    if w <= 0.0 || h <= 0.0 {
        return 0.0;
    }
    w * h / (a.w * a.h + b.w * b.h - w * h)
}

// ---- the network ------------------------------------------------------------------

/// `c` planes of `w × h`.
struct Map {
    c: usize,
    w: usize,
    h: usize,
    d: Vec<f32>,
}

impl Map {
    fn new(c: usize, w: usize, h: usize) -> Self { Map { c, w, h, d: vec![0.0; c * w * h] } }
    fn plane(&self, c: usize) -> &[f32] { &self.d[c * self.w * self.h..][..self.w * self.h] }
}
struct Reader(usize);
impl Reader {
    fn take(&mut self, n: usize) -> Vec<f32> {
        let v = WEIGHTS[self.0..self.0 + 4 * n].as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
        self.0 += 4 * n;
        v
    }
}
fn axpy(out: &mut [f32], x: &[f32], k: f32) { for (o, x) in out.iter_mut().zip(x) { *o += k * x; } }
/// 3×3, padding 1, row `y` of `src` (stride 1 or 2) added to `out`.
fn conv3_row(out: &mut [f32], src: &[f32], w: usize, h: usize, y: usize, stride: usize, k: &[f32]) {
    for ky in 0..3 {
        let sy = (y * stride + ky).wrapping_sub(1);
        if sy >= h { continue; }
        let row = &src[sy * w..][..w];
        let (a, b, c) = (k[ky * 3], k[ky * 3 + 1], k[ky * 3 + 2]);
        if stride == 1 {
            axpy(&mut out[1..], &row[..w - 1], a);
            axpy(out, row, b);
            axpy(&mut out[..w - 1], &row[1..], c);
        } else {
            for (x, o) in out.iter_mut().enumerate() {
                let sx = x * 2;
                if sx > 0 { *o += a * row[sx - 1]; }
                *o += b * row[sx];
                if sx + 1 < w { *o += c * row[sx + 1]; }
            }
        }
    }
}
fn relu(d: &mut [f32]) { for v in d { *v = v.max(0.0); } }
fn first(r: &mut Reader, i: &Map) -> Map {
    let (k, b) = (r.take(16 * 3 * 9), r.take(16));
    let mut o = Map::new(16, i.w / 2, i.h / 2);
    let w = o.w;
    for (n, row) in o.d.chunks_exact_mut(w).enumerate() {
        let (c, y) = (n / (i.h / 2), n % (i.h / 2));
        row.fill(b[c]);
        for ci in 0..3 { conv3_row(row, i.plane(ci), i.w, i.h, y, 2, &k[(c * 3 + ci) * 9..]); }
    }
    relu(&mut o.d);
    o
}
/// 1×1 then depthwise 3×3.
fn block(r: &mut Reader, i: &Map, c: usize, act: bool) -> Map {
    let (pk, pb, dk, db) = (r.take(c * i.c), r.take(c), r.take(c * 9), r.take(c));
    let (w, h) = (i.w, i.h);
    let mut o = Map::new(c, w, h);
    let mut p = vec![0.0f32; w * h];
    for co in 0..c {
        for (y, row) in p.chunks_exact_mut(w).enumerate() {
            row.fill(pb[co]);
            let ks = &pk[co * i.c..][..i.c];
            let mut ci = 0;
            while ci + 4 <= i.c {
                let s = |n: usize| &i.d[((ci + n) * h + y) * w..][..w];
                let (a, b, c, d) = (s(0), s(1), s(2), s(3));
                let (ka, kb, kc, kd) = (ks[ci], ks[ci + 1], ks[ci + 2], ks[ci + 3]);
                for x in 0..w { row[x] += ka * a[x] + kb * b[x] + kc * c[x] + kd * d[x]; }
                ci += 4;
            }
            for ci in ci..i.c { axpy(row, &i.d[(ci * h + y) * w..][..w], ks[ci]); }
        }
        for (y, row) in o.d[co * w * h..][..w * h].chunks_exact_mut(w).enumerate() {
            row.fill(db[co]);
            conv3_row(row, &p, w, h, y, 1, &dk[co * 9..]);
        }
    }
    if act { relu(&mut o.d); }
    o
}
fn pool(i: &Map) -> Map {
    let mut o = Map::new(i.c, i.w / 2, i.h / 2);
    for c in 0..i.c { let p = i.plane(c); for y in 0..o.h { for x in 0..o.w {
        let a = (y * 2) * i.w + x * 2;
        o.d[(c * o.h + y) * o.w + x] = p[a].max(p[a + 1]).max(p[a + i.w]).max(p[a + i.w + 1]);
    }}}
    o
}
fn up_add(small: &Map, big: &Map) -> Map {
    let mut o = Map { c: big.c, w: big.w, h: big.h, d: big.d.clone() };
    for c in 0..o.c { let p = small.plane(c); for y in 0..o.h { for x in 0..o.w {
        o.d[(c * o.h + y) * o.w + x] += p[(y / 2) * small.w + x / 2];
    }}}
    o
}
/// Per stride 8, 16, 32: (class, box, object) maps before the sigmoid.
fn run(input: &Map) -> [(Map, Map, Map); 3] {
    let r = &mut Reader(0);
    let mut x = first(r, input);
    x = block(r, &x, 16, true); x = pool(&x);
    for c in [16, 32, 32, 64] { x = block(r, &x, c, true); }
    x = pool(&x);
    x = block(r, &x, 64, true); let f8 = block(r, &x, 64, true);
    x = pool(&f8);
    x = block(r, &x, 64, true); let f16 = block(r, &x, 64, true);
    x = pool(&f16);
    x = block(r, &x, 64, true); x = block(r, &x, 64, true);
    let f32_ = block(r, &x, 64, true);
    let f16 = block(r, &up_add(&f32_, &f16), 64, true);
    let f8 = block(r, &up_add(&f16, &f8), 64, true);
    let fs = [f8, f16, f32_];
    let cls = fs.each_ref().map(|f| block(r, f, 1, false));
    let bb = fs.each_ref().map(|f| block(r, f, 4, false));
    let obj = fs.each_ref().map(|f| block(r, f, 1, false));
    assert_eq!(r.0, WEIGHTS.len());
    let mut it = cls.into_iter().zip(bb).zip(obj).map(|((a, b), c)| (a, b, c));
    [it.next().unwrap(), it.next().unwrap(), it.next().unwrap()]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A plain drawn face: enough for the detector, and nobody's photo.
    fn drawn_face(w: u32, h: u32, cx: f32, cy: f32, r: f32) -> RgbImage {
        RgbImage::from_fn(w, h, |x, y| {
            let (u, v) = ((x as f32 - cx) / r, (y as f32 - cy) / r);
            let in_oval = |ox: f32, oy: f32, rx: f32, ry: f32| ((u - ox) / rx).powi(2) + ((v - oy) / ry).powi(2) <= 1.0;
            image::Rgb(if in_oval(-0.33, -0.18, 0.07, 0.07) || in_oval(0.33, -0.18, 0.07, 0.07) {
                [40, 25, 20]
            } else if in_oval(-0.33, -0.18, 0.17, 0.09) || in_oval(0.33, -0.18, 0.17, 0.09) {
                [240, 235, 230]
            } else if in_oval(-0.33, -0.42, 0.22, 0.05) || in_oval(0.33, -0.42, 0.22, 0.05) {
                [70, 45, 35]
            } else if in_oval(0.0, 0.52, 0.3, 0.08) {
                [170, 70, 70]
            } else if in_oval(0.0, 0.2, 0.13, 0.07) {
                [175, 120, 95]
            } else if in_oval(0.0, 0.0, 0.8, 1.0) {
                [225, 175, 145]
            } else if in_oval(0.0, -0.2, 0.98, 1.1) {
                [60, 40, 30]
            } else {
                [120, 150, 170]
            })
        })
    }

    #[test]
    fn finds_a_face_where_it_is() {
        for (cx, cy, r) in [(300.0, 300.0, 120.0), (900.0, 400.0, 90.0), (640.0, 420.0, 330.0)] {
            let faces = find_faces(&drawn_face(1200, 800, cx, cy, r));
            assert_eq!(faces.len(), 1, "face at {cx},{cy} r {r}: {faces:?}");
            let f = faces[0];
            let (fx, fy) = ((f.x + f.w / 2.0) * 1200.0, (f.y + f.h / 2.0) * 800.0);
            assert!((fx - f64::from(cx)).abs() < f64::from(r) * 0.25, "{fx} for {cx}");
            assert!((fy - f64::from(cy)).abs() < f64::from(r) * 0.4, "{fy} for {cy}");
        }
    }

    #[test]
    fn finds_nothing_in_a_landscape_or_a_tiny_picture() {
        let hills = RgbImage::from_fn(900, 600, |x, y| {
            let ridge = 380.0 + 60.0 * (x as f32 / 90.0).sin();
            image::Rgb(if y as f32 > ridge { [70, 110, 60] } else { [130, 180, 230] })
        });
        assert!(find_faces(&hills).is_empty());
        assert!(find_faces(&RgbImage::new(1, 1)).is_empty());
        assert!(find_faces(&RgbImage::new(3000, 2)).is_empty());
    }
}
