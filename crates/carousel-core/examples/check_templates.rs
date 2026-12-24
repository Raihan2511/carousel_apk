//! Checks every built template (`pnpm check:templates`): each `<dir>/*.json`
//! must be a valid project whose text is clear of the cuts, laid out on the
//! lines it was written on, and not cut off by its box.
//!
//! ```text
//! cargo run -p carousel-core --example check_templates -- <dir>
//! ```

use std::collections::HashMap;
use std::fs;

use carousel_core::geometry::text_cut_issues_ink;
use carousel_core::model::LayerKind;
use carousel_core::store::parse_project;
use carousel_core::text::{measure_text, FontSet};

/// Ink rects are clipped to the box, so ink this close to an edge (world px)
/// was, or nearly was, cut off.
const EDGE: f64 = 0.5;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = std::env::args().nth(1).ok_or("usage: check_templates <dir>")?;
    let fonts = FontSet::bundled();
    let mut files: Vec<_> = fs::read_dir(&dir)?.map(|e| e.map(|e| e.path())).collect::<Result<_, _>>()?;
    files.retain(|p| p.extension().is_some_and(|e| e == "json"));
    files.sort();
    if files.is_empty() {
        return Err(format!("no projects in {dir}").into());
    }
    let mut problems = Vec::new();
    for file in &files {
        let name = file.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let project = match parse_project(&fs::read_to_string(file)?) {
            Ok(p) => p,
            Err(e) => {
                problems.push(format!("{name}: {e}"));
                continue;
            }
        };
        let mut inks = HashMap::new();
        for layer in &project.layers {
            let LayerKind::Text { text, .. } = &layer.kind else { continue };
            let first = text.lines().next().unwrap_or_default();
            let ink = measure_text(layer, &fonts)?;
            let want = text.lines().filter(|l| !l.trim().is_empty()).count();
            if ink.lines.len() != want {
                problems.push(format!("{name}: \"{first}\" has {want} lines but is laid out on {}", ink.lines.len()));
            }
            let (w, h) = (layer.transform.width, layer.transform.height);
            for r in &ink.lines {
                if r.x < EDGE || r.y < EDGE || r.x + r.w > w - EDGE || r.y + r.h > h - EDGE {
                    problems.push(format!("{name}: \"{first}\" is cut off at the edge of its box ({r:?} in {w}×{h})"));
                }
            }
            inks.insert(layer.id.clone(), ink);
        }
        for cut in text_cut_issues_ink(&project, &inks) {
            problems.push(format!("{name}: text {} sits on a cut", cut.layer_id));
        }
    }
    if problems.is_empty() {
        println!("{} projects checked, no problems", files.len());
        return Ok(());
    }
    Err(format!("{} problems\n{}", problems.len(), problems.join("\n")).into())
}
