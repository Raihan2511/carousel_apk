//! Generates the synthetic seam/parity fixtures (plan §7: no real photos).
//!
//! ```text
//! cargo run -p carousel-core --example gen_fixtures [-- <fixtures_dir>]
//! ```
//!
//! Writes `images/<assetId>.png` (assetId = BLAKE3 hex of the PNG bytes, like
//! a real import) and `projects/<name>.json` (3 slides, Portrait4x5 unless the
//! name says otherwise), so the asset ids in the JSON always match the files. Default dir:
//! `crates/carousel-core/tests/fixtures`. Re-running is idempotent. Projects are
//! written at the current `SCHEMA_VERSION` with every field explicit.

use std::fs;
use std::path::{Path, PathBuf};

use carousel_core::crop::cover_crop;
use carousel_core::geometry::{PathCmd, Rect};
use carousel_core::layout::layout_cells;
use carousel_core::model::{
    Aspect, AssetId, BlendMode, CropRect, Fill, FilterId, Frame, FrameStyle, ImageAdjust, Layer, LayerKind, Mask,
    Project, Rgba8, ShapeKind, TextAlign, TextOutline, TextShadow, Transform,
};
use carousel_core::stickers::sticker_info;
use carousel_core::text::{FontSet, fit_text_box};
use image::{ImageEncoder, Rgba, RgbaImage};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures"));
    fs::create_dir_all(dir.join("images"))?;
    fs::create_dir_all(dir.join("projects"))?;

    let checker = write_png(&dir, &checkerboard())?;
    let gradient = write_png(&dir, &gradient())?;
    let marker = write_png(&dir, &marker())?;
    let scene = write_png(&dir, &scene())?;

    for project in [
        transforms(&checker, &gradient, &marker),
        crop(&gradient, &marker),
        masks(&checker, &gradient, &marker),
        text(),
        portrait_3x4(&checker, &gradient, &marker),
        hidden(&marker),
        text_styles(&FontSet::bundled())?,
        collage(&checker, &gradient, &marker, &scene)?,
        frames(&checker, &gradient, &marker, &scene),
        fills(&marker),
        stickers(&marker),
        filters(&checker, &marker, &scene),
    ] {
        let path = dir.join("projects").join(format!("{}.json", project.id));
        fs::write(&path, serde_json::to_string_pretty(&project)? + "\n")?;
        println!("wrote {}", path.display());
    }
    Ok(())
}

// ---- images ----------------------------------------------------------------

/// 256×256, 32 px squares, orange/navy.
fn checkerboard() -> RgbaImage {
    RgbaImage::from_fn(256, 256, |x, y| {
        if (x / 32 + y / 32) % 2 == 0 { Rgba([255, 140, 0, 255]) } else { Rgba([20, 40, 120, 255]) }
    })
}

/// 512×256: red rises left→right, green top→bottom, blue falls left→right.
fn gradient() -> RgbaImage {
    RgbaImage::from_fn(512, 256, |x, y| {
        let r = (x * 255 / 511) as u8;
        let g = (y * 255 / 255) as u8;
        Rgba([r, g, 255 - r, 255])
    })
}

/// 400×300 mid-grey with 40 px solid corner squares (10% of the width):
/// red top-left, green top-right, blue bottom-left, magenta bottom-right.
/// T3 locates these to check placement within ±1 px.
fn marker() -> RgbaImage {
    let (w, h, s) = (400, 300, 40);
    RgbaImage::from_fn(w, h, |x, y| match (x < s, x >= w - s, y < s, y >= h - s) {
        (true, _, true, _) => Rgba([255, 0, 0, 255]),
        (_, true, true, _) => Rgba([0, 255, 0, 255]),
        (true, _, _, true) => Rgba([0, 0, 255, 255]),
        (_, true, _, true) => Rgba([255, 0, 255, 255]),
        _ => Rgba([128, 128, 128, 255]),
    })
}

