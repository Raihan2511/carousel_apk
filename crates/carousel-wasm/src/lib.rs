//! LANE B. JSON-in/JSON-out wasm bindings over carousel_core::geometry (and,
//! from Slice C, the other non-engine modules: layout, crop, frame and the
//! sticker and filter catalogues) so the Konva preview uses exactly the
//! export's transforms.
//!
//! Every export is pure delegation: parse the model JSON, call the core, hand
//! the result back. No geometry is computed here. Matrices come back as
//! `Float64Array [a, b, c, d, e, f]` (canvas `transform()` order); structured
//! results (rects, path commands) come back as JSON strings in the core's serde
//! shape, which `src/core/types.ts` mirrors.

use std::collections::HashMap;

use carousel_core::faces::{self, FaceBox};
use carousel_core::model::{Aspect, AssetId, CropRect, Frame, Mask, Project, TextInk, Transform};
use carousel_core::{adjust, crop, frame, geometry, layout, stickers};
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

// ---- Slice C (Phase 2): collage kit ------------------------------------------

/// Seam Safe on ink (P10), as JSON `LayerCuts[]`. `ink_json` is
/// `Record<layerId, TextInk>` (`{lines: Rect[]}` in local box px); a text layer
/// missing from it is checked on its box.
#[wasm_bindgen]
pub fn text_cut_issues_ink(project_json: &str, ink_json: &str) -> Result<String, JsError> {
    let p: Project = parse("project", project_json).map_err(js)?;
    let ink: HashMap<String, TextInk> = parse("ink", ink_json).map_err(js)?;
    to_json(&geometry::text_cut_issues_ink(&p, &ink)).map_err(js)
}

/// Seam Safe for faces (Phase 3), as JSON `FaceCuts[]`. `faces_json` is
/// `Record<assetId, FaceBox[]>`; a photo missing from it is not checked.
#[wasm_bindgen]
pub fn face_cut_issues(project_json: &str, faces_json: &str) -> Result<String, JsError> {
    let p: Project = parse("project", project_json).map_err(js)?;
    let f: HashMap<AssetId, Vec<FaceBox>> = parse("faces", faces_json).map_err(js)?;
    to_json(&faces::face_cut_issues(&p, &f)).map_err(js)
}

/// Better crops for photos a layout just placed, as JSON `LayerCrop[]`.
#[wasm_bindgen]
pub fn frame_faces(project_json: &str, faces_json: &str) -> Result<String, JsError> {
    let p: Project = parse("project", project_json).map_err(js)?;
    let f: HashMap<AssetId, Vec<FaceBox>> = parse("faces", faces_json).map_err(js)?;
    to_json(&faces::frame_faces(&p, &f)).map_err(js)
}

/// A frame's paths on a `w × h` box (P2), as JSON `FrameGeometry`
/// `{clip: PathCmd[] | null, paper: PathCmd[]}`. `mask_json` may be `null`.
#[wasm_bindgen]
pub fn frame_geometry(frame_json: &str, mask_json: &str, w: f64, h: f64) -> Result<String, JsError> {
    let f: Frame = parse("frame", frame_json).map_err(js)?;
    let m: Option<Mask> = parse("mask", mask_json).map_err(js)?;
    to_json(&frame::frame_geometry(&f, m.as_ref(), w, h)).map_err(js)
}

/// The centred crop that makes the photo cover the box (P8), as JSON `CropRect`.
#[wasm_bindgen]
pub fn cover_crop(src_w: u32, src_h: u32, box_w: f64, box_h: f64) -> Result<String, JsError> {
    to_json(&crop::cover_crop(src_w, src_h, box_w, box_h)).map_err(js)
}

/// `crop` after dragging the photo `(dx, dy)` local px (+dx: the photo moves
/// right), as JSON `CropRect`.
#[wasm_bindgen]
pub fn pan_crop(
    crop_json: &str,
    box_w: f64,
    box_h: f64,
    src_w: u32,
    src_h: u32,
    dx: f64,
    dy: f64,
) -> Result<String, JsError> {
    let c: CropRect = parse("crop", crop_json).map_err(js)?;
    to_json(&crop::pan_crop(&c, box_w, box_h, src_w, src_h, dx, dy)).map_err(js)
}

