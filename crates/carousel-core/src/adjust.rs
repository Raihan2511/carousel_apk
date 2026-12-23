//! Photo filters and blur (Phase 2, P3/P4), rendered by the core only: the
//! preview shows a core-made derived image (`image_preview`), never a JS
//! filter.
//!
//! Export order for an image layer: decode at `geometry::layer_decode_size`;
//! when blurred, `blur_source` (resample to exactly
//! `geometry::blur_source_size`, then blur); draw into the layer raster; then
//! `apply_lut_in_place` on that raster (demultiply, table, premultiply),
//! before the frame paper. The preview's `image_preview` does the same steps
//! on the proxy.
//!
//! The filter list is not behind `engine`, so `carousel-wasm` can list it.

use serde::Serialize;

use crate::model::FilterId;
#[cfg(feature = "engine")]
use crate::model::ImageAdjust;

/// One preset filter (`list_filters`).
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterInfo {
    pub id: FilterId,
    pub label: &'static str,
}

/// Every preset filter, in the order the Style sheet shows them.
pub static FILTERS: &[FilterInfo] = &[
    FilterInfo { id: FilterId::Warm, label: "Warm" },
    FilterInfo { id: FilterId::Cool, label: "Cool" },
    FilterInfo { id: FilterId::Film, label: "Film" },
    FilterInfo { id: FilterId::Faded, label: "Faded" },
    FilterInfo { id: FilterId::Mono, label: "Mono" },
    FilterInfo { id: FilterId::Noir, label: "Noir" },
    FilterInfo { id: FilterId::Vivid, label: "Vivid" },
    FilterInfo { id: FilterId::Matte, label: "Matte" },
    FilterInfo { id: FilterId::Vintage, label: "Vintage" },
    FilterInfo { id: FilterId::Golden, label: "Golden" },
];

/// A filter at one amount, ready to apply: a 3×3 colour matrix, then one
/// tone curve per channel, on straight (not premultiplied) sRGB values.
/// The fields are lane C2's to shape; callers only pass a `Lut` from
/// `filter_lut` to `apply_lut_in_place`.
#[cfg(feature = "engine")]
#[derive(Clone, Debug, PartialEq)]
pub struct Lut {
    /// Row-major, on RGB in 0..1; applied first.
    pub matrix: [[f32; 3]; 3],
    /// R, G and B curves, applied after the matrix.
    pub curves: [[u8; 256]; 3],
}

#[cfg(feature = "engine")]
impl Lut {
    /// Changes nothing.
    pub fn identity() -> Self {
        let mut curve = [0u8; 256];
        for (i, v) in curve.iter_mut().enumerate() {
            *v = i as u8;
        }
        Self { matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], curves: [curve; 3] }
    }
}

/// The table for `filter` at `amount` (0..=1, clamped; 0 = identity,
/// 1 = the full look): the look's matrix and curves blended with the
/// identity's by `amount`.
#[cfg(feature = "engine")]
pub fn filter_lut(filter: FilterId, amount: f32) -> Lut {
    let k = if amount.is_finite() { amount.clamp(0.0, 1.0) } else { 0.0 };
    let (matrix, curves) = look(filter);
    let mut lut = Lut::identity();
    for (row, look_row) in lut.matrix.iter_mut().zip(matrix) {
        for (m, l) in row.iter_mut().zip(look_row) {
            *m += k * (l - *m);
        }
    }
    for (curve, look_curve) in lut.curves.iter_mut().zip(curves) {
        for (i, v) in curve.iter_mut().enumerate() {
            let x = i as f32 / 255.0;
            let full = look_curve(x).clamp(0.0, 1.0) * 255.0;
            *v = (i as f32 + k * (full - i as f32)).round().clamp(0.0, 255.0) as u8;
        }
    }
    lut
}