/// 960×720 landscape (sky, sun, two hills) from integer maths only, so the
/// bytes and the asset id are the same on every machine. Mostly smooth, so
/// filters show and T3 has flat pixels to compare; larger than a blurred
/// photo's source size at blur 0.025 (640), so a blurred copy decodes small.
fn scene() -> RgbaImage {
    let lerp = |a: u32, b: u32, t: u32, n: u32| ((a * (n - t) + b * t) / n) as u8;
    RgbaImage::from_fn(960, 720, |x, y| {
        let (xi, yi) = (x as i64, y as i64);
        let near = 520 + (xi - 720) * (xi - 720) / 3000;
        let far = 380 + (xi - 300) * (xi - 300) / 2400;
        if yi >= near {
            Rgba([52, (104 - (yi - near) / 8).max(80) as u8, 66, 255])
        } else if yi >= far {
            let d = yi - far;
            Rgba([(96 - d / 8).max(70) as u8, (150 - d / 6).max(118) as u8, (110 - d / 8).max(84) as u8, 255])
        } else if (xi - 700) * (xi - 700) + (yi - 230) * (yi - 230) < 80 * 80 {
            Rgba([255, 224, 130, 255])
        } else {
            let t = y.min(560);
            Rgba([lerp(70, 250, t, 560), lerp(130, 200, t, 560), lerp(200, 160, t, 560), 255])
        }
    })
}

struct Asset {
    id: AssetId,
    width: u32,
    height: u32,
}

fn write_png(dir: &Path, img: &RgbaImage) -> Result<Asset, Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    image::codecs::png::PngEncoder::new(&mut bytes).write_image(
        img.as_raw(),
        img.width(),
        img.height(),
        image::ExtendedColorType::Rgba8,
    )?;
    let id = blake3::hash(&bytes).to_hex().to_string();
    let path = dir.join("images").join(format!("{id}.png"));
    fs::write(&path, &bytes)?;
    println!("wrote {}", path.display());
    Ok(Asset { id: AssetId(id), width: img.width(), height: img.height() })
}

// ---- projects (world 3240×1350; seams at x = 1080 and 2160) ----------------

fn project(id: &str, name: &str, background: Rgba8, layers: Vec<Layer>) -> Project {
    let mut p = Project::new(id, Aspect::Portrait4x5, 3);
    p.name = name.into();
    p.background = background;
    p.layers = layers;
    p
}

fn tf(cx: f64, cy: f64, width: f64, height: f64, rotation_deg: f64, flip_x: bool, flip_y: bool) -> Transform {
    Transform { cx, cy, width, height, rotation_deg, flip_x, flip_y }
}

fn layer(id: &str, kind: LayerKind, transform: Transform) -> Layer {
    Layer {
        id: id.into(),
        kind,
        transform,
        opacity: 1.0,
        blend: BlendMode::Normal,
        mask: None,
        locked: false,
        hidden: false,
        frame: None,
    }
}

fn image(a: &Asset, crop: CropRect) -> LayerKind {
    LayerKind::Image { asset: a.id.clone(), src_width: a.width, src_height: a.height, crop, adjust: None }
}

fn rgb(r: u8, g: u8, b: u8) -> Rgba8 {
    Rgba8 { r, g, b, a: 255 }
}

/// Rotated and flipped images straddling both seams.
fn transforms(checker: &Asset, gradient: &Asset, marker: &Asset) -> Project {
    let mut faded =
        layer("marker-flip-y", image(marker, CropRect::FULL), tf(1080.0, 1100.0, 600.0, 450.0, 0.0, false, true));
    faded.opacity = 0.8;
    let mut multiplied =
        layer("marker-rot90-flip-x", image(marker, CropRect::FULL), tf(2160.0, 330.0, 480.0, 360.0, 90.0, true, false));
    multiplied.blend = BlendMode::Multiply;
    project(
        "transforms",
        "Rotated and flipped across seams",
        rgb(245, 240, 230),
        vec![
            layer("checker-rot30", image(checker, CropRect::FULL), tf(1080.0, 480.0, 700.0, 700.0, 30.0, false, false)),
            layer(
                "gradient-rot-15-flip-x",
                image(gradient, CropRect::FULL),
                tf(2160.0, 900.0, 900.0, 450.0, -15.0, true, false),
            ),
            faded,
            multiplied,
        ],
    )
}

