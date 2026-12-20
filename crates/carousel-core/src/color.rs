//! LANE A2. Colour management: embedded ICC → sRGB with qcms. Everything
//! inside the app is 8-bit sRGB; exports embed the sRGB profile.

use std::sync::OnceLock;

use qcms::{DataType, Intent, Profile, Transform};

/// CC0 compact sRGB v2 profile (see `src/icc/README.md`).
static SRGB_ICC: &[u8] = include_bytes!("icc/sRGB-v2-magic.icc");

/// Largest per-channel difference at which a profile still counts as sRGB.
/// Covers the rounding of compact and vendor sRGB curves.
const SRGB_TOLERANCE: u8 = 1;

/// The output side of every transform, built and precached once.
fn srgb_output() -> &'static Profile {
    static OUT: OnceLock<Box<Profile>> = OnceLock::new();
    OUT.get_or_init(|| {
        let mut p = Profile::new_sRGB();
        p.precache_output_transform();
        p
    })
}

/// Convert straight RGBA8 pixels in place from `icc` to sRGB. `None` or an
/// sRGB profile is a no-op. Unparseable profiles are treated as sRGB (logged).
pub fn to_srgb_in_place(rgba: &mut [u8], icc: Option<&[u8]>) -> crate::error::Result<()> {
    let Some(icc) = icc else { return Ok(()) };
    if !rgba.len().is_multiple_of(4) {
        return Err(crate::Error::Color(format!("buffer of {} bytes is not RGBA8", rgba.len())));
    }
    let Some(transform) = transform_to_srgb(icc) else { return Ok(()) };
    if is_identity(&transform) {
        return Ok(());
    }
    transform.apply(rgba);
    Ok(())
}

/// Bytes of an sRGB ICC profile to embed in exports.
pub fn srgb_icc_profile() -> &'static [u8] {
    SRGB_ICC
}

/// `None` when the profile cannot be used for RGBA8 pixels; the caller then
/// keeps the pixels as they are (treated as sRGB).
fn transform_to_srgb(icc: &[u8]) -> Option<Transform> {
    // qcms only reads RGB profiles into an RGBA8 transform correctly: a grey
    // profile would read one byte per pixel and CMYK trips a debug assert. So
    // check the header's colour-space signature (bytes 16..20) first.
    if icc.get(16..20) != Some(b"RGB ".as_slice()) {
        log::warn!(target: "CarouselStudio", "icc: not an RGB profile, treating as sRGB");
        return None;
    }
    let Some(input) = Profile::new_from_slice(icc, false) else {
        log::warn!(target: "CarouselStudio", "icc: unparseable profile ({} bytes), treating as sRGB", icc.len());
        return None;
    };
    let transform = Transform::new(&input, srgb_output(), DataType::RGBA8, Intent::Perceptual);
    if transform.is_none() {
        log::warn!(target: "CarouselStudio", "icc: no transform to sRGB, treating as sRGB");
    }
    transform
}

/// qcms marks only its own built-in profile as sRGB, so recognise embedded sRGB
/// profiles (camera, Photoshop, compact) by what they do: a transform that
/// leaves a probe grid unchanged is skipped instead of run over every pixel.
fn is_identity(transform: &Transform) -> bool {
    const STEPS: [u8; 5] = [0, 64, 128, 192, 255];
    let mut probe = Vec::with_capacity(STEPS.len().pow(3) * 4);
    for r in STEPS {
        for g in STEPS {
            for b in STEPS {
                probe.extend_from_slice(&[r, g, b, 255]);
            }
        }
    }
    let before = probe.clone();
    transform.apply(&mut probe);
    before.iter().zip(&probe).all(|(a, b)| a.abs_diff(*b) <= SRGB_TOLERANCE)
}

#[cfg(test)]
mod tests {
    use super::*;

    static P3_ICC: &[u8] = include_bytes!("../tests/data/DisplayP3-v2-micro.icc");

    fn srgb_decode(v: f64) -> f64 {
        if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    }

