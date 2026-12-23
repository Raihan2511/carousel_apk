//! LANE B. JSON-in/JSON-out wasm bindings over carousel_core::geometry so the
//! Konva preview uses exactly the export's transforms.
//!
//! Every export is pure delegation: parse the model JSON, call the core, hand
//! the result back. No geometry is computed here. Matrices come back as
//! `Float64Array [a, b, c, d, e, f]` (canvas `transform()` order); structured
//! results (rects, path commands) come back as JSON strings in the core's serde
//! shape, which `src/core/types.ts` mirrors.

use carousel_core::geometry;
use carousel_core::model::{Aspect, CropRect, Mask, Project, Transform};
use serde::de::DeserializeOwned;
use wasm_bindgen::prelude::*;

fn parse<T: DeserializeOwned>(what: &str, json: &str) -> Result<T, String> {
    serde_json::from_str(json).map_err(|e| format!("{what}: {e}"))
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| e.to_string())
}

/// `aspect` is the bare serde name, e.g. `portrait4x5`.
fn parse_aspect(aspect: &str) -> Result<Aspect, String> {
    serde_json::from_value(serde_json::Value::String(aspect.to_owned()))
        .map_err(|e| format!("aspect: {e}"))
}

fn js(e: String) -> JsError {
    JsError::new(&e)
}

/// Local box → world, `[a, b, c, d, e, f]`.
#[wasm_bindgen]
pub fn layer_local_to_world(transform_json: &str) -> Result<Vec<f64>, JsError> {
    let t: Transform = parse("transform", transform_json).map_err(js)?;
    Ok(geometry::layer_local_to_world(&t).to_array().to_vec())
}

/// Pixels of the image actually drawn (`img_w × img_h`) → world, honouring crop.
#[wasm_bindgen]
pub fn image_to_world(
    transform_json: &str,
    crop_json: &str,
    img_w: u32,
    img_h: u32,
) -> Result<Vec<f64>, JsError> {
    let t: Transform = parse("transform", transform_json).map_err(js)?;
    let crop: CropRect = parse("crop", crop_json).map_err(js)?;
    Ok(geometry::image_to_world(&t, &crop, img_w, img_h)
        .to_array()
        .to_vec())
}

/// World → slide `index` pixel space.
#[wasm_bindgen]
pub fn world_to_slide(aspect: &str, index: u32) -> Result<Vec<f64>, JsError> {
    let aspect = parse_aspect(aspect).map_err(js)?;
    Ok(geometry::world_to_slide(aspect, index).to_array().to_vec())
}

/// Axis-aligned world bounds as JSON `{x, y, w, h}`.
#[wasm_bindgen]
pub fn layer_world_bounds(transform_json: &str) -> Result<String, JsError> {
    let t: Transform = parse("transform", transform_json).map_err(js)?;
    to_json(&geometry::layer_world_bounds(&t)).map_err(js)
}

/// Layer indices (bottom first) touching slide `index`.
#[wasm_bindgen]
pub fn layers_on_slide(project_json: &str, index: u32) -> Result<Vec<u32>, JsError> {
    let p: Project = parse("project", project_json).map_err(js)?;
    Ok(geometry::layers_on_slide(&p, index)
        .into_iter()
        .map(|i| i as u32)
        .collect())
}

/// Clip path of `mask` in a `w × h` local box, as JSON `PathCmd[]`.
#[wasm_bindgen]
pub fn mask_path(mask_json: &str, w: f64, h: f64) -> Result<String, JsError> {
    let m: Mask = parse("mask", mask_json).map_err(js)?;
    to_json(&geometry::mask_path(&m, w, h)).map_err(js)
}

/// `[width, height]` of the whole panorama.
#[wasm_bindgen]
pub fn world_size(project_json: &str) -> Result<Vec<u32>, JsError> {
    let p: Project = parse("project", project_json).map_err(js)?;
    let (w, h) = geometry::world_size(&p);
    Ok(vec![w, h])
}

