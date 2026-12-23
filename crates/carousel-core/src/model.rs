//! The document model. Pure data: no pixels, no filesystem, no Tauri.
//!
//! Coordinates are **world pixels at export resolution**. The world is
//! `slide_count × slide_width` wide and `slide_height` tall; slide `i` covers
//! `x ∈ [i·slide_width, (i+1)·slide_width)`.
//!
//! JSON uses camelCase so the TypeScript side reads it without renaming.

use serde::{Deserialize, Serialize};

/// Bump when the JSON shape changes, and add a migration in `store`.
pub const SCHEMA_VERSION: u32 = 2;

/// Instagram's carousel limits live here and nowhere else (plan §3).
pub const MIN_SLIDES: u32 = 2;
pub const MAX_SLIDES: u32 = 20;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub aspect: Aspect,
    pub slide_count: u32,
    /// Must be opaque (a = 255): slides export as JPEG, which has no alpha.
    pub background: Rgba8,
    /// Bottom first: index 0 is drawn first.
    pub layers: Vec<Layer>,
}

impl Project {
    pub fn new(id: impl Into<String>, aspect: Aspect, slide_count: u32) -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            id: id.into(),
            name: String::from("Untitled"),
            aspect,
            slide_count: slide_count.clamp(MIN_SLIDES, MAX_SLIDES),
            background: Rgba8::WHITE,
            layers: Vec::new(),
        }
    }
}

/// Instagram crops every slide to the first slide's aspect, so it is per project.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Aspect {
    /// 4:5, 1080×1350. The default.
    Portrait4x5,
    /// 1:1, 1080×1080.
    Square,
    /// 3:4, 1080×1440.
    Portrait3x4,
}

impl Aspect {
    /// Export size of one slide, in pixels.
    pub const fn slide_size(self) -> (u32, u32) {
        match self {
            Aspect::Portrait4x5 => (1080, 1350),
            Aspect::Square => (1080, 1080),
            Aspect::Portrait3x4 => (1080, 1440),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rgba8 {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba8 {
    pub const WHITE: Rgba8 = Rgba8 { r: 255, g: 255, b: 255, a: 255 };
    pub const BLACK: Rgba8 = Rgba8 { r: 0, g: 0, b: 0, a: 255 };
    pub const TRANSPARENT: Rgba8 = Rgba8 { r: 0, g: 0, b: 0, a: 0 };
}

/// Content address of an imported original: lowercase BLAKE3 hex of its bytes.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct AssetId(pub String);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layer {
    pub id: String,
    pub kind: LayerKind,
    pub transform: Transform,
    /// 0.0–1.0
    pub opacity: f32,
    pub blend: BlendMode,
    /// Clip in the layer's local box (0..width, 0..height). `None` = no clip.
    pub mask: Option<Mask>,
    /// Editor-only: canvas gestures pass through it. The core ignores it.
    #[serde(default)]
    pub locked: bool,
    /// Drawn nowhere: not exported, previewed or hit (enforced by
    /// `geometry::layers_on_slide` and the TS `drawLayer`).
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum LayerKind {
    Image {
        asset: AssetId,
        /// Oriented size of the original (after EXIF rotation).
        src_width: u32,
        src_height: u32,
        crop: CropRect,
    },
    Text {
        text: String,
        /// Font family name from the bundled set, e.g. "Inter".
        font: String,
        /// World pixels.
        font_size: f32,
        /// Multiple of `font_size` (CSS unitless / Konva convention), e.g. 1.2.
        line_height: f32,
        color: Rgba8,
        align: TextAlign,
        /// CSS-style weight, 1..=1000 (400 regular, 700 bold).
        #[serde(default = "default_weight")]
        weight: u16,
        #[serde(default)]
        outline: Option<TextOutline>,
        #[serde(default)]
        shadow: Option<TextShadow>,
    },
    Shape {
        shape: ShapeKind,
        fill: Rgba8,
    },
}

/// Weight of text saved before schema v2.
pub const DEFAULT_TEXT_WEIGHT: u16 = 400;

fn default_weight() -> u16 {
    DEFAULT_TEXT_WEIGHT
}

/// Stroke around the glyphs, drawn by `text.rs` inside the layer box.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextOutline {
    /// World pixels.
    pub width: f32,
    pub color: Rgba8,
}

/// A hard (unblurred) copy of the glyphs, offset by `dx, dy` world pixels.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextShadow {
    pub dx: f32,
    pub dy: f32,
    pub color: Rgba8,
}

/// Placement of a layer's local box in the world. Centre-based.
/// The local box is `0..width × 0..height`; it is flipped, rotated about its
/// centre, then its centre is placed at `(cx, cy)`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transform {
    pub cx: f64,
    pub cy: f64,
    pub width: f64,
    pub height: f64,
    /// Clockwise, degrees (y axis points down, like canvas).
    pub rotation_deg: f64,
    pub flip_x: bool,
    pub flip_y: bool,
}

/// Normalised source rectangle (0..1) of the oriented original.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct CropRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl CropRect {
    pub const FULL: CropRect = CropRect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };
}

/// Only modes both Konva (canvas globalCompositeOperation) and tiny-skia support.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlendMode {
    Normal,
    Multiply,
    Screen,
    Overlay,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShapeKind {
    Rect,
    Ellipse,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Mask {
    Rect,
    /// Radius in local (world) pixels.
    RoundedRect { radius: f64 },
    Ellipse,
    /// Path in local coordinates.
    Path { commands: Vec<crate::geometry::PathCmd> },
}