    fn srgb_encode(v: f64) -> f64 {
        let v = v.clamp(0.0, 1.0);
        if v <= 0.003_130_8 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 }
    }

    /// Linear RGB → XYZ (D65) for primaries `(xr, yr), (xg, yg), (xb, yb)`.
    fn rgb_to_xyz_matrix(p: [(f64, f64); 3]) -> [[f64; 3]; 3] {
        let (xw, yw) = (0.3127, 0.3290);
        let white = [xw / yw, 1.0, (1.0 - xw - yw) / yw];
        let col = |(x, y): (f64, f64)| [x / y, 1.0, (1.0 - x - y) / y];
        let (r, g, b) = (col(p[0]), col(p[1]), col(p[2]));
        let m = [[r[0], g[0], b[0]], [r[1], g[1], b[1]], [r[2], g[2], b[2]]];
        let s = mul_vec(invert(m), white);
        [
            [m[0][0] * s[0], m[0][1] * s[1], m[0][2] * s[2]],
            [m[1][0] * s[0], m[1][1] * s[1], m[1][2] * s[2]],
            [m[2][0] * s[0], m[2][1] * s[1], m[2][2] * s[2]],
        ]
    }

    fn invert(m: [[f64; 3]; 3]) -> [[f64; 3]; 3] {
        let det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
        let c = |a: usize, b: usize, c: usize, d: usize| m[a][b] * m[c][d];
        [
            [
                (c(1, 1, 2, 2) - c(1, 2, 2, 1)) / det,
                (c(0, 2, 2, 1) - c(0, 1, 2, 2)) / det,
                (c(0, 1, 1, 2) - c(0, 2, 1, 1)) / det,
            ],
            [
                (c(1, 2, 2, 0) - c(1, 0, 2, 2)) / det,
                (c(0, 0, 2, 2) - c(0, 2, 2, 0)) / det,
                (c(0, 2, 1, 0) - c(0, 0, 1, 2)) / det,
            ],
            [
                (c(1, 0, 2, 1) - c(1, 1, 2, 0)) / det,
                (c(0, 1, 2, 0) - c(0, 0, 2, 1)) / det,
                (c(0, 0, 1, 1) - c(0, 1, 1, 0)) / det,
            ],
        ]
    }

    fn mul_vec(m: [[f64; 3]; 3], v: [f64; 3]) -> [f64; 3] {
        [
            m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
            m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
            m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
        ]
    }

    const SRGB_PRIMARIES: [(f64, f64); 3] = [(0.64, 0.33), (0.30, 0.60), (0.15, 0.06)];
    const P3_PRIMARIES: [(f64, f64); 3] = [(0.680, 0.320), (0.265, 0.690), (0.150, 0.060)];

    /// CIELAB (D65 white) of an 8-bit sRGB colour.
    fn lab_of_srgb(rgb: [u8; 3]) -> [f64; 3] {
        let lin = rgb.map(|c| srgb_decode(c as f64 / 255.0));
        let xyz = mul_vec(rgb_to_xyz_matrix(SRGB_PRIMARIES), lin);
        let white = mul_vec(rgb_to_xyz_matrix(SRGB_PRIMARIES), [1.0, 1.0, 1.0]);
        let f = |t: f64| if t > 216.0 / 24389.0 { t.cbrt() } else { (24389.0 / 27.0 * t + 16.0) / 116.0 };
        let (fx, fy, fz) = (f(xyz[0] / white[0]), f(xyz[1] / white[1]), f(xyz[2] / white[2]));
        [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)]
    }

    fn delta_e76(a: [u8; 3], b: [u8; 3]) -> f64 {
        let (la, lb) = (lab_of_srgb(a), lab_of_srgb(b));
        ((la[0] - lb[0]).powi(2) + (la[1] - lb[1]).powi(2) + (la[2] - lb[2]).powi(2)).sqrt()
    }

    /// Display P3 shares sRGB's white point and transfer curve, so the
    /// reference is a pure linear-light matrix: sRGB⁻¹ · P3.
    fn p3_to_srgb_reference(p3: [u8; 3]) -> [u8; 3] {
        let lin = p3.map(|c| srgb_decode(c as f64 / 255.0));
        let xyz = mul_vec(rgb_to_xyz_matrix(P3_PRIMARIES), lin);
        let srgb = mul_vec(invert(rgb_to_xyz_matrix(SRGB_PRIMARIES)), xyz);
        srgb.map(|v| (srgb_encode(v) * 255.0).round() as u8)
    }

    #[test]
    fn p3_mid_tone_lands_on_srgb_reference() {
        for p3 in [[200u8, 100, 50], [60, 160, 90], [128, 128, 128], [230, 40, 180]] {
            let mut px = vec![p3[0], p3[1], p3[2], 77];
            to_srgb_in_place(&mut px, Some(P3_ICC)).unwrap();
            let got = [px[0], px[1], px[2]];
            let want = p3_to_srgb_reference(p3);
            let de = delta_e76(got, want);
            assert!(de <= 2.0, "P3 {p3:?}: got {got:?}, want {want:?}, ΔE76 {de:.2}");
            assert_eq!(px[3], 77, "alpha must be untouched");
        }
        // And the conversion really happened: P3 red is more saturated than sRGB red can show.
        let mut px = vec![200, 100, 50, 255];
        to_srgb_in_place(&mut px, Some(P3_ICC)).unwrap();
        assert!(px[0] > 200 && px[2] < 50, "expected a wider-gamut shift, got {px:?}");
    }

    #[test]
    fn srgb_none_and_garbage_are_no_ops() {
        let orig: Vec<u8> = (0..=255u8).flat_map(|v| [v, 255 - v, v / 2, 255]).collect();
        for icc in [None, Some(srgb_icc_profile()), Some(b"not a profile".as_slice()), Some(&[0u8; 200][..])] {
            let mut px = orig.clone();
            to_srgb_in_place(&mut px, icc).unwrap();
            assert_eq!(px, orig);
        }
    }

    #[test]
    fn embedded_srgb_profile_parses_and_is_rgb() {
        let icc = srgb_icc_profile();
        assert_eq!(&icc[16..20], b"RGB ");
        assert!(Profile::new_from_slice(icc, false).is_some());
        assert!(is_identity(&transform_to_srgb(icc).unwrap()));
    }

    #[test]
    fn rejects_non_rgba_buffers() {
        let mut px = vec![1, 2, 3];
        assert!(to_srgb_in_place(&mut px, Some(P3_ICC)).is_err());
    }
}