/// Cropped marker images across seams.
fn crop(gradient: &Asset, marker: &Asset) -> Project {
    project(
        "crop",
        "Cropped images across seams",
        Rgba8::WHITE,
        vec![
            // Right 3/4 of the marker: green and magenta corners stay visible.
            layer(
                "marker-crop-right",
                image(marker, CropRect { x: 0.25, y: 0.0, w: 0.75, h: 1.0 }),
                tf(1080.0, 560.0, 800.0, 800.0, 0.0, false, false),
            ),
            // Bottom 3/4, rotated: blue and magenta corners stay visible.
            layer(
                "marker-crop-bottom-rot20",
                image(marker, CropRect { x: 0.0, y: 0.25, w: 1.0, h: 0.75 }),
                tf(2160.0, 420.0, 800.0, 450.0, 20.0, false, false),
            ),
            layer(
                "gradient-crop-centre",
                image(gradient, CropRect { x: 0.3, y: 0.1, w: 0.4, h: 0.5 }),
                tf(2160.0, 1100.0, 640.0, 400.0, 0.0, false, false),
            ),
        ],
    )
}

/// Rounded-rect, ellipse and path masks across seams, plus blend modes.
fn masks(checker: &Asset, gradient: &Asset, marker: &Asset) -> Project {
    let mut rounded =
        layer("checker-rounded", image(checker, CropRect::FULL), tf(1080.0, 480.0, 800.0, 800.0, 0.0, false, false));
    rounded.mask = Some(Mask::RoundedRect { radius: 160.0 });
    let mut ellipse = layer(
        "gradient-ellipse",
        image(gradient, CropRect::FULL),
        tf(2160.0, 900.0, 1000.0, 500.0, 10.0, false, false),
    );
    ellipse.mask = Some(Mask::Ellipse);
    let mut tilted = layer(
        "marker-rounded-rot-25",
        image(marker, CropRect::FULL),
        tf(1100.0, 1100.0, 480.0, 360.0, -25.0, false, false),
    );
    tilted.mask = Some(Mask::RoundedRect { radius: 60.0 });
    tilted.blend = BlendMode::Overlay;
    let mut triangle =
        layer("checker-triangle", image(checker, CropRect::FULL), tf(2160.0, 1180.0, 360.0, 300.0, 0.0, false, false));
    triangle.mask = Some(Mask::Path {
        commands: vec![
            PathCmd::MoveTo { x: 180.0, y: 0.0 },
            PathCmd::LineTo { x: 360.0, y: 300.0 },
            PathCmd::LineTo { x: 0.0, y: 300.0 },
            PathCmd::Close,
        ],
    });
    let mut glow = layer(
        "ellipse-screen",
        LayerKind::Shape { shape: ShapeKind::Ellipse, fill: rgb(255, 200, 0) },
        tf(2160.0, 300.0, 500.0, 300.0, 0.0, false, false),
    );
    glow.opacity = 0.6;
    glow.blend = BlendMode::Screen;
    project("masks", "Masks across seams", rgb(20, 24, 32), vec![rounded, ellipse, tilted, triangle, glow])
}

/// 3:4 (world 3240×1440): images across both seams, one snapped flush to a
/// seam and the bottom edge, and one reaching below 4:5's 1350 px height.
fn portrait_3x4(checker: &Asset, gradient: &Asset, marker: &Asset) -> Project {
    let mut p = project(
        "portrait3x4",
        "3:4 across seams",
        rgb(235, 245, 240),
        vec![
            layer("marker-seam-1", image(marker, CropRect::FULL), tf(1080.0, 720.0, 800.0, 600.0, 0.0, false, false)),
            // Left edge on seam 2 and bottom edge on the canvas edge, where snapping puts it.
            layer(
                "gradient-snapped",
                image(gradient, CropRect::FULL),
                tf(2160.0 + 320.0, 1440.0 - 160.0, 640.0, 320.0, 0.0, false, false),
            ),
            layer(
                "checker-rot15-low",
                image(checker, CropRect::FULL),
                tf(2160.0, 1300.0, 420.0, 420.0, 15.0, false, false),
            ),
        ],
    );
    p.aspect = Aspect::Portrait3x4;
    p
}

