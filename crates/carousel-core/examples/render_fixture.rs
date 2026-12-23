//! Renders a fixture project with the export renderer, for the preview/export
//! parity test (T3, lane B's Playwright suite) and for eyeballing.
//!
//! ```text
//! cargo run -p carousel-core --example render_fixture -- <project.json> <images_dir> <out_dir>
//! ```
//!
//! Writes `<out_dir>/slide_01.png`, `slide_02.png`, … (straight-alpha RGBA,
//! sRGB, export size) and `<out_dir>/text_<layerId>.png` for every text layer
//! (its local box at scale 1.0). Images are read from
//! `<images_dir>/<assetId>.png`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use carousel_core::model::{AssetId, LayerKind, Project};
use carousel_core::platform::ImageProvider;
use carousel_core::render::{pixmap_to_rgba, render_slide};
use carousel_core::text::{FontSet, render_text_layer};
use carousel_core::{Error, Result};

fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [project_path, images_dir, out_dir] = args.as_slice() else {
        eprintln!("usage: render_fixture <project.json> <images_dir> <out_dir>");
        std::process::exit(2);
    };
    let project: Project = serde_json::from_str(&fs::read_to_string(project_path)?)?;
    let images = DirImages::new(images_dir);
    let fonts = FontSet::bundled();
    let out_dir = Path::new(out_dir);
    fs::create_dir_all(out_dir)?;

    for index in 0..project.slide_count {
        let slide = pixmap_to_rgba(&render_slide(&project, index, &images, &fonts)?);
        let path = out_dir.join(format!("slide_{:02}.png", index + 1));
        slide.save(&path)?;
        println!("{}", path.display());
    }
    for layer in &project.layers {
        if matches!(layer.kind, LayerKind::Text { .. }) {
            let path = out_dir.join(format!("text_{}.png", layer.id));
            render_text_layer(layer, 1.0, &fonts)?.save(&path)?;
            println!("{}", path.display());
        }
    }
    Ok(())
}

/// `<dir>/<assetId>.png`, decoded once, resized down to the requested size
/// (never up). Kept in step with the copies in `tests/seam.rs` and
/// `tests/migration.rs`.
struct DirImages {
    dir: PathBuf,
    decoded: Mutex<HashMap<AssetId, Arc<image::RgbaImage>>>,
}

impl DirImages {
    fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into(), decoded: Mutex::new(HashMap::new()) }
    }
}

impl ImageProvider for DirImages {
    fn image_for(&self, asset: &AssetId, min_width: u32, min_height: u32) -> Result<Arc<image::RgbaImage>> {
        let mut decoded = self.decoded.lock().unwrap_or_else(|p| p.into_inner());
        let full = match decoded.get(asset) {
            Some(img) => img.clone(),
            None => {
                let path = self.dir.join(format!("{}.png", asset.0));
                let img = image::open(&path).map_err(|e| Error::MissingAsset(format!("{}: {e}", path.display())))?;
                let img = Arc::new(img.to_rgba8());
                decoded.insert(asset.clone(), img.clone());
                img
            }
        };
        if min_width >= full.width() && min_height >= full.height() {
            return Ok(full);
        }
        let (w, h) = (min_width.clamp(1, full.width()), min_height.clamp(1, full.height()));
        Ok(Arc::new(image::imageops::resize(&*full, w, h, image::imageops::FilterType::Triangle)))
    }
}