/// `[width, height]` to decode the whole oriented original at.
#[wasm_bindgen]
pub fn required_decode_size(
    transform_json: &str,
    crop_json: &str,
    src_w: u32,
    src_h: u32,
) -> Result<Vec<u32>, JsError> {
    let t: Transform = parse("transform", transform_json).map_err(js)?;
    let crop: CropRect = parse("crop", crop_json).map_err(js)?;
    let (w, h) = geometry::required_decode_size(&t, &crop, src_w, src_h);
    Ok(vec![w, h])
}

/// World point → the layer's local box, `[x, y]`; empty if the transform is
/// degenerate. The preview's tap hit test uses this so it needs no matrix
/// maths of its own.
#[wasm_bindgen]
pub fn world_to_local(transform_json: &str, x: f64, y: f64) -> Result<Vec<f64>, JsError> {
    let t: Transform = parse("transform", transform_json).map_err(js)?;
    Ok(geometry::layer_local_to_world(&t)
        .invert()
        .map(|inv| {
            let (lx, ly) = inv.apply(x, y);
            vec![lx, ly]
        })
        .unwrap_or_default())
}

/// Move snapping as JSON `SnapResult` `{dx, dy, guides: [{axis, pos, kind}]}`;
/// `threshold` is in world pixels.
#[wasm_bindgen]
pub fn snap_move(
    aspect: &str,
    slide_count: u32,
    transform_json: &str,
    threshold: f64,
) -> Result<String, JsError> {
    let aspect = parse_aspect(aspect).map_err(js)?;
    let t: Transform = parse("transform", transform_json).map_err(js)?;
    to_json(&geometry::snap_move(aspect, slide_count, &t, threshold)).map_err(js)
}

/// `deg` snapped to the nearest k·90° within `threshold` degrees, else unchanged.
#[wasm_bindgen]
pub fn snap_rotation_deg(deg: f64, threshold: f64) -> f64 {
    geometry::snap_rotation_deg(deg, threshold)
}

/// Seam Safe check of one box as JSON `CutCheck` `{cuts: [{kind, axis, pos}], fix}`;
/// `pad` (world px) is how far inside its slide the fix keeps the box.
#[wasm_bindgen]
pub fn cut_check(
    aspect: &str,
    slide_count: u32,
    transform_json: &str,
    pad: f64,
) -> Result<String, JsError> {
    let aspect = parse_aspect(aspect).map_err(js)?;
    let t: Transform = parse("transform", transform_json).map_err(js)?;
    to_json(&geometry::cut_check(aspect, slide_count, &t, pad)).map_err(js)
}

/// Visible text layers on a cut, bottom first, as JSON `LayerCuts[]`
/// `[{layerId, cuts, fix}]`.
#[wasm_bindgen]
pub fn text_cut_issues(project_json: &str) -> Result<String, JsError> {
    let p: Project = parse("project", project_json).map_err(js)?;
    to_json(&geometry::text_cut_issues(&p)).map_err(js)
}

