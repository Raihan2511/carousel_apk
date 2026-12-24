//! carousel-core: the Carousel Studio engine.
//!
//! **Must never depend on Tauri** (plan §1, test P0-13). Platform needs go
//! through the traits in [`platform`].
//!
//! Without the default `engine` feature only the model, the geometry and the
//! other pure data and maths compile ([`model`], [`geometry`], [`layout`],
//! [`crop`], [`frame`], [`faces`], and the catalogues in [`stickers`] and [`adjust`]);
//! that is what `carousel-wasm` builds for the preview.

pub mod error;
pub mod geometry;
pub mod model;
pub mod platform;

// ---- Slice C (Phase 2): collage kit. Pure data and maths; the pixel parts of
// `stickers` and `adjust` are behind `engine` item by item.
pub mod adjust;
pub mod crop;
pub mod faces;
pub mod frame;
pub mod layout;
pub mod stickers;

// ---- lane A1: rendering, export, text --------------------------------------
#[cfg(feature = "engine")]
pub mod export;
#[cfg(feature = "engine")]
pub mod fill;
#[cfg(feature = "engine")]
pub mod render;
#[cfg(feature = "engine")]
pub mod text;

// ---- lane A2: import pipeline, cache, storage ------------------------------
#[cfg(feature = "engine")]
pub mod cache;
#[cfg(feature = "engine")]
pub mod color;
#[cfg(feature = "engine")]
pub mod detect;
#[cfg(feature = "engine")]
pub mod gc;
#[cfg(feature = "engine")]
pub mod import;
#[cfg(feature = "engine")]
pub mod orient;
#[cfg(feature = "engine")]
pub mod store;
#[cfg(feature = "engine")]
pub mod thumbs;

pub use error::{Error, Result};