/// Applies `lut` to every pixel of a premultiplied pixmap in place:
/// demultiply, matrix, curves, premultiply. Alpha is unchanged. A pure
/// function of each pixel, so a layer raster stays seam-exact. The identity
/// changes no pixel (not even the rounding of a translucent one).
#[cfg(feature = "engine")]
pub fn apply_lut_in_place(pixmap: &mut tiny_skia::Pixmap, lut: &Lut) {
    if *lut == Lut::identity() {
        return;
    }
    let table = Table::new(lut);
    for px in pixmap.pixels_mut() {
        if px.alpha() == 0 {
            continue;
        }
        let c = px.demultiply();
        let [r, g, b] = table.apply([c.red(), c.green(), c.blue()]);
        *px = tiny_skia::ColorU8::from_rgba(r, g, b, c.alpha()).premultiply();
    }
}

/// [`apply_lut_in_place`] on a straight-alpha image (the editor's derived
/// image). For an opaque pixel both give the same result.
#[cfg(feature = "engine")]
fn apply_lut_rgba(img: &mut image::RgbaImage, lut: &Lut) {
    if *lut == Lut::identity() {
        return;
    }
    let table = Table::new(lut);
    for px in img.pixels_mut() {
        let [r, g, b, a] = px.0;
        let [r, g, b] = table.apply([r, g, b]);
        px.0 = [r, g, b, a];
    }
}

/// `img` resampled to exactly `size`, then blurred with a Gaussian of σ =
/// `blur · max(size)` (`blur` 0..=`MAX_BLUR`; 0 = no blur). `size` is
/// `geometry::blur_source_size` of the layer's original; export and
/// preview both call this, so their blurred pixels match.
///
/// The Gaussian is approximated by three box blurs per axis, in integers on
/// premultiplied pixels with the edge pixels repeated: deterministic, and
/// the same cost for any σ.
#[cfg(feature = "engine")]
pub fn blur_source(img: &image::RgbaImage, size: (u32, u32), blur: f32) -> image::RgbaImage {
    let (w, h) = (size.0.max(1), size.1.max(1));
    let mut out = if img.dimensions() == (w, h) {
        img.clone()
    } else {
        image::imageops::resize(img, w, h, image::imageops::FilterType::Triangle)
    };
    // An unreadable (NaN) blur is no blur.
    if blur.is_nan() || blur <= 0.0 {
        return out;
    }
    let sigma = f64::from(blur.min(crate::model::MAX_BLUR)) * f64::from(w.max(h));
    let mut buf: Vec<u8> = out.pixels().flat_map(|p| premultiply(p.0)).collect();
    let mut tmp = vec![0u8; buf.len()];
    let (wu, hu) = (w as usize, h as usize);
    for r in box_radii(sigma) {
        // Rows, then columns: (lines, length, step along a line, step between lines).
        box_pass(&buf, &mut tmp, hu, wu, 4, wu * 4, r);
        box_pass(&tmp, &mut buf, wu, hu, wu * 4, 4, r);
    }
    for (dst, &src) in out.pixels_mut().zip(buf.as_chunks::<4>().0) {
        dst.0 = demultiply(src);
    }
    out
}

/// The editor's derived image of a photo with `adjust` (straight RGBA,
/// opaque for an opaque source): `src` is the proxy of a `src_w × src_h`
/// oriented original. Long edge = `min(long_edge, src's)`, or
/// `geometry::blur_source_size(src_w, src_h, adjust.blur)` when blurred
/// (then `blur_source`); then the filter at `adjust.amount`. The crop and
/// transform play no part: the preview maps it like the proxy.
#[cfg(feature = "engine")]
pub fn image_preview(
    src: &image::RgbaImage,
    adjust: &ImageAdjust,
    long_edge: u32,
    src_w: u32,
    src_h: u32,
) -> image::RgbaImage {
    let mut img = if adjust.blur > 0.0 {
        blur_source(src, crate::geometry::blur_source_size(src_w, src_h, adjust.blur), adjust.blur)
    } else {
        let (w, h) = src.dimensions();
        let long = w.max(h).max(1);
        let edge = long_edge.clamp(1, long);
        if edge == long {
            src.clone()
        } else {
            let s = f64::from(edge) / f64::from(long);
            let size = |v: u32| (f64::from(v) * s).round().max(1.0) as u32;
            image::imageops::resize(src, size(w), size(h), image::imageops::FilterType::Triangle)
        }
    };
    if let Some(filter) = adjust.filter {
        apply_lut_rgba(&mut img, &filter_lut(filter, adjust.amount));
    }
    img
}

