//! Slice B text engine (lane L1): bundled families and weights, outline and
//! shadow stamping, and `fit_text_box`. Slice C (lane C5): `measure_text`,
//! the ink Seam Safe checks.
#![cfg(feature = "engine")]

use std::time::Instant;

use carousel_core::geometry::Rect;
use carousel_core::model::{BlendMode, Layer, LayerKind, Rgba8, TextAlign, TextOutline, TextShadow, Transform};
use carousel_core::text::{
    FontFamily, FontSet, MAX_OUTLINE_FRACTION, OVERHANG_PAD, TextWindow, fit_text_box, measure_text, rasterize_text,
    render_text_layer,
};

const INK: Rgba8 = Rgba8 { r: 250, g: 250, b: 250, a: 255 };
const NAVY: Rgba8 = Rgba8 { r: 20, g: 30, b: 90, a: 255 };
const RED: Rgba8 = Rgba8 { r: 220, g: 40, b: 40, a: 200 };

fn text(s: &str, font: &str, weight: u16, w: f64, h: f64) -> Layer {
    Layer {
        id: "t".into(),
        kind: LayerKind::Text {
            text: s.into(),
            font: font.into(),
            font_size: 64.0,
            line_height: 1.2,
            color: INK,
            align: TextAlign::Center,
            weight,
            outline: None,
            shadow: None,
        },
        transform: Transform { cx: 0.0, cy: 0.0, width: w, height: h, rotation_deg: 0.0, flip_x: false, flip_y: false },
        opacity: 1.0,
        blend: BlendMode::Normal,
        mask: None,
        locked: false,
        hidden: false,
        frame: None,
    }
}

fn styled(mut layer: Layer, outline: Option<TextOutline>, shadow: Option<TextShadow>) -> Layer {
    if let LayerKind::Text { outline: o, shadow: s, .. } = &mut layer.kind {
        *o = outline;
        *s = shadow;
    }
    layer
}

fn ink(img: &image::RgbaImage) -> u64 {
    img.pixels().map(|p| p[3] as u64).sum()
}

#[test]
fn faces_lists_every_bundled_family_and_weight() {
    let faces = FontSet::bundled().faces();
    let want = [
        ("Bebas Neue", vec![400]),
        ("Inter", vec![400, 700]),
        ("Pacifico", vec![400]),
        ("Playfair Display", vec![400, 700]),
        ("Space Mono", vec![400, 700]),
    ]
    .map(|(family, weights)| FontFamily { family: family.into(), weights });
    assert_eq!(faces, want);
    let json = serde_json::to_value(&faces[1]).unwrap();
    assert_eq!(json, serde_json::json!({ "family": "Inter", "weights": [400, 700] }));
}

/// Inter-Bold is a different face, not Inter-Regular smeared: more ink, and
/// in-between weights snap like CSS (600 → 700, 500 → 400).
#[test]
fn bold_has_more_ink_and_weights_snap_to_the_shipped_faces() {
    let fonts = FontSet::bundled();
    let at = |weight| render_text_layer(&text("Heavy weight", "Inter", weight, 520.0, 90.0), 1.0, &fonts).unwrap();
    let (regular, bold) = (at(400), at(700));
    assert!(ink(&bold) as f64 > ink(&regular) as f64 * 1.2, "bold {} vs regular {}", ink(&bold), ink(&regular));
    assert_eq!(at(600).as_raw(), bold.as_raw());
    assert_eq!(at(900).as_raw(), bold.as_raw());
    assert_eq!(at(500).as_raw(), regular.as_raw());
    assert_eq!(at(1).as_raw(), regular.as_raw());

    for family in ["Playfair Display", "Space Mono"] {
        let r = render_text_layer(&text("Heavy weight", family, 400, 620.0, 90.0), 1.0, &fonts).unwrap();
        let b = render_text_layer(&text("Heavy weight", family, 700, 620.0, 90.0), 1.0, &fonts).unwrap();
        assert!(ink(&b) > ink(&r), "{family}: bold {} vs regular {}", ink(&b), ink(&r));
    }
}