/// Multi-line text straddling seams, over and under shapes.
fn text() -> Project {
    let mut card = layer(
        "card",
        LayerKind::Shape { shape: ShapeKind::Rect, fill: rgb(30, 90, 200) },
        tf(1080.0, 600.0, 900.0, 560.0, 5.0, false, false),
    );
    card.opacity = 0.9;
    let mut blob = layer(
        "blob-multiply",
        LayerKind::Shape { shape: ShapeKind::Ellipse, fill: rgb(230, 60, 90) },
        tf(2160.0, 350.0, 500.0, 400.0, 0.0, false, false),
    );
    blob.blend = BlendMode::Multiply;
    project(
        "text",
        "Text across seams",
        rgb(250, 250, 250),
        vec![
            card,
            blob,
            layer(
                "headline",
                LayerKind::Text {
                    text: "Seamless carousels\nacross every seam".into(),
                    font: "Inter".into(),
                    font_size: 96.0,
                    line_height: 1.2,
                    color: Rgba8::WHITE,
                    align: TextAlign::Center,
                    weight: 400,
                    outline: None,
                    shadow: None,
                },
                tf(1080.0, 600.0, 1000.0, 260.0, 0.0, false, false),
            ),
            layer(
                "caption",
                LayerKind::Text {
                    text: "Swipe right: the picture keeps going, and every line break stays exactly where you put it."
                        .into(),
                    font: "Inter".into(),
                    font_size: 56.0,
                    line_height: 1.3,
                    color: rgb(25, 25, 35),
                    align: TextAlign::Right,
                    weight: 400,
                    outline: None,
                    shadow: None,
                },
                tf(2160.0, 1080.0, 900.0, 300.0, -8.0, false, false),
            ),
        ],
    )
}

/// Schema v2 flags (Slice B, B2): an opaque magenta rect and a text, both
/// hidden and both over a seam, must be drawn nowhere; a locked shape across
/// the other seam is drawn as usual (the core ignores `locked`).
fn hidden(marker: &Asset) -> Project {
    let mut card = layer(
        "locked-card",
        LayerKind::Shape { shape: ShapeKind::Rect, fill: rgb(30, 140, 120) },
        tf(2160.0, 900.0, 700.0, 360.0, 0.0, false, false),
    );
    card.locked = true;
    let mut magenta = layer(
        "hidden-magenta",
        LayerKind::Shape { shape: ShapeKind::Rect, fill: rgb(255, 0, 255) },
        tf(1080.0, 500.0, 500.0, 400.0, 0.0, false, false),
    );
    magenta.hidden = true;
    let mut caption = layer(
        "hidden-caption",
        LayerKind::Text {
            text: "Hidden text over a seam".into(),
            font: "Inter".into(),
            font_size: 96.0,
            line_height: 1.2,
            color: rgb(20, 20, 20),
            align: TextAlign::Center,
            weight: 400,
            outline: None,
            shadow: None,
        },
        tf(2160.0, 900.0, 900.0, 260.0, 0.0, false, false),
    );
    caption.hidden = true;
    project(
        "hidden",
        "Hidden and locked layers across seams",
        rgb(240, 240, 235),
        vec![
            layer("marker-seam-1", image(marker, CropRect::FULL), tf(1080.0, 500.0, 600.0, 450.0, 0.0, false, false)),
            card,
            magenta,
            caption,
        ],
    )
}