// ---- the looks ---------------------------------------------------------------

/// A tone curve on 0..1.
#[cfg(feature = "engine")]
type Curve = fn(f32) -> f32;

/// Rec. 709 luma weights, on sRGB values (a look, not a measurement).
#[cfg(feature = "engine")]
const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];

/// One filter at full strength: a colour matrix, then R, G and B curves.
#[cfg(feature = "engine")]
fn look(filter: FilterId) -> ([[f32; 3]; 3], [Curve; 3]) {
    match filter {
        // Warmer whites and a touch more colour.
        FilterId::Warm => (gains([1.06, 1.01, 0.90], saturation(1.05)), [|x| x.powf(0.95), |x| x, |x| x.powf(1.05)]),
        // Bluer, slightly cleaner.
        FilterId::Cool => {
            (gains([0.92, 1.0, 1.07], saturation(0.97)), [|x| x.powf(1.04), |x| x, |x| 0.02 + 0.98 * x.powf(0.95)])
        }
        // Soft contrast, lifted blacks, teal-green shadows, warm highlights.
        FilterId::Film => (
            saturation(0.88),
            [
                |x| film_base(x) + 0.035 * x * x - 0.02 * (1.0 - x) * (1.0 - x),
                |x| film_base(x) + 0.025 * (1.0 - x) * (1.0 - x),
                |x| film_base(x) + 0.045 * (1.0 - x) * (1.0 - x) - 0.05 * x * x,
            ],
        ),
        // Washed out: muted colour, milky blacks, dimmer whites.
        FilterId::Faded => {
            (saturation(0.75), [|x| lift(x, 0.15, 0.94), |x| lift(x, 0.14, 0.93), |x| lift(x, 0.14, 0.91)])
        }
        // Neutral black and white: every row and curve the same, so R = G = B.
        FilterId::Mono => (saturation(0.0), [|x| s_curve(x, 0.1); 3]),
        // High-contrast black and white, red-filter weighting, deep blacks.
        FilterId::Noir => {
            let row = [0.35, 0.55, 0.10];
            ([row; 3], [|x| s_curve(((x - 0.06) / 0.86).clamp(0.0, 1.0), 1.0); 3])
        }
        // Rich colour and a little punch.
        FilterId::Vivid => (saturation(1.35), [|x| s_curve(x, 0.25); 3]),
        // Mid contrast with flat, lifted blacks and soft whites.
        FilterId::Matte => (saturation(0.92), [|x| lift(s_curve(x, 0.3), 0.08, 0.95); 3]),
        // Part sepia, lifted warm shadows, yellowed highlights.
        FilterId::Vintage => {
            const SEPIA: [[f32; 3]; 3] = [[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]];
            // Scaled so the red row sums to 1: a brown tint, no overall brightening.
            let sepia = SEPIA.map(|row| row.map(|v| v / 1.351));
            (
                mix(IDENTITY, sepia, 0.4),
                [
                    |x| lift(s_curve(x, 0.15), 0.07, 0.98),
                    |x| lift(s_curve(x, 0.15), 0.05, 0.95),
                    |x| lift(s_curve(x, 0.15), 0.10, 0.82),
                ],
            )
        }
        // Late-afternoon sun: golden mids, warm whites.
        FilterId::Golden => {
            (gains([1.08, 1.02, 0.84], saturation(1.08)), [|x| x.powf(0.92), |x| x.powf(0.96), |x| s_curve(x, 0.1)])
        }
    }
}