/// `crop` after zooming the photo by `k` about local point `(fx, fy)`, as JSON
/// `CropRect`.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen]
pub fn zoom_crop(
    crop_json: &str,
    box_w: f64,
    box_h: f64,
    src_w: u32,
    src_h: u32,
    k: f64,
    fx: f64,
    fy: f64,
) -> Result<String, JsError> {
    let c: CropRect = parse("crop", crop_json).map_err(js)?;
    to_json(&crop::zoom_crop(&c, box_w, box_h, src_w, src_h, k, fx, fy)).map_err(js)
}

/// Every collage template (P7), as JSON `LayoutInfo[]`.
#[wasm_bindgen]
pub fn list_layouts() -> Result<String, JsError> {
    to_json(&layout::list_layouts()).map_err(js)
}

/// World rects of layout `id`'s cells from slide `start_slide`, as JSON
/// `Rect[]`. Throws for an unknown id or a span past the last slide.
#[wasm_bindgen]
pub fn layout_cells(
    aspect: &str,
    slide_count: u32,
    id: &str,
    start_slide: u32,
    gap: f64,
    margin: f64,
) -> Result<String, JsError> {
    let aspect = parse_aspect(aspect).map_err(js)?;
    let cells = layout::layout_cells(aspect, slide_count, id, start_slide, gap, margin)
        .map_err(|e| js(e.to_string()))?;
    to_json(&cells).map_err(js)
}

/// The sticker catalogue (P6), as JSON `StickerInfo[]`.
#[wasm_bindgen]
pub fn list_stickers() -> Result<String, JsError> {
    to_json(&stickers::CATALOG).map_err(js)
}