/// A family with one weight keeps its own face when asked for bold, rather
/// than falling back to another family's bold.
#[test]
fn single_weight_families_stay_themselves() {
    let fonts = FontSet::bundled();
    for family in ["Bebas Neue", "Pacifico"] {
        let r = render_text_layer(&text("Hello", family, 400, 400.0, 90.0), 1.0, &fonts).unwrap();
        let b = render_text_layer(&text("Hello", family, 700, 400.0, 90.0), 1.0, &fonts).unwrap();
        assert_eq!(r.as_raw(), b.as_raw(), "{family}");
        let inter = render_text_layer(&text("Hello", "Inter", 400, 400.0, 90.0), 1.0, &fonts).unwrap();
        assert_ne!(r.as_raw(), inter.as_raw(), "{family} must not render as Inter");
    }
}

#[test]
fn unknown_family_falls_back_to_inter_without_panicking() {
    let fonts = FontSet::bundled();
    let inter = render_text_layer(&text("Fallback", "Inter", 700, 400.0, 90.0), 1.0, &fonts).unwrap();
    for font in ["Comic Sans MS", "", "inter"] {
        let other = render_text_layer(&text("Fallback", font, 700, 400.0, 90.0), 1.0, &fonts).unwrap();
        assert_eq!(other.as_raw(), inter.as_raw(), "{font:?}");
        fit_text_box(&text("Fallback", font, 400, 400.0, 90.0), 300.0, &fonts).unwrap();
    }
}

/// An outline of width 0 is no outline: byte-identical to the plain render.
#[test]
fn zero_width_outline_changes_nothing() {
    let fonts = FontSet::bundled();
    let plain = text("Same pixels", "Inter", 400, 420.0, 90.0);
    let zero = styled(plain.clone(), Some(TextOutline { width: 0.0, color: RED }), None);
    assert_eq!(render_text_layer(&plain, 1.0, &fonts).unwrap(), render_text_layer(&zero, 1.0, &fonts).unwrap());
}

#[test]
fn outline_and_shadow_add_ink_in_their_colours() {
    let fonts = FontSet::bundled();
    let plain = text("Ink", "Inter", 700, 300.0, 120.0);
    let base = render_text_layer(&plain, 1.0, &fonts).unwrap();
    let outlined =
        render_text_layer(&styled(plain.clone(), Some(TextOutline { width: 4.0, color: NAVY }), None), 1.0, &fonts)
            .unwrap();
    let shadowed = render_text_layer(
        &styled(plain.clone(), None, Some(TextShadow { dx: 5.0, dy: 5.0, color: NAVY })),
        1.0,
        &fonts,
    )
    .unwrap();
    assert!(ink(&outlined) > ink(&base) && ink(&shadowed) > ink(&base));
    let navy = |img: &image::RgbaImage| img.pixels().filter(|p| p[3] == 255 && p.0[..3] == [20, 30, 90]).count();
    assert!(navy(&outlined) > 100 && navy(&shadowed) > 100);
    assert_eq!(navy(&base), 0);
}

/// Export rasterises windows; with effects every pixel must still be the same
/// pixel of the full render (the effects read coverage across window edges).
#[test]
fn window_matches_crop_of_full_render_with_outline_and_shadow() {
    let fonts = FontSet::bundled();
    let plain = text("Seamless across slides, wrapped twice over", "Playfair Display", 700, 360.0, 330.0);
    let outline = Some(TextOutline { width: 6.0, color: NAVY });
    for layer in [
        styled(plain.clone(), outline, None),
        styled(plain.clone(), None, Some(TextShadow { dx: 7.0, dy: -4.0, color: RED })),
        styled(plain.clone(), outline, Some(TextShadow { dx: -3.5, dy: 8.0, color: RED })),
    ] {
        for scale in [1.0f32, 0.61] {
            let full = render_text_layer(&layer, scale, &fonts).unwrap();
            let (w, h) = full.dimensions();
            for win in [
                TextWindow { x: 0, y: 0, w, h },
                TextWindow { x: 17, y: 9, w: w - 40, h: h - 23 },
                TextWindow { x: w / 2, y: 70, w: w / 2 - 1, h: 3 },
                TextWindow { x: 1, y: 1, w: 1, h: h - 2 },
                TextWindow { x: 5, y: 63, w: 50, h: 70 },
            ] {
                let mut mismatches = 0;
                rasterize_text(&layer, scale, win, &fonts, |x, y, px| {
                    mismatches += usize::from(full.get_pixel(win.x + x, win.y + y).0 != px);
                })
                .unwrap();
                assert_eq!(mismatches, 0, "scale {scale} window {win:?}");
            }
        }
    }
}