#[cfg(feature = "engine")]
const IDENTITY: [[f32; 3]; 3] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

/// Saturation `s` about luma: 0 = grey, 1 = unchanged, > 1 = more colour.
#[cfg(feature = "engine")]
fn saturation(s: f32) -> [[f32; 3]; 3] {
    let grey = [LUMA; 3];
    mix(grey, IDENTITY, s)
}

/// `m` followed by a per-channel gain.
#[cfg(feature = "engine")]
fn gains(g: [f32; 3], m: [[f32; 3]; 3]) -> [[f32; 3]; 3] {
    [m[0].map(|v| v * g[0]), m[1].map(|v| v * g[1]), m[2].map(|v| v * g[2])]
}

/// `a + t·(b − a)`, element by element.
#[cfg(feature = "engine")]
fn mix(a: [[f32; 3]; 3], b: [[f32; 3]; 3], t: f32) -> [[f32; 3]; 3] {
    let mut out = a;
    for (row, b_row) in out.iter_mut().zip(b) {
        for (v, bv) in row.iter_mut().zip(b_row) {
            *v += t * (bv - *v);
        }
    }
    out
}

/// 0..1 mapped onto `black..white`.
#[cfg(feature = "engine")]
fn lift(x: f32, black: f32, white: f32) -> f32 {
    black + x * (white - black)
}

/// Contrast: `k` = 0 is the identity, 1 is a full smoothstep S.
#[cfg(feature = "engine")]
fn s_curve(x: f32, k: f32) -> f32 {
    x + k * (x * x * (3.0 - 2.0 * x) - x)
}

#[cfg(feature = "engine")]
fn film_base(x: f32) -> f32 {
    lift(s_curve(x, 0.35), 0.04, 0.97)
}

/// A `Lut` unrolled for speed: per output channel, each input channel's
/// matrix contribution for all 256 values.
#[cfg(feature = "engine")]
struct Table<'a> {
    terms: [[[f32; 256]; 3]; 3],
    curves: &'a [[u8; 256]; 3],
}

#[cfg(feature = "engine")]
impl<'a> Table<'a> {
    fn new(lut: &'a Lut) -> Self {
        let mut terms = [[[0f32; 256]; 3]; 3];
        for (out, row) in terms.iter_mut().zip(&lut.matrix) {
            for (term, m) in out.iter_mut().zip(row) {
                for (i, v) in term.iter_mut().enumerate() {
                    *v = m * (i as f32 / 255.0);
                }
            }
        }
        Self { terms, curves: &lut.curves }
    }

    fn apply(&self, [r, g, b]: [u8; 3]) -> [u8; 3] {
        let mut out = [0u8; 3];
        for (ch, o) in out.iter_mut().enumerate() {
            let t = &self.terms[ch];
            let v = t[0][r as usize] + t[1][g as usize] + t[2][b as usize];
            *o = self.curves[ch][(v * 255.0).round().clamp(0.0, 255.0) as usize];
        }
        out
    }
}

// ---- blur --------------------------------------------------------------------

/// Radii of three box blurs whose sum approximates a Gaussian of `sigma`
/// (Kovesi, "Fast almost-Gaussian filtering", 2010).
#[cfg(feature = "engine")]
fn box_radii(sigma: f64) -> [usize; 3] {
    let n = 3.0;
    let ideal = (12.0 * sigma * sigma / n + 1.0).sqrt();
    let mut lo = ideal.floor() as i64;
    if lo % 2 == 0 {
        lo -= 1;
    }
    let lo = lo.max(1);
    let hi = lo + 2;
    let lo_f = lo as f64;
    let m = ((12.0 * sigma * sigma - n * lo_f * lo_f - 4.0 * n * lo_f - 3.0 * n) / (-4.0 * lo_f - 4.0)).round() as i64;
    [0, 1, 2].map(|i| (((if i < m { lo } else { hi }) - 1) / 2) as usize)
}