/// Slice B text styles (B3, B5) across both seams: two families in both
/// weights, an outline, a hard shadow and both together, one box rotated 6°.
/// Boxes are sized by `fit_text_box` at the editor's wrap (0.9 of a slide).
fn text_styles(fonts: &FontSet) -> carousel_core::Result<Project> {
    #[allow(clippy::too_many_arguments)]
    fn styled(
        id: &str,
        text: &str,
        font: &str,
        weight: u16,
        font_size: f32,
        color: Rgba8,
        align: TextAlign,
        outline: Option<TextOutline>,
        shadow: Option<TextShadow>,
        (cx, cy, rotation_deg): (f64, f64, f64),
        fonts: &FontSet,
    ) -> carousel_core::Result<Layer> {
        let kind = LayerKind::Text {
            text: text.into(),
            font: font.into(),
            font_size,
            line_height: 1.2,
            color,
            align,
            weight,
            outline,
            shadow,
        };
        let mut l = layer(id, kind, tf(cx, cy, 0.0, 0.0, rotation_deg, false, false));
        let fit = fit_text_box(&l, 0.9 * 1080.0, fonts)?;
        (l.transform.width, l.transform.height) = (fit.width, fit.height);
        Ok(l)
    }
    let navy = rgb(24, 32, 84);
    let band = layer(
        "band",
        LayerKind::Shape { shape: ShapeKind::Rect, fill: rgb(255, 208, 92) },
        tf(1620.0, 640.0, 3240.0, 560.0, 0.0, false, false),
    );
    Ok(project(
        "text_styles",
        "Text styles across seams",
        rgb(246, 244, 238),
        vec![
            band,
            styled(
                "serif-bold-outline-rot6",
                "Bold serif,\noutlined",
                "Playfair Display",
                700,
                120.0,
                Rgba8::WHITE,
                TextAlign::Center,
                Some(TextOutline { width: 8.0, color: navy }),
                None,
                (1080.0, 520.0, 6.0),
                fonts,
            )?,
            styled(
                "serif-regular-shadow",
                "Regular serif with a hard shadow",
                "Playfair Display",
                400,
                72.0,
                navy,
                TextAlign::Left,
                None,
                Some(TextShadow { dx: 6.0, dy: 6.0, color: rgb(232, 96, 76) }),
                (2160.0, 420.0, 0.0),
                fonts,
            )?,
            styled(
                "sans-bold-both",
                "SANS BOLD\noutline + shadow",
                "Inter",
                700,
                80.0,
                Rgba8::WHITE,
                TextAlign::Right,
                Some(TextOutline { width: 5.0, color: navy }),
                Some(TextShadow { dx: 8.0, dy: 8.0, color: Rgba8 { r: 0, g: 0, b: 0, a: 160 } }),
                (2160.0, 860.0, -3.0),
                fonts,
            )?,
            styled(
                "sans-regular-plain",
                "Plain Inter, no effects",
                "Inter",
                400,
                48.0,
                rgb(40, 40, 48),
                TextAlign::Left,
                None,
                None,
                (540.0, 1180.0, 0.0),
                fonts,
            )?,
        ],
    ))
}

// ---- Phase 2 collage kit (Slice C) -------------------------------------------

/// An image filling world rect `r` with a cover crop, as the Layout sheet
/// places one.
fn cell(id: &str, a: &Asset, r: Rect, mask: Option<Mask>) -> Layer {
    let crop = cover_crop(a.width, a.height, r.w, r.h);
    let mut l = layer(id, image(a, crop), tf(r.x + r.w / 2.0, r.y + r.h / 2.0, r.w, r.h, 0.0, false, false));
    l.mask = mask;
    l
}

/// An image in a `width × height` box centred at `(cx, cy)` with a cover crop.
fn covered(id: &str, a: &Asset, (cx, cy, width, height): (f64, f64, f64, f64), rotation_deg: f64) -> Layer {
    let crop = cover_crop(a.width, a.height, width, height);
    layer(id, image(a, crop), tf(cx, cy, width, height, rotation_deg, false, false))
}

/// The unfiltered, unframed marker every Phase 2 fixture keeps, so T3 can
/// check placement there.
fn plain_marker(a: &Asset, cx: f64, cy: f64) -> Layer {
    layer("marker-plain", image(a, CropRect::FULL), tf(cx, cy, 600.0, 450.0, 0.0, false, false))
}