/// Fits `layer` at a 600 px minimum wrap, checks that refitting the fitted
/// box changes nothing (so it lays out into the same lines), and returns the
/// largest alpha in the render's outermost pixel ring.
fn fitted_edge_alpha(mut layer: Layer, fonts: &FontSet) -> u8 {
    let fit = fit_text_box(&layer, 600.0, fonts).unwrap();
    assert!(fit.width <= 600.0 && fit.width > 0.0 && fit.height > 0.0, "{fit:?}");
    layer.transform.width = fit.width;
    layer.transform.height = fit.height;
    assert_eq!(fit_text_box(&layer, 0.0, fonts).unwrap(), fit, "refitting the fitted box must not change it");
    let img = render_text_layer(&layer, 1.0, fonts).unwrap();
    let (w, h) = img.dimensions();
    let edge = (0..w).flat_map(|x| [(x, 0), (x, h - 1)]).chain((0..h).flat_map(|y| [(0, y), (w - 1, y)]));
    edge.map(|(x, y)| img.get_pixel(x, y)[3]).max().unwrap_or(0)
}

fn aligned(mut layer: Layer, align: TextAlign) -> Layer {
    if let LayerKind::Text { align: a, .. } = &mut layer.kind {
        *a = align;
    }
    layer
}

/// The fitted box lays out into the same lines and clips nothing: no ink in
/// its outermost pixel ring, effects included.
#[test]
fn fitted_box_keeps_the_lines_and_leaves_the_edge_blank() {
    let fonts = FontSet::bundled();
    let outline = Some(TextOutline { width: 40.0, color: NAVY }); // clamped to 0.15·fontSize
    let shadow = Some(TextShadow { dx: 6.0, dy: 6.0, color: RED });
    let cases = [
        ("Inter", 400, "Seamless carousels across every seam", None, None),
        ("Inter", 700, "Bold\nand two lines", outline, None),
        ("Playfair Display", 700, "Serif text that wraps over a few lines", outline, shadow),
        ("Space Mono", 400, "mono_spaced\ttext", None, shadow),
        ("Bebas Neue", 400, "TALL CAPS ONLY", outline, None),
        ("Pacifico", 400, "Joyful script, with swashes", outline, shadow),
    ];
    for (font, weight, s, o, sh) in cases {
        for align in [TextAlign::Left, TextAlign::Center, TextAlign::Right] {
            let layer = aligned(styled(text(s, font, weight, 10.0, 10.0), o, sh), align);
            assert_eq!(fitted_edge_alpha(layer, &fonts), 0, "{font} {align:?}: ink on the box edge");
        }
    }
}

/// Faces whose ink overhangs their advance (Pacifico's swashes, Bebas Neue's
/// caps on zero side bearings) get `OVERHANG_PAD` added to the inset, so even
/// with no effects (effect margin 0) a left- or right-aligned fitted text is
/// not clipped and leaves the box edge blank. Faces without a pad keep their
/// pixels: a plain Inter render matches the one with no pad at all.
#[test]
fn plain_overhanging_glyphs_stay_inside_the_aligned_edge() {
    let fonts = FontSet::bundled();
    for (font, s) in [("Pacifico", "Joyful script, with swashes"), ("Bebas Neue", "TALL CAPS ONLY")] {
        let pad = OVERHANG_PAD.iter().find(|(f, _)| *f == font).map(|(_, k)| *k).unwrap();
        assert!(pad > 0.0, "{font}");
        for align in [TextAlign::Left, TextAlign::Center, TextAlign::Right] {
            let plain = aligned(text(s, font, 400, 10.0, 10.0), align);
            assert_eq!(fitted_edge_alpha(plain, &fonts), 0, "{font} {align:?}: ink on the box edge");
        }
        // The pad is part of the box: 2·pad·fontSize taller than the lines need.
        let fit = fit_text_box(&text(s, font, 400, 10.0, 10.0), 600.0, &fonts).unwrap();
        let lines_h = (fit.lines as f64 * 1.2 * 64.0).ceil();
        assert!((fit.height - (lines_h + 2.0 * pad as f64 * 64.0)).abs() < 1e-3, "{font} {fit:?}");
    }
    assert!(OVERHANG_PAD.iter().all(|(f, _)| !["Inter", "Playfair Display", "Space Mono"].contains(f)));
    // No pad: the box is exactly the lines (the unstyled formula of Slice A).
    let inter = fit_text_box(&text("a\nb", "Inter", 400, 10.0, 10.0), 600.0, &fonts).unwrap();
    assert_eq!(inter.height, (2.0 * 1.2 * 64.0f64).ceil());
}