/// One box blur of radius `r` along `lines` lines of `len` pixels, every
/// channel, with the edge pixel repeated past each end. Rounds to nearest.
#[cfg(feature = "engine")]
fn box_pass(src: &[u8], dst: &mut [u8], lines: usize, len: usize, step: usize, line_step: usize, r: usize) {
    if r == 0 {
        dst.copy_from_slice(src);
        return;
    }
    let width = 2 * r as u32 + 1;
    let last = len as isize - 1;
    for line in 0..lines {
        for ch in 0..4 {
            let base = line * line_step + ch;
            let at = |i: isize| u32::from(src[base + i.clamp(0, last) as usize * step]);
            let r = r as isize;
            let mut sum: u32 = (-r..=r).map(at).sum();
            for i in 0..len as isize {
                dst[base + i as usize * step] = ((sum + width / 2) / width) as u8;
                sum = sum + at(i + r + 1) - at(i - r);
            }
        }
    }
}

#[cfg(feature = "engine")]
fn premultiply([r, g, b, a]: [u8; 4]) -> [u8; 4] {
    let c = tiny_skia::ColorU8::from_rgba(r, g, b, a).premultiply();
    [c.red(), c.green(), c.blue(), c.alpha()]
}

#[cfg(feature = "engine")]
fn demultiply([r, g, b, a]: [u8; 4]) -> [u8; 4] {
    // Blurring can leave a channel above alpha by rounding; clamp first.
    tiny_skia::PremultipliedColorU8::from_rgba(r.min(a), g.min(a), b.min(a), a).map_or([0, 0, 0, 0], |c| {
        let s = c.demultiply();
        [s.red(), s.green(), s.blue(), s.alpha()]
    })
}

#[cfg(all(test, feature = "engine"))]
mod tests {
    use super::*;

    /// Every colour on a coarse grid, as straight RGB.
    fn swatches() -> Vec<[u8; 3]> {
        const STEPS: [u8; 7] = [0, 37, 90, 128, 170, 222, 255];
        let mut out = Vec::new();
        for r in STEPS {
            for g in STEPS {
                for b in STEPS {
                    out.push([r, g, b]);
                }
            }
        }
        out
    }

    fn run(lut: &Lut, c: [u8; 3]) -> [u8; 3] {
        Table::new(lut).apply(c)
    }

    fn photo(w: u32, h: u32) -> image::RgbaImage {
        image::RgbaImage::from_fn(w, h, |x, y| {
            image::Rgba([(x * 255 / w.max(1)) as u8, (y * 255 / h.max(1)) as u8, ((x + y) % 256) as u8, 255])
        })
    }

    #[test]
    fn amount_zero_is_the_identity_and_changes_no_pixel() {
        let mut pixmap = tiny_skia::Pixmap::new(16, 16).unwrap();
        for (i, px) in pixmap.pixels_mut().iter_mut().enumerate() {
            let a = (i * 17 % 256) as u8;
            *px = tiny_skia::ColorU8::from_rgba((i * 7) as u8, (i * 13) as u8, (i * 29) as u8, a).premultiply();
        }
        let before = pixmap.clone();
        for f in FILTERS {
            let lut = filter_lut(f.id, 0.0);
            assert_eq!(lut, Lut::identity(), "{:?}", f.id);
            apply_lut_in_place(&mut pixmap, &lut);
            assert_eq!(pixmap, before);
            for c in swatches() {
                assert_eq!(run(&lut, c), c);
            }
        }
        assert_eq!(filter_lut(FilterId::Warm, f32::NAN), Lut::identity(), "an unreadable amount is none");
        assert_eq!(filter_lut(FilterId::Warm, -1.0), Lut::identity());
        assert_eq!(filter_lut(FilterId::Warm, 7.0), filter_lut(FilterId::Warm, 1.0), "clamped to 1");
    }

