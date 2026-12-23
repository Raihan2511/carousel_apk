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

use carousel_core::geometry::PathCmd;
use carousel_core::model::{
    Aspect, AssetId, BlendMode, CropRect, Layer, LayerKind, Mask, Project, Rgba8, ShapeKind, TextAlign, TextOutline,
    TextShadow, Transform,
};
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

    for project in [
        transforms(&checker, &gradient, &marker),
        crop(&gradient, &marker),
        masks(&checker, &gradient, &marker),
        text(),
        portrait_3x4(&checker, &gradient, &marker),
        hidden(&marker),
        text_styles(&FontSet::bundled())?,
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
    }
}

fn image(a: &Asset, crop: CropRect) -> LayerKind {
    LayerKind::Image { asset: a.id.clone(), src_width: a.width, src_height: a.height, crop }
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