/// Collage layouts (P7, P8, P1): a 1-slide `split2h` on slide 1 and a
/// 2-slide `bridge2` on slides 2–3 whose wide cell straddles seam 2, every
/// photo with a cover crop; a rounded, an arch and a blob mask.
fn collage(checker: &Asset, gradient: &Asset, marker: &Asset, scene: &Asset) -> carousel_core::Result<Project> {
    let (aspect, slides, gap, margin) = (Aspect::Portrait4x5, 3, 24.0, 48.0);
    let stacked = layout_cells(aspect, slides, "split2h", 0, gap, margin)?;
    let bridge = layout_cells(aspect, slides, "bridge2", 1, gap, margin)?;
    Ok(project(
        "collage",
        "Collage layouts across a seam",
        rgb(250, 246, 240),
        vec![
            cell("scene-top", scene, stacked[0], None),
            // A 1.6 cell crops the 4:3 marker top and bottom only; its corners stay visible.
            cell("marker-bottom", marker, stacked[1], None),
            cell("gradient-bridge-rounded", gradient, bridge[0], Some(Mask::RoundedRect { radius: 96.0 })),
            cell("checker-arch", checker, bridge[1], Some(Mask::Arch)),
            cell("scene-blob", scene, bridge[2], Some(Mask::Blob { variant: 1 })),
        ],
    ))
}

/// Frames (P2): thin on a rounded mask across seam 1, film, a rotated
/// polaroid across seam 2, torn.
fn frames(checker: &Asset, gradient: &Asset, marker: &Asset, scene: &Asset) -> Project {
    let framed = |mut l: Layer, style: FrameStyle, color: Rgba8, size: f32| {
        l.frame = Some(Frame { style, color, size });
        l
    };
    let mut rounded =
        layer("checker-thin-rounded", image(checker, CropRect::FULL), tf(1080.0, 950.0, 600.0, 600.0, 0.0, false, false));
    rounded.mask = Some(Mask::RoundedRect { radius: 96.0 });
    project(
        "frames",
        "Frames across seams",
        rgb(52, 58, 72),
        vec![
            plain_marker(marker, 540.0, 330.0),
            framed(rounded, FrameStyle::Thin, rgb(250, 244, 228), 0.05),
            framed(
                covered("gradient-film", gradient, (1560.0, 330.0, 760.0, 380.0), 0.0),
                FrameStyle::Film,
                rgb(24, 24, 24),
                0.1,
            ),
            framed(
                covered("scene-polaroid-rot-6", scene, (2160.0, 900.0, 560.0, 640.0), -6.0),
                FrameStyle::Polaroid,
                rgb(252, 252, 248),
                0.06,
            ),
            framed(
                covered("scene-torn", scene, (2700.0, 330.0, 640.0, 420.0), 0.0),
                FrameStyle::Torn,
                rgb(246, 242, 232),
                0.08,
            ),
        ],
    )
}

/// Fill layers (P5): a canvas-wide linear gradient background (`bg-`, at the
/// bottom), a radial across seam 1, a grain across seam 2, a tilted paper.
fn fills(marker: &Asset) -> Project {
    let fill = |id: &str, fill: Fill, t: Transform| layer(id, LayerKind::Fill { fill }, t);
    project(
        "fills",
        "Fills across seams",
        Rgba8::WHITE,
        vec![
            fill(
                "bg-linear",
                Fill::Linear { from: rgb(247, 214, 170), to: rgb(126, 170, 214), angle_deg: 20.0 },
                tf(1620.0, 675.0, 3240.0, 1350.0, 0.0, false, false),
            ),
            plain_marker(marker, 540.0, 400.0),
            fill(
                "radial-seam-1",
                Fill::Radial { inner: rgb(255, 245, 200), outer: rgb(210, 120, 90) },
                tf(1080.0, 950.0, 700.0, 600.0, 0.0, false, false),
            ),
            fill(
                "paper-rot4",
                Fill::Paper { base: rgb(240, 234, 220), seed: 7 },
                tf(2700.0, 420.0, 800.0, 600.0, 4.0, false, false),
            ),
            fill(
                "grain-seam-2",
                Fill::Grain { base: rgb(70, 80, 100), amount: 0.5, seed: 11 },
                tf(2160.0, 1050.0, 600.0, 400.0, 0.0, false, false),
            ),
        ],
    )
}