    #[test]
    fn every_look_changes_a_photo_and_half_is_in_between() {
        let mid = [180, 120, 90];
        for f in FILTERS {
            let full = run(&filter_lut(f.id, 1.0), mid);
            assert_ne!(full, mid, "{:?} does something", f.id);
            let half = run(&filter_lut(f.id, 0.5), mid);
            for ch in 0..3 {
                let (lo, hi) = (mid[ch].min(full[ch]), mid[ch].max(full[ch]));
                assert!((lo.saturating_sub(2)..=hi.saturating_add(2)).contains(&half[ch]), "{:?} ch {ch}", f.id);
            }
        }
    }

    #[test]
    fn mono_and_noir_are_grey_and_noir_has_more_contrast() {
        let mono = filter_lut(FilterId::Mono, 1.0);
        let noir = filter_lut(FilterId::Noir, 1.0);
        for c in swatches() {
            for lut in [&mono, &noir] {
                let [r, g, b] = run(lut, c);
                assert!(r == g && g == b, "{c:?} -> {:?}", [r, g, b]);
            }
        }
        let (dark, light) = ([50, 50, 50], [205, 205, 205]);
        assert!(run(&noir, dark)[0] < run(&mono, dark)[0]);
        assert!(run(&noir, light)[0] > run(&mono, light)[0]);
        assert_eq!(run(&noir, [0, 0, 0]), [0, 0, 0], "noir keeps true black");
    }

    #[test]
    fn the_looks_have_their_character() {
        let at = |f, c| run(&filter_lut(f, 1.0), c);
        let grey = [128, 128, 128];
        let [r, _, b] = at(FilterId::Warm, grey);
        assert!(r > b, "warm: {r} > {b}");
        let [r, _, b] = at(FilterId::Cool, grey);
        assert!(b > r, "cool: {b} > {r}");
        let [r, _, b] = at(FilterId::Golden, grey);
        assert!(r > b + 20, "golden");
        for f in [FilterId::Faded, FilterId::Matte, FilterId::Vintage] {
            assert!(at(f, [0, 0, 0]).iter().all(|&v| v >= 8), "{f:?} lifts the blacks");
        }
        assert!(at(FilterId::Faded, [0, 0, 0]).iter().all(|&v| v >= 30), "faded lifts them a lot");
        let [r, g, b] = at(FilterId::Film, [0, 0, 0]);
        assert!(g >= 12 && b >= 12, "film: lifted blacks {:?}", [r, g, b]);
        let [r, g, b] = at(FilterId::Film, [20, 20, 20]);
        assert!(g > r && b > r, "film: teal-green shadows {:?}", [r, g, b]);
        let [r, _, b] = at(FilterId::Film, [230, 230, 230]);
        assert!(r > b, "film: warm highlights");
        let [r, g, b] = at(FilterId::Vintage, [240, 240, 240]);
        assert!(r > g && g > b, "vintage: yellowed highlights");
        let sat = |[r, g, b]: [u8; 3]| r.max(g).max(b) - r.min(g).min(b);
        assert!(sat(at(FilterId::Vivid, [180, 120, 90])) > sat([180, 120, 90]), "vivid: more colour");
    }

    #[test]
    fn premultiplied_and_straight_agree_on_opaque_pixels() {
        let lut = filter_lut(FilterId::Vintage, 0.7);
        let mut img = photo(32, 32);
        let mut pixmap = crate::render::rgba_to_pixmap(&img).unwrap();
        apply_lut_rgba(&mut img, &lut);
        apply_lut_in_place(&mut pixmap, &lut);
        assert_eq!(crate::render::pixmap_to_rgba(&pixmap), img);
    }