/// The slide-local rectangle the profile grid shows, as JSON `{x, y, w, h}`.
#[wasm_bindgen]
pub fn profile_grid_crop(aspect: &str) -> Result<String, JsError> {
    let aspect = parse_aspect(aspect).map_err(js)?;
    to_json(&geometry::profile_grid_crop(aspect)).map_err(js)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same hand-written project the TS round-trip test uses. If
    /// `src/core/types.ts` and `model.rs` disagree on a key or tag, this fails.
    const SAMPLE: &str = include_str!("../../../src/core/sample-project.json");

    #[test]
    fn ts_sample_project_round_trips_through_the_core_model() {
        let p: Project = serde_json::from_str(SAMPLE).expect("sample matches model.rs");
        let back: serde_json::Value = serde_json::to_value(&p).unwrap();
        let orig: serde_json::Value = serde_json::from_str(SAMPLE).unwrap();
        assert_eq!(back, orig);
    }

    #[test]
    fn delegates_to_core_geometry() {
        let t = r#"{"cx":500,"cy":400,"width":200,"height":100,"rotationDeg":0,"flipX":false,"flipY":false}"#;
        assert_eq!(
            layer_local_to_world(t).unwrap(),
            vec![1.0, 0.0, 0.0, 1.0, 400.0, 350.0]
        );
        assert_eq!(world_to_local(t, 400.0, 350.0).unwrap(), vec![0.0, 0.0]);
        assert_eq!(
            world_to_slide("square", 2).unwrap(),
            vec![1.0, 0.0, 0.0, 1.0, -2160.0, 0.0]
        );
        let crop = r#"{"x":0,"y":0,"w":1,"h":1}"#;
        assert_eq!(
            image_to_world(t, crop, 400, 200).unwrap(),
            vec![0.5, 0.0, 0.0, 0.5, 400.0, 350.0]
        );
        assert_eq!(
            required_decode_size(t, crop, 4000, 2000).unwrap(),
            vec![200, 100]
        );
    }

    #[test]
    fn mask_path_uses_core_tags() {
        let json = mask_path(r#"{"type":"rect"}"#, 2.0, 1.0).unwrap();
        assert!(
            json.starts_with(r#"[{"op":"moveTo","x":0.0,"y":0.0}"#),
            "{json}"
        );
        assert!(json.ends_with(r#"{"op":"close"}]"#), "{json}");
    }

    #[test]
    fn snapping_round_trips_in_the_ts_json_shape() {
        // Left edge 1084 is 4 from seam 1080; middle 720 is 3:4's slide centre.
        let t = r#"{"cx":1184,"cy":720,"width":200,"height":100,"rotationDeg":0,"flipX":false,"flipY":false}"#;
        let json = snap_move("portrait3x4", 3, t, 8.0).unwrap();
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "dx": -4.0,
                "dy": 0.0,
                "guides": [
                    {"axis": "x", "pos": 1080.0, "kind": "seam"},
                    {"axis": "y", "pos": 720.0, "kind": "slideCentre"},
                ],
            })
        );
        // Left edge 1 px inside the canvas.
        let t = r#"{"cx":101,"cy":500,"width":200,"height":100,"rotationDeg":0,"flipX":false,"flipY":false}"#;
        let json = snap_move("square", 2, t, 8.0).unwrap();
        let edge = r#"{"dx":-1.0,"dy":0.0,"guides":[{"axis":"x","pos":0.0,"kind":"canvasEdge"}]}"#;
        assert_eq!(json, edge);
        assert_eq!(snap_rotation_deg(88.0, 4.0), 90.0);
        assert_eq!(snap_rotation_deg(80.0, 4.0), 80.0);
    }

    #[test]
    fn seam_safe_round_trips_in_the_ts_json_shape() {
        // 1000..1200 across seam 1080; its centre is on slide 1.
        let t = r#"{"cx":1100,"cy":400,"width":200,"height":100,"rotationDeg":0,"flipX":false,"flipY":false}"#;
        assert_eq!(
            cut_check("portrait4x5", 3, t, 24.0).unwrap(),
            r#"{"cuts":[{"kind":"seam","axis":"x","pos":1080.0}],"fix":{"dx":104.0,"dy":0.0}}"#
        );
        // Too wide for a slide: cut, no fix.
        let wide = r#"{"cx":1100,"cy":400,"width":1100,"height":100,"rotationDeg":0,"flipX":false,"flipY":false}"#;
        let v: serde_json::Value =
            serde_json::from_str(&cut_check("portrait4x5", 3, wide, 24.0).unwrap()).unwrap();
        assert_eq!(v["fix"], serde_json::Value::Null);

        // The sample's text is 1400 wide across both seams: cut, no fix.
        let issues: serde_json::Value =
            serde_json::from_str(&text_cut_issues(SAMPLE).unwrap()).unwrap();
        assert_eq!(
            issues,
            serde_json::json!([{
                "layerId": "txt-1",
                "cuts": [
                    {"kind": "seam", "axis": "x", "pos": 1080.0},
                    {"kind": "seam", "axis": "x", "pos": 2160.0},
                ],
                "fix": null,
            }])
        );

        assert_eq!(
            profile_grid_crop("square").unwrap(),
            r#"{"x":135.0,"y":0.0,"w":810.0,"h":1080.0}"#
        );
    }
}