#[test]
fn fit_wraps_at_the_larger_of_box_and_minimum_and_counts_lines() {
    let fonts = FontSet::bundled();
    let words = "one two three four five six seven eight nine ten";
    let narrow = fit_text_box(&text(words, "Inter", 400, 10.0, 10.0), 300.0, &fonts).unwrap();
    let wide = fit_text_box(&text(words, "Inter", 400, 900.0, 10.0), 300.0, &fonts).unwrap();
    assert!(narrow.lines > wide.lines, "{narrow:?} vs {wide:?}");
    assert!(narrow.width <= 300.0 && wide.width <= 900.0);
    assert_eq!(narrow.height, (narrow.lines as f64 * 1.2 * 64.0).ceil());
    let lines = fit_text_box(&text("a\nb\nc", "Inter", 400, 10.0, 10.0), 300.0, &fonts).unwrap();
    assert_eq!(lines.lines, 3);
    // The inset adds 2m to both sides of the box.
    let m = MAX_OUTLINE_FRACTION as f64 * 64.0 + 5.0;
    let plain = text("a\nb\nc", "Inter", 400, 10.0, 10.0);
    let fx = styled(
        plain,
        Some(TextOutline { width: 100.0, color: NAVY }),
        Some(TextShadow { dx: -5.0, dy: 2.0, color: RED }),
    );
    let with = fit_text_box(&fx, 300.0, &fonts).unwrap();
    assert_eq!(with.lines, 3);
    assert!((with.height - (lines.height + 2.0 * m)).abs() < 1e-3, "{with:?} vs {lines:?}");
    assert!((with.width - (lines.width + 2.0 * m)).abs() < 1e-3, "{with:?} vs {lines:?}");
    assert!(fit_text_box(&text("x", "Inter", 400, 10.0, 10.0), f64::NAN, &fonts).is_err());
}

/// `layer` with the box `fit_text_box` gives it at a `min_wrap` minimum wrap.
fn fitted(mut layer: Layer, min_wrap: f64, fonts: &FontSet) -> Layer {
    let fit = fit_text_box(&layer, min_wrap, fonts).unwrap();
    layer.transform.width = fit.width;
    layer.transform.height = fit.height;
    layer
}

/// Every pixel the render inks lies inside one of `lines`.
fn ink_inside(layer: &Layer, lines: &[Rect], fonts: &FontSet) {
    let img = render_text_layer(layer, 1.0, fonts).unwrap();
    for (x, y, p) in img.enumerate_pixels() {
        if p[3] == 0 {
            continue;
        }
        let (cx, cy) = (x as f64 + 0.5, y as f64 + 0.5);
        assert!(
            lines.iter().any(|r| cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h),
            "ink at ({x}, {y}) is outside {lines:?}"
        );
    }
}

/// Seam Safe on ink (P10): a centred line in a box wrapped for a longer one
/// has ink only in its middle, one rect per laid-out line, top to bottom.
#[test]
fn centred_two_line_text_has_ink_narrower_than_the_box() {
    let fonts = FontSet::bundled();
    let layer = fitted(text("A much longer first line\nshort", "Inter", 400, 10.0, 10.0), 900.0, &fonts);
    let (bw, bh) = (layer.transform.width, layer.transform.height);
    let ink = measure_text(&layer, &fonts).unwrap();
    assert_eq!(ink.lines.len(), 2, "{ink:?}");
    let (first, second) = (ink.lines[0], ink.lines[1]);
    for r in &ink.lines {
        assert!(r.x >= 0.0 && r.y >= 0.0 && r.x + r.w <= bw && r.y + r.h <= bh, "{r:?} outside {bw}x{bh}");
        // Centred: as much space on the left as on the right, give or take a glyph's side bearing.
        assert!(((r.x + r.w / 2.0) - bw / 2.0).abs() < 8.0, "{r:?} not centred in {bw}");
    }
    assert!(first.w < bw && second.w < first.w / 2.0, "{ink:?} in {bw}");
    assert!(first.y + first.h <= second.y + 1.0, "lines overlap: {ink:?}");
    ink_inside(&layer, &ink.lines, &fonts);
    // Local box px whatever the layer's place, turn or flip: the transform maps them.
    let mut moved = layer.clone();
    moved.transform = Transform { cx: 1234.0, cy: -50.0, rotation_deg: 33.0, flip_x: true, ..layer.transform };
    assert_eq!(measure_text(&moved, &fonts).unwrap(), ink);
}