/// The preset filters (P3), as JSON `FilterInfo[]`.
#[wasm_bindgen]
pub fn list_filters() -> Result<String, JsError> {
    to_json(&adjust::FILTERS).map_err(js)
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

    #[test]
    fn the_sample_has_every_phase2_kind_mask_and_field() {
        let v: serde_json::Value = serde_json::from_str(SAMPLE).unwrap();
        let layers = v["layers"].as_array().unwrap();
        let kinds: Vec<&str> = layers.iter().map(|l| l["kind"]["type"].as_str().unwrap()).collect();
        for kind in ["image", "text", "shape", "sticker", "fill"] {
            assert!(kinds.contains(&kind), "no {kind} layer in the sample");
        }
        let masks: Vec<&str> = layers.iter().filter_map(|l| l["mask"]["type"].as_str()).collect();
        for mask in ["rect", "roundedRect", "ellipse", "path", "arch", "blob"] {
            assert!(masks.contains(&mask), "no {mask} mask in the sample");
        }
        assert!(layers.iter().any(|l| l["frame"].is_object()), "no frame in the sample");
        assert!(layers.iter().any(|l| l["kind"]["adjust"].is_object()), "no adjust in the sample");
    }

    #[test]
    fn phase2_lists_and_ink_round_trip_in_the_ts_json_shape() {
        let filters: serde_json::Value = serde_json::from_str(&list_filters().unwrap()).unwrap();
        assert_eq!(filters.as_array().unwrap().len(), 10);
        assert_eq!(filters[0], serde_json::json!({"id": "warm", "label": "Warm"}));
        assert_eq!(filters[9], serde_json::json!({"id": "golden", "label": "Golden"}));
        let _: Vec<serde_json::Value> = serde_json::from_str(&list_stickers().unwrap()).unwrap();
        let _: Vec<serde_json::Value> = serde_json::from_str(&list_layouts().unwrap()).unwrap();

        // No ink measured: every text layer is checked on its box.
        assert_eq!(
            text_cut_issues_ink(SAMPLE, "{}").unwrap(),
            text_cut_issues(SAMPLE).unwrap()
        );
        let frame = r#"{"style":"polaroid","color":{"r":255,"g":255,"b":255,"a":255},"size":0.08}"#;
        let g: serde_json::Value =
            serde_json::from_str(&frame_geometry(frame, "null", 400.0, 300.0).unwrap()).unwrap();
        assert!(g["paper"].is_array() && (g["clip"].is_null() || g["clip"].is_array()), "{g}");
        let crop: serde_json::Value =
            serde_json::from_str(&cover_crop(4000, 3000, 300.0, 300.0).unwrap()).unwrap();
        for k in ["x", "y", "w", "h"] {
            assert!(crop[k].is_number(), "{crop}");
        }
    }

    #[test]
    fn phase2_geometry_comes_back_in_the_ts_json_shape() {
        // Layouts: ten templates; cells are {x, y, w, h}; world rects from layout_cells.
        let layouts: serde_json::Value = serde_json::from_str(&list_layouts().unwrap()).unwrap();
        assert_eq!(layouts.as_array().unwrap().len(), 10);
        assert_eq!(
            layouts[0],
            serde_json::json!({
                "id": "split2v",
                "label": "Side by side",
                "slides": 1,
                "cells": [{"x": 0.0, "y": 0.0, "w": 0.5, "h": 1.0}, {"x": 0.5, "y": 0.0, "w": 0.5, "h": 1.0}],
            })
        );
        assert_eq!(
            layout_cells("square", 3, "split2v", 1, 16.0, 16.0).unwrap(),
            r#"[{"x":1096.0,"y":16.0,"w":516.0,"h":1048.0},{"x":1628.0,"y":16.0,"w":516.0,"h":1048.0}]"#
        );

        // Crops: a 4:3 photo in a square box is cropped at the sides.
        assert_eq!(cover_crop(4000, 3000, 300.0, 300.0).unwrap(), r#"{"x":0.125,"y":0.0,"w":0.75,"h":1.0}"#);
        let crop = r#"{"x":0.125,"y":0.0,"w":0.75,"h":1.0}"#;
        assert_eq!(
            pan_crop(crop, 300.0, 300.0, 4000, 3000, 1e6, 0.0).unwrap(),
            r#"{"x":0.0,"y":0.0,"w":0.75,"h":1.0}"#
        );
        let zoomed: serde_json::Value =
            serde_json::from_str(&zoom_crop(crop, 300.0, 300.0, 4000, 3000, 2.0, 150.0, 150.0).unwrap()).unwrap();
        assert_eq!(zoomed["w"], 0.375);

        // Frames: film has a clip with holes; thin follows the mask.
        let film = r#"{"style":"film","color":{"r":0,"g":0,"b":0,"a":255},"size":0.1}"#;
        let g: serde_json::Value = serde_json::from_str(&frame_geometry(film, "null", 400.0, 300.0).unwrap()).unwrap();
        assert!(g["clip"].as_array().unwrap().len() > 5, "{g}");
        let thin = r#"{"style":"thin","color":{"r":0,"g":0,"b":0,"a":255},"size":0.1}"#;
        let g: serde_json::Value =
            serde_json::from_str(&frame_geometry(thin, r#"{"type":"arch"}"#, 400.0, 300.0).unwrap()).unwrap();
        assert!(g["clip"].is_null());
        assert_eq!(g["paper"][0], serde_json::json!({"op": "moveTo", "x": 0.0, "y": 300.0}));

        // Ink: the sample's text box crosses both seams, but a measured line at
        // its left end (world x ≈ 920) is clear of them.
        let ink = r#"{"txt-1":{"lines":[{"x":0,"y":0,"w":10,"h":10}]}}"#;
        assert_eq!(text_cut_issues_ink(SAMPLE, ink).unwrap(), "[]");
        // (The throwing paths build a JsError, which needs a wasm host:
        // geometry.test.ts covers them.)
    }
}