    #[test]
    fn blur_is_deterministic_exact_in_size_and_flat_stays_flat() {
        let src = photo(300, 200);
        let a = blur_source(&src, (120, 80), 0.05);
        assert_eq!(a.dimensions(), (120, 80), "a larger decode is resampled to exactly the size");
        assert_eq!(a, blur_source(&src, (120, 80), 0.05), "same input, same pixels");
        assert_ne!(a, blur_source(&src, (120, 80), 0.0), "it blurs");
        assert_eq!(
            blur_source(&src, (120, 80), 0.0),
            image::imageops::resize(&src, 120, 80, image::imageops::FilterType::Triangle)
        );
        assert_eq!(blur_source(&src, (300, 200), 0.0), src, "no blur at the same size is a copy");

        let flat = image::RgbaImage::from_pixel(50, 40, image::Rgba([12, 200, 99, 255]));
        assert_eq!(blur_source(&flat, (50, 40), 0.1), flat, "edges repeat, so nothing darkens");
        let clear = image::RgbaImage::from_pixel(50, 40, image::Rgba([0, 0, 0, 0]));
        assert_eq!(blur_source(&clear, (50, 40), 0.1), clear);
    }

    #[test]
    fn blur_spreads_an_edge_by_about_sigma() {
        // A hard black/white edge down the middle of a 200-wide image.
        let edge =
            image::RgbaImage::from_fn(200, 10, |x, _| image::Rgba(if x < 100 { [0, 0, 0, 255] } else { [255; 4] }));
        let out = blur_source(&edge, (200, 10), 0.05); // σ = 10 px
        let v = |x: u32| out.get_pixel(x, 5)[0];
        assert!(v(99) > 90 && v(100) < 165, "the middle is mid grey: {} {}", v(99), v(100));
        // One σ out a Gaussian edge is at about 16% / 84%.
        assert!((25..=60).contains(&v(90)), "{}", v(90));
        assert!((195..=230).contains(&v(110)), "{}", v(110));
        assert!(v(60) <= 2 && v(140) >= 253, "four σ out is untouched");
        // Monotone across the edge.
        assert!((1..200).all(|x| v(x) >= v(x - 1)));
    }

    #[test]
    fn box_radii_add_up_to_the_gaussian() {
        for sigma in [0.6, 1.0, 3.3, 10.0, 51.2, 102.4] {
            // Variance of a box of radius r is ((2r+1)² − 1) / 12.
            let var: f64 = box_radii(sigma).iter().map(|&r| (((2 * r + 1) * (2 * r + 1) - 1) as f64) / 12.0).sum();
            assert!((var.sqrt() - sigma).abs() < 0.6, "σ {sigma}: got {}", var.sqrt());
        }
        assert_eq!(box_radii(0.1), [0, 0, 0]);
    }

    #[test]
    fn image_preview_sizes_and_matches_the_export_steps() {
        let src = photo(400, 300);
        let none = ImageAdjust { filter: None, amount: 0.0, blur: 0.0 };
        assert_eq!(image_preview(&src, &none, 1000, 4000, 3000), src, "never upscaled");
        assert_eq!(image_preview(&src, &none, 200, 4000, 3000).dimensions(), (200, 150));
        assert_eq!(image_preview(&src, &none, 0, 4000, 3000).dimensions(), (1, 1));

        let film = ImageAdjust { filter: Some(FilterId::Film), amount: 0.6, blur: 0.0 };
        let mut want = image::imageops::resize(&src, 200, 150, image::imageops::FilterType::Triangle);
        apply_lut_rgba(&mut want, &filter_lut(FilterId::Film, 0.6));
        assert_eq!(image_preview(&src, &film, 200, 4000, 3000), want);

        // Blurred: the blur size of the original, whatever the long edge asked.
        let blurred = ImageAdjust { filter: Some(FilterId::Mono), amount: 1.0, blur: 0.05 };
        let size = crate::geometry::blur_source_size(4000, 3000, 0.05);
        let mut want = blur_source(&src, size, 0.05);
        apply_lut_rgba(&mut want, &filter_lut(FilterId::Mono, 1.0));
        let got = image_preview(&src, &blurred, 128, 4000, 3000);
        assert_eq!(got.dimensions(), size);
        assert_eq!(got, want);
    }
}