#[test]
fn empty_text_has_no_ink_lines() {
    let fonts = FontSet::bundled();
    for s in ["", "   ", "\n\n"] {
        let ink = measure_text(&text(s, "Inter", 400, 600.0, 300.0), &fonts).unwrap();
        assert!(ink.lines.is_empty(), "{s:?}: {ink:?}");
    }
    // A blank line between two inked ones has no rect.
    let ink = measure_text(&text("top\n\nbottom", "Inter", 400, 600.0, 300.0), &fonts).unwrap();
    assert_eq!(ink.lines.len(), 2, "{ink:?}");
}

/// The outline grows the ink by its width on every side, the shadow adds its
/// offset copy; still every inked pixel is inside, and nothing leaves the box.
#[test]
fn effects_widen_the_ink() {
    let fonts = FontSet::bundled();
    let plain = fitted(text("Ink", "Inter", 700, 10.0, 10.0), 600.0, &fonts);
    let outline = Some(TextOutline { width: 6.0, color: NAVY });
    let shadow = Some(TextShadow { dx: 5.0, dy: -3.0, color: RED });
    let fx = fitted(styled(plain.clone(), outline, shadow), 600.0, &fonts);
    let [p] = measure_text(&plain, &fonts).unwrap().lines[..] else { panic!("one line") };
    let [e] = measure_text(&fx, &fonts).unwrap().lines[..] else { panic!("one line") };
    assert_eq!(e.w, p.w + 2.0 * 6.0 + 5.0, "{p:?} → {e:?}");
    assert_eq!(e.h, p.h + 2.0 * 6.0 + 3.0, "{p:?} → {e:?}");
    ink_inside(&plain, &[p], &fonts);
    ink_inside(&fx, &[e], &fonts);
    for (layer, r) in [(&plain, p), (&fx, e)] {
        assert!(r.x + r.w <= layer.transform.width && r.y + r.h <= layer.transform.height, "{r:?}");
    }
    // Swashes and every alignment: the measured rects still hold all the ink.
    for align in [TextAlign::Left, TextAlign::Center, TextAlign::Right] {
        let script = aligned(fitted(text("Joyful script\nswashes", "Pacifico", 400, 10.0, 10.0), 600.0, &fonts), align);
        ink_inside(&script, &measure_text(&script, &fonts).unwrap().lines, &fonts);
    }
}

#[test]
fn measuring_a_non_text_layer_is_an_error() {
    let mut layer = text("x", "Inter", 400, 10.0, 10.0);
    layer.kind = LayerKind::Shape { shape: carousel_core::model::ShapeKind::Rect, fill: Rgba8::BLACK };
    assert!(measure_text(&layer, &FontSet::bundled()).is_err());
}

/// Not a gate: prints what a typical typing-time preview costs (3 lines at
/// the editor's ~0.5 px per world px), with and without effects.
#[test]
fn typical_preview_render_time() {
    let fonts = FontSet::bundled();
    let mut layer = text("Seamless carousels\nacross every seam\nswipe to see more", "Inter", 700, 10.0, 10.0);
    if let LayerKind::Text { font_size, .. } = &mut layer.kind {
        *font_size = 96.0;
    }
    let fit = fit_text_box(&layer, 972.0, &fonts).unwrap();
    layer.transform.width = fit.width;
    layer.transform.height = fit.height;
    let fx = styled(
        layer.clone(),
        Some(TextOutline { width: 8.0, color: NAVY }),
        Some(TextShadow { dx: 6.0, dy: 6.0, color: RED }),
    );
    render_text_layer(&layer, 0.5, &fonts).unwrap(); // warm the glyph cache
    for (name, l) in [("plain", &layer), ("outline+shadow", &fx)] {
        let started = Instant::now();
        let img = render_text_layer(l, 0.5, &fonts).unwrap();
        eprintln!("render_text_layer {name} {}x{} at 0.5: {:?}", img.width(), img.height(), started.elapsed());
    }
}