/// Catalogue stickers (P6) at their catalogue aspect: one tinted, one
/// rotated across seam 1, one at 0.6 opacity, a rotated tape across seam 2.
fn stickers(marker: &Asset) -> Project {
    let sticker = |id: &str, art: &str, tint: Option<Rgba8>, (cx, cy, width): (f64, f64, f64), rotation_deg: f64| {
        let aspect = sticker_info(art).expect("catalogue sticker").aspect;
        let kind = LayerKind::Sticker { sticker: art.into(), tint };
        layer(id, kind, tf(cx, cy, width, (width / aspect).round(), rotation_deg, false, false))
    };
    let mut cloud = sticker("cloud-faded", "cloud", None, (2700.0, 300.0, 480.0), 0.0);
    cloud.opacity = 0.6;
    project(
        "stickers",
        "Stickers across seams",
        rgb(245, 240, 230),
        vec![
            plain_marker(marker, 520.0, 1000.0),
            sticker("star", "star", None, (540.0, 300.0, 300.0), 0.0),
            sticker("heart", "heart-filled", None, (1500.0, 380.0, 300.0), 0.0),
            sticker("arrow-tinted", "arrow-curved", Some(rgb(30, 90, 200)), (1600.0, 1000.0, 400.0), 0.0),
            sticker("sparkle-rot25-seam-1", "sparkle", None, (1080.0, 650.0, 360.0), 25.0),
            cloud,
            sticker("tape-rot-12-seam-2", "tape-striped", None, (2160.0, 700.0, 640.0), -12.0),
            sticker("speech-bubble", "speech-bubble", None, (2700.0, 1020.0, 480.0), 0.0),
        ],
    )
}

/// Filters (P3) at amounts 1 and 0.5, one across each seam, over a blurred
/// background (P4) that covers the canvas and decodes below its required
/// size.
fn filters(checker: &Asset, marker: &Asset, scene: &Asset) -> Project {
    let adjusted = |mut l: Layer, filter: Option<FilterId>, amount: f32, blur: f32| {
        if let LayerKind::Image { adjust, .. } = &mut l.kind {
            *adjust = Some(ImageAdjust { filter, amount, blur });
        }
        l
    };
    let photo = |id: &str, filter: FilterId, amount: f32, (cx, cy): (f64, f64)| {
        adjusted(covered(id, scene, (cx, cy, 560.0, 420.0), 0.0), Some(filter), amount, 0.0)
    };
    let mut background = adjusted(covered("bg-blur", scene, (1620.0, 675.0, 3240.0, 1350.0), 0.0), None, 1.0, 0.025);
    background.locked = true;
    project(
        "filters",
        "Filters and a blurred background across seams",
        rgb(30, 30, 30),
        vec![
            background,
            plain_marker(marker, 540.0, 340.0),
            photo("scene-mono", FilterId::Mono, 1.0, (540.0, 1010.0)),
            adjusted(
                covered("checker-golden-seam-1", checker, (1080.0, 675.0, 360.0, 360.0), 0.0),
                Some(FilterId::Golden),
                1.0,
                0.0,
            ),
            photo("scene-vivid", FilterId::Vivid, 1.0, (1620.0, 340.0)),
            photo("scene-warm-half", FilterId::Warm, 0.5, (1620.0, 1010.0)),
            adjusted(
                covered("scene-film-half-seam-2", scene, (2160.0, 675.0, 480.0, 360.0), 0.0),
                Some(FilterId::Film),
                0.5,
                0.0,
            ),
            photo("scene-vintage-half", FilterId::Vintage, 0.5, (2700.0, 340.0)),
            photo("scene-noir", FilterId::Noir, 1.0, (2700.0, 1010.0)),
        ],
    )
}
