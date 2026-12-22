//! Projects screen thumbnails (Phase 1 D1): slide 0 drawn by the export's
//! own [`render::render_slide`], shrunk to [`PROJECT_THUMB_WIDTH`] and
//! cached as `<cache>/project-thumbs/<id>_<modifiedMs>.jpg`.
//!
//! The key is the mtime of the project file, so a save makes the old
//! thumbnail unreachable; it is removed when the new one is written. The
//! thumbnails of deleted projects go in `gc::sweep`.

use std::path::PathBuf;
use std::time::Instant;

use crate::error::Result;
use crate::gc;
use crate::import::{encode_jpeg, resize_rgba, write_atomic};
use crate::platform::{AppDirs, ImageProvider};
use crate::render;
use crate::store;
use crate::text::FontSet;

/// Width of a project thumbnail; the height follows the project's aspect.
pub const PROJECT_THUMB_WIDTH: u32 = 360;

/// Path of the thumbnail of project `id`'s current file, rendering it unless
/// it is already cached. Read-only for the project (like `store::list_summaries`).
pub fn project_thumbnail(dirs: &AppDirs, id: &str, images: &dyn ImageProvider, fonts: &FontSet) -> Result<PathBuf> {
    let (project, modified_ms) = store::read_project(dirs, id)?;
    let name = format!("{id}_{modified_ms}.jpg");
    let path = dirs.project_thumbs().join(&name);
    if path.is_file() {
        return Ok(path);
    }

    let started = Instant::now();
    let pixmap = render::render_slide(&project, 0, images, fonts)?;
    let full = render::pixmap_to_rgba(&pixmap);
    drop(pixmap);
    let (w, h) = thumb_size(full.width(), full.height());
    // The background is opaque (`store::validate`), so no alpha weighting.
    let small = resize_rgba(&full, w, h, false)?;
    drop(full);
    write_atomic(&path, &encode_jpeg(&small)?, false)?;
    remove_where(dirs, |thumb_id, file| thumb_id == id && file != name)?;
    log::info!(target: "CarouselStudio", "thumb {id} {w}x{h} ms={}", started.elapsed().as_millis());
    Ok(path)
}

/// Removes every thumbnail of project `id`; returns the bytes freed.
pub fn remove_project_thumbnails(dirs: &AppDirs, id: &str) -> Result<u64> {
    store::check_id(id)?;
    Ok(remove_where(dirs, |thumb_id, _| thumb_id == id)?.1)
}

/// Removes thumbnails whose project directory no longer exists; returns the
/// bytes freed. Part of `gc::sweep`.
pub fn sweep_orphan_thumbnails(dirs: &AppDirs) -> Result<u64> {
    Ok(sweep_orphans(dirs)?.1)
}

/// [`sweep_orphan_thumbnails`] as (files, bytes), for the gc report.
pub(crate) fn sweep_orphans(dirs: &AppDirs) -> Result<(usize, u64)> {
    let projects = dirs.projects();
    remove_where(dirs, |thumb_id, _| store::check_id(thumb_id).is_err() || !projects.join(thumb_id).is_dir())
}

/// `PROJECT_THUMB_WIDTH` wide, height rounded to keep the slide's aspect.
fn thumb_size(width: u32, height: u32) -> (u32, u32) {
    let h = (u64::from(PROJECT_THUMB_WIDTH) * u64::from(height) + u64::from(width) / 2) / u64::from(width);
    (PROJECT_THUMB_WIDTH, (h as u32).max(1))
}

/// `<id>_<modifiedMs>.jpg` → id. Anything else (a `.tmp` mid-write) is not a
/// thumbnail. Splits at the last `_`, so ids may contain `_` themselves.
fn thumb_id(file: &str) -> Option<&str> {
    let (id, ms) = file.strip_suffix(".jpg")?.rsplit_once('_')?;
    (!ms.is_empty() && ms.bytes().all(|b| b.is_ascii_digit())).then_some(id)
}

/// Removes the thumbnails for which `doomed(id, file name)` holds; returns
/// (files, bytes) removed.
fn remove_where(dirs: &AppDirs, doomed: impl Fn(&str, &str) -> bool) -> Result<(usize, u64)> {
    let mut removed = (0, 0);
    for (path, meta) in gc::list(&dirs.project_thumbs())? {
        let Some(file) = path.file_name().and_then(|n| n.to_str()) else { continue };
        let Some(id) = thumb_id(file) else { continue };
        if meta.is_file()
            && doomed(id, file)
            && let Some(bytes) = gc::remove_file(&path)?
        {
            removed.0 += 1;
            removed.1 += bytes;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_sizes() {
        assert_eq!(thumb_id("1766-abc_1766000.jpg"), Some("1766-abc"));
        assert_eq!(thumb_id("a_1_42.jpg"), Some("a_1"));
        assert_eq!(thumb_id("a_42.jpg.tmp"), None);
        assert_eq!(thumb_id("a_.jpg"), None);
        assert_eq!(thumb_id("a_4x.jpg"), None);
        assert_eq!(thumb_size(1080, 1440), (360, 480));
        assert_eq!(thumb_size(1080, 1350), (360, 450));
        assert_eq!(thumb_size(1080, 1080), (360, 360));
    }
}
