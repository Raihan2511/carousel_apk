//! Seam Safe for faces (Phase 3, Slice F): which photos have a face on a cut,
//! and the smallest change that clears it. Pure maths, shared with the preview
//! through `carousel-wasm`; `detect` finds the faces.
//!
//! A fix keeps the layout where it can: the photo slides inside its box, then
//! zooms a little to make room for that, and only a photo that fits on one
//! slide may move as a whole.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::crop::{pan_crop, zoom_crop};
use crate::geometry::{
    CUT_EPS, Cut, CutKind, Rect, SnapAxis, layer_local_to_world, layer_world_bounds, world_bounds_of, world_size,
};
use crate::model::{AssetId, CropRect, Layer, LayerKind, Project};

/// A face, as fractions of the oriented original. May poke out of `0..=1`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct FaceBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// What clears a layer's faces: the new crop, and a move of its centre (world px).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceFix {
    pub crop: CropRect,
    pub dx: f64,
    pub dy: f64,
}

/// A photo with a face on a seam. `fix` is `None` when nothing small helps.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceCuts {
    pub layer_id: String,
    pub cuts: Vec<Cut>,
    pub fix: Option<FaceFix>,
}

/// A new crop for one layer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerCrop {
    pub layer_id: String,
    pub crop: CropRect,
}

/// Smaller faces (fraction of the slide's width) are people in the background.
const MIN_FACE: f64 = 0.05;
/// So are faces under this fraction of the photo's largest one.
const MIN_OF_LARGEST: f64 = 0.35;
/// A face showing less than this much of itself does not read as one.
const MIN_VISIBLE: f64 = 0.5;
/// A seam may touch this much of a face's side (fraction of its width).
const TOUCH: f64 = 0.04;
/// Room a fix leaves beside the face (fraction of its width), tried in order:
/// the detector's box stops at the skin, so the hair needs the first; the
/// second at least saves the face where people stand close together.
const ROOMS: [f64; 2] = [0.35, 0.1];
/// How far a fix may zoom in, tried in order.
const ZOOMS: [f64; 4] = [1.0, 1.1, 1.2, 1.35];
/// Room kept around faces when a photo is first framed (fractions of the
/// face): hair above, a little beside and below.
const HEADROOM: (f64, f64, f64) = (0.4, 0.2, 0.2);
/// A photo blurred or faded beyond this is a backdrop.
const BACKDROP_BLUR: f32 = 0.004;
const BACKDROP_OPACITY: f32 = 0.4;

type Faces = HashMap<AssetId, Vec<FaceBox>>;

/// Visible photos with a face on a seam, bottom first.
pub fn face_cut_issues(project: &Project, faces: &Faces) -> Vec<FaceCuts> {
    let seams = seams(project);
    let mut out = Vec::new();
    for (i, layer) in project.layers.iter().enumerate() {
        let Some(photo) = Photo::of(project, layer, faces) else { continue };
        let shown = photo.shown(&photo.crop);
        let above = &project.layers[i + 1..];
        // A face under another photo is not seen, so nothing of it is cut.
        let main: Vec<usize> = (0..shown.len()).filter(|&f| shown[f].main && !covered(above, &shown[f].world)).collect();
        let cuts: Vec<Cut> = seams
            .iter()
            .filter(|&&s| main.iter().any(|&f| crosses(&shown[f].world, s, -TOUCH)))
            .map(|&pos| Cut { kind: CutKind::Seam, axis: SnapAxis::X, pos })
            .collect();
        if cuts.is_empty() {
            continue;
        }
        let fix = photo
            .slide_inside(&main, &seams)
            .map(|crop| FaceFix { crop, dx: 0.0, dy: 0.0 })
            .or_else(|| photo.move_whole(project, &main, &seams));
        out.push(FaceCuts { layer_id: layer.id.clone(), cuts, fix });
    }
    out
}

/// Better crops for photos just placed by a layout: heads inside the box, and
/// off the seams where sliding the photo inside its box can do it. Boxes never
/// move. Only the layers that change are returned.
pub fn frame_faces(project: &Project, faces: &Faces) -> Vec<LayerCrop> {
    let seams = seams(project);
    let mut out = Vec::new();
    for layer in &project.layers {
        let Some(mut photo) = Photo::of(project, layer, faces) else { continue };
        let before = photo.crop;
        photo.crop = photo.with_heads_inside();
        let shown = photo.shown(&photo.crop);
        let main: Vec<usize> = (0..shown.len()).filter(|&f| shown[f].main).collect();
        let near = main.iter().any(|&f| seams.iter().any(|&s| crosses(&shown[f].world, s, ROOMS[0])));
        if near && let Some(crop) = photo.slide_inside(&main, &seams) {
            photo.crop = crop;
        }
        if photo.crop != before {
            out.push(LayerCrop { layer_id: layer.id.clone(), crop: photo.crop });
        }
    }
    out
}

/// The x of every line between two slides.
fn seams(p: &Project) -> Vec<f64> {
    let w = f64::from(p.aspect.slide_size().0);
    (1..p.slide_count).map(|i| f64::from(i) * w).collect()
}

/// Is `seam` inside `face` widened on both sides by `room` (of its width)?
fn crosses(face: &Rect, seam: f64, room: f64) -> bool {
    let room = face.w * room - CUT_EPS;
    face.x - room < seam && face.x + face.w + room > seam
}

/// Is the middle of `face` under an opaque photo in `above`?
fn covered(above: &[Layer], face: &Rect) -> bool {
    let (x, y) = (face.x + face.w / 2.0, face.y + face.h / 2.0);
    above.iter().any(|l| {
        let opaque = matches!(l.kind, LayerKind::Image { .. }) && !l.hidden && l.opacity >= 0.95;
        opaque
            && layer_local_to_world(&l.transform).invert().is_some_and(|m| {
                let (u, v) = m.apply(x, y);
                (0.0..=l.transform.width.abs()).contains(&u) && (0.0..=l.transform.height.abs()).contains(&v)
            })
    })
}

/// One face through a crop.
struct Shown {
    /// The part inside the box, world px (axis-aligned bounds).
    world: Rect,
    /// How much of the face is inside the box, 0..=1.
    visible: f64,
    /// Big enough to matter, and enough of it shows.
    main: bool,
}

struct Photo<'a> {
    layer: &'a Layer,
    src: (u32, u32),
    crop: CropRect,
    faces: &'a [FaceBox],
    slide_w: f64,
}

impl<'a> Photo<'a> {
    /// `None`: not a visible photo with faces, or only a backdrop.
    fn of(project: &Project, layer: &'a Layer, faces: &'a Faces) -> Option<Self> {
        let LayerKind::Image { asset, src_width, src_height, crop, adjust } = &layer.kind else { return None };
        let backdrop = layer.opacity < BACKDROP_OPACITY || adjust.is_some_and(|a| a.blur > BACKDROP_BLUR);
        let faces = faces.get(asset).filter(|f| !f.is_empty())?;
        let t = &layer.transform;
        if layer.hidden || backdrop || !(t.width > 0.0 && t.height > 0.0 && crop.w > 0.0 && crop.h > 0.0) {
            return None;
        }
        let slide_w = f64::from(project.aspect.slide_size().0);
        Some(Photo { layer, src: (*src_width, *src_height), crop: *crop, faces, slide_w })
    }

    /// Every face through `crop`, in the order of `faces`.
    fn shown(&self, crop: &CropRect) -> Vec<Shown> {
        let t = &self.layer.transform;
        let m = layer_local_to_world(t);
        let (kx, ky) = (t.width / crop.w, t.height / crop.h);
        let largest = self.faces.iter().map(|f| f.w).fold(0.0, f64::max);
        self.faces
            .iter()
            .map(|f| {
                let (x0, y0) = ((f.x - crop.x) * kx, (f.y - crop.y) * ky);
                let (x1, y1) = (x0 + f.w * kx, y0 + f.h * ky);
                let (cx0, cy0) = (x0.clamp(0.0, t.width), y0.clamp(0.0, t.height));
                let (cx1, cy1) = (x1.clamp(0.0, t.width), y1.clamp(0.0, t.height));
                let part = Rect { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 };
                let visible = (part.w * part.h) / ((x1 - x0) * (y1 - y0)).max(1e-9);
                let big = f.w * kx >= MIN_FACE * self.slide_w && f.w >= MIN_OF_LARGEST * largest;
                Shown { world: world_bounds_of(&m, &part), visible, main: big && visible >= MIN_VISIBLE }
            })
            .collect()
    }

    fn pan(&self, crop: &CropRect, dx: f64) -> CropRect {
        let t = &self.layer.transform;
        pan_crop(crop, t.width, t.height, self.src.0, self.src.1, dx, 0.0)
    }

    /// The crop nearest to today's that has every face of `main` off the
    /// seams, without cutting any of them at the edge of the box.
    fn slide_inside(&self, main: &[usize], seams: &[f64]) -> Option<CropRect> {
        let t = &self.layer.transform;
        // World x per local x.
        let along = t.rotation_deg.to_radians().cos() * if t.flip_x { -1.0 } else { 1.0 };
        if along.abs() < 0.5 {
            return None;
        }
        let before = self.shown(&self.crop);
        for room in ROOMS {
            for zoom in ZOOMS {
                let base = if zoom == 1.0 {
                    self.crop
                } else {
                    let (w, h) = (t.width, t.height);
                    zoom_crop(&self.crop, w, h, self.src.0, self.src.1, zoom, w / 2.0, h / 2.0)
                };
                let faces = self.shown(&base);
                let clear = |crop: &CropRect| {
                    let now = self.shown(crop);
                    main.iter().all(|&f| {
                        now[f].visible >= before[f].visible.min(0.98) - 1e-6
                            && !seams.iter().any(|&s| crosses(&now[f].world, s, room))
                    })
                };
                let found = shifts(main.iter().map(|&f| &faces[f].world), seams, room)
                    .into_iter()
                    .map(|dx| self.pan(&base, dx / along))
                    .find(clear);
                if found.is_some() {
                    return found;
                }
            }
        }
        None
    }

    /// Move the whole photo, if it fits on a slide and stays on the canvas.
    fn move_whole(&self, project: &Project, main: &[usize], seams: &[f64]) -> Option<FaceFix> {
        let b = layer_world_bounds(&self.layer.transform);
        if b.w > self.slide_w {
            return None;
        }
        let world_w = f64::from(world_size(project).0);
        let faces = self.shown(&self.crop);
        let clear = |dx: f64, room: f64| {
            let stays = b.x + dx >= b.x.min(0.0) && b.x + b.w + dx <= (b.x + b.w).max(world_w);
            let moved = |f: usize| Rect { x: faces[f].world.x + dx, ..faces[f].world };
            stays && !main.iter().any(|&f| seams.iter().any(|&s| crosses(&moved(f), s, room)))
        };
        ROOMS
            .into_iter()
            .find_map(|room| {
                shifts(main.iter().map(|&f| &faces[f].world), seams, room).into_iter().find(|&dx| clear(dx, room))
            })
            .map(|dx| FaceFix { crop: self.crop, dx, dy: 0.0 })
    }

    /// The crop panned the least so the main faces are inside, with some room.
    /// If they do not all fit, the largest goes first and the rest as they can.
    fn with_heads_inside(&self) -> CropRect {
        let largest = self.faces.iter().map(|f| f.w).fold(0.0, f64::max);
        let mut main: Vec<&FaceBox> = self.faces.iter().filter(|f| f.w >= MIN_OF_LARGEST * largest).collect();
        main.sort_by(|a, b| (b.w * b.h).total_cmp(&(a.w * a.h)));
        let (above, beside, below) = HEADROOM;
        let mut c = self.crop;
        let spans = |f: &FaceBox| {
            let x = (f.x - beside * f.w, f.x + (1.0 + beside) * f.w);
            let y = (f.y - above * f.h, f.y + (1.0 + below) * f.h);
            let inside = |(a, b): (f64, f64)| (a.clamp(0.0, 1.0), b.clamp(0.0, 1.0));
            (inside(x), inside(y))
        };
        c.x = fit_spans(c.x, c.w, main.iter().map(|f| spans(f).0));
        c.y = fit_spans(c.y, c.h, main.iter().map(|f| spans(f).1));
        c
    }
}

/// Moves that put one of `faces` just clear of a seam, smallest first.
fn shifts<'a>(faces: impl Iterator<Item = &'a Rect>, seams: &[f64], room: f64) -> Vec<f64> {
    let mut out: Vec<f64> = faces
        .flat_map(|f| {
            // A hair more than `crosses` asks for.
            let room = f.w * (room + 0.01) + CUT_EPS;
            seams.iter().flat_map(move |s| [s - room - (f.x + f.w), s + room - f.x])
        })
        .collect();
    out.push(0.0);
    out.sort_by(|a, b| a.abs().total_cmp(&b.abs()));
    out
}

/// `[start, start + len]` moved the least to hold the spans, in order, as long
/// as they fit together; the result stays inside `0..=1`.
fn fit_spans(start: f64, len: f64, spans: impl Iterator<Item = (f64, f64)>) -> f64 {
    let mut hold: Option<(f64, f64)> = None;
    for (a, b) in spans {
        let (lo, hi) = hold.map_or((a, b), |(lo, hi)| (lo.min(a), hi.max(b)));
        if hi - lo <= len {
            hold = Some((lo, hi));
        } else if hold.is_none() {
            // Bigger than the box: its middle.
            let mid = (a + b) / 2.0;
            hold = Some((mid - len / 2.0, mid + len / 2.0));
        }
    }
    let Some((lo, hi)) = hold else { return start };
    let moved = if lo < start { lo } else if hi > start + len { hi - len } else { start };
    moved.clamp(0.0, (1.0 - len).max(0.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Aspect, BlendMode, ImageAdjust, Rgba8, SCHEMA_VERSION, Transform};

    const ID: &str = "a1";

    /// A 2000×1000 photo in the box, showing all it can.
    fn photo(id: &str, cx: f64, w: f64, h: f64) -> Layer {
        Layer {
            id: id.into(),
            kind: LayerKind::Image {
                asset: AssetId(ID.into()),
                src_width: 2000,
                src_height: 1000,
                crop: crate::crop::cover_crop(2000, 1000, w, h),
                adjust: None,
            },
            transform: Transform { cx, cy: 675.0, width: w, height: h, rotation_deg: 0.0, flip_x: false, flip_y: false },
            opacity: 1.0,
            blend: BlendMode::Normal,
            mask: None,
            locked: false,
            hidden: false,
            frame: None,
        }
    }

    /// 4:5 × 3: seams at 1080 and 2160.
    fn project(layers: Vec<Layer>) -> Project {
        Project {
            schema_version: SCHEMA_VERSION,
            id: "p".into(),
            name: "p".into(),
            aspect: Aspect::Portrait4x5,
            slide_count: 3,
            background: Rgba8 { r: 255, g: 255, b: 255, a: 255 },
            layers,
        }
    }

    fn at(boxes: &[(f64, f64, f64, f64)]) -> Faces {
        let faces = boxes.iter().map(|&(x, y, w, h)| FaceBox { x, y, w, h }).collect();
        HashMap::from([(AssetId(ID.into()), faces)])
    }

    fn apply(p: &Project, id: &str, fix: &FaceFix) -> Project {
        let mut p = p.clone();
        let l = p.layers.iter_mut().find(|l| l.id == id).unwrap();
        l.transform.cx += fix.dx;
        let LayerKind::Image { crop, .. } = &mut l.kind else { panic!() };
        *crop = fix.crop;
        p
    }

    #[test]
    fn a_face_on_a_seam_is_found_and_the_photo_slides_in_its_box() {
        // Square box across the first seam: the photo has room to slide sideways.
        let p = project(vec![photo("a", 1080.0, 800.0, 800.0)]);
        let faces = at(&[(0.45, 0.3, 0.1, 0.25)]);
        let issues = face_cut_issues(&p, &faces);
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].cuts, vec![Cut { kind: CutKind::Seam, axis: SnapAxis::X, pos: 1080.0 }]);
        let fix = issues[0].fix.unwrap();
        assert_eq!((fix.dx, fix.dy), (0.0, 0.0), "the box stays");
        let LayerKind::Image { crop, .. } = &p.layers[0].kind else { panic!() };
        assert!((fix.crop.w - crop.w).abs() < 1e-9, "no zoom needed");
        assert!(face_cut_issues(&apply(&p, "a", &fix), &faces).is_empty());
    }

    #[test]
    fn a_photo_with_no_room_to_slide_zooms_a_little() {
        // The box has the photo's own shape, across both seams.
        let p = project(vec![photo("a", 1620.0, 2600.0, 1300.0)]);
        let faces = at(&[(0.27, 0.35, 0.08, 0.16)]);
        let issues = face_cut_issues(&p, &faces);
        let fix = issues[0].fix.unwrap();
        assert_eq!(fix.dx, 0.0);
        assert!(fix.crop.w < 1.0 && fix.crop.w > 1.0 / 1.36, "{:?}", fix.crop);
        assert!(face_cut_issues(&apply(&p, "a", &fix), &faces).is_empty());
    }

    #[test]
    fn a_close_up_moves_as_a_whole_or_has_no_fix() {
        // The face nearly fills a small photo: sliding it would cut it off.
        let faces = at(&[(0.1, 0.05, 0.8, 0.9)]);
        let small = project(vec![photo("a", 1000.0, 800.0, 400.0)]);
        let fix = face_cut_issues(&small, &faces)[0].fix.unwrap();
        assert!(fix.dx < 0.0, "{fix:?}");
        assert!(face_cut_issues(&apply(&small, "a", &fix), &faces).is_empty());
        // Wider than a slide: it cannot go anywhere.
        let wide = project(vec![photo("a", 1080.0, 2000.0, 1000.0)]);
        assert_eq!(face_cut_issues(&wide, &faces)[0].fix, None);
    }

    #[test]
    fn flipped_and_turned_photos_are_fixed_too() {
        let faces = at(&[(0.4, 0.3, 0.1, 0.25)]);
        for (flip_x, deg) in [(true, 0.0), (false, 12.0), (true, -9.0)] {
            let mut a = photo("a", 1080.0, 800.0, 800.0);
            a.transform.flip_x = flip_x;
            a.transform.rotation_deg = deg;
            // Put the face on the seam.
            let p = project(vec![a]);
            let f = &faces[&AssetId(ID.into())];
            let shown = Photo::of(&p, &p.layers[0], &faces).unwrap().shown(&crate::crop::cover_crop(2000, 1000, 800.0, 800.0));
            assert_eq!(f.len(), 1);
            let mut p = p.clone();
            p.layers[0].transform.cx += 1080.0 - (shown[0].world.x + shown[0].world.w / 2.0);
            let issues = face_cut_issues(&p, &faces);
            assert_eq!(issues.len(), 1, "flip {flip_x} turn {deg}");
            let fix = issues[0].fix.unwrap();
            assert!(face_cut_issues(&apply(&p, "a", &fix), &faces).is_empty(), "flip {flip_x} turn {deg}");
        }
    }

    #[test]
    fn every_face_of_a_group_ends_up_clear() {
        let p = project(vec![photo("a", 1080.0, 1600.0, 1000.0)]);
        let faces = at(&[(0.3, 0.3, 0.08, 0.2), (0.44, 0.3, 0.08, 0.2), (0.62, 0.3, 0.08, 0.2)]);
        let fix = face_cut_issues(&p, &faces)[0].fix.unwrap();
        assert!(face_cut_issues(&apply(&p, "a", &fix), &faces).is_empty());
    }

    #[test]
    fn hair_gets_room_where_the_photo_allows_it() {
        let p = project(vec![photo("a", 1080.0, 1600.0, 1000.0)]);
        let world = |faces: &Faces, crop: &CropRect| -> Vec<Rect> {
            Photo::of(&p, &p.layers[0], faces).unwrap().shown(crop).into_iter().map(|s| s.world).collect()
        };
        let apart = at(&[(0.3, 0.3, 0.08, 0.2), (0.47, 0.3, 0.08, 0.2)]);
        let fix = face_cut_issues(&p, &apart)[0].fix.unwrap();
        assert!(world(&apart, &fix.crop).iter().all(|f| !crosses(f, 1080.0, 0.35)));
        // Too close together for that at either side of the seam: the faces still come first.
        let close = at(&[(0.02, 0.3, 0.2, 0.4), (0.26, 0.3, 0.2, 0.4), (0.5, 0.3, 0.2, 0.4), (0.74, 0.3, 0.2, 0.4)]);
        if let Some(fix) = face_cut_issues(&p, &close).first().and_then(|i| i.fix) {
            assert!(world(&close, &fix.crop).iter().all(|f| !crosses(f, 1080.0, 0.0)));
        }
    }

    #[test]
    fn what_nobody_would_miss_is_not_reported() {
        let on_seam = at(&[(0.45, 0.3, 0.1, 0.25)]);
        let plain = photo("a", 1080.0, 800.0, 800.0);
        let with = |change: fn(&mut Layer)| {
            let mut l = plain.clone();
            change(&mut l);
            project(vec![l])
        };
        assert!(face_cut_issues(&with(|l| l.hidden = true), &on_seam).is_empty());
        assert!(face_cut_issues(&with(|l| l.opacity = 0.2), &on_seam).is_empty());
        let blurred = with(|l| {
            let LayerKind::Image { adjust, .. } = &mut l.kind else { panic!() };
            *adjust = Some(ImageAdjust { filter: None, amount: 1.0, blur: 0.03 });
        });
        assert!(face_cut_issues(&blurred, &on_seam).is_empty(), "backdrop");
        let mut lid = photo("b", 1080.0, 300.0, 700.0);
        let covered = project(vec![plain.clone(), lid.clone()]);
        assert!(face_cut_issues(&covered, &on_seam).iter().all(|i| i.layer_id != "a"), "under another photo");
        lid.opacity = 0.5;
        assert!(face_cut_issues(&project(vec![plain.clone(), lid]), &on_seam).iter().any(|i| i.layer_id == "a"));
        // Someone small behind a large face, and a face with only an ear on the line.
        let p = project(vec![plain]);
        assert!(face_cut_issues(&p, &at(&[(0.3, 0.2, 0.15, 0.3), (0.49, 0.3, 0.03, 0.06)])).is_empty());
        assert!(face_cut_issues(&p, &at(&[(0.4985, 0.3, 0.1, 0.25)])).is_empty());
        assert!(face_cut_issues(&p, &at(&[])).is_empty());
    }

    #[test]
    fn framing_brings_heads_inside_and_off_the_seam() {
        // A tall box shows the middle of the photo; the face is at its left.
        let p = project(vec![photo("a", 500.0, 400.0, 800.0)]);
        let faces = at(&[(0.1, 0.02, 0.1, 0.25)]);
        let crops = frame_faces(&p, &faces);
        assert_eq!(crops.len(), 1);
        let c = crops[0].crop;
        assert!(c.x <= 0.1 && c.x + c.w >= 0.2, "{c:?}");
        assert!(c.x >= 0.0 && c.y >= 0.0 && c.x + c.w <= 1.0 && c.y + c.h <= 1.0);
        let LayerKind::Image { crop, .. } = &p.layers[0].kind else { panic!() };
        assert_eq!((c.w, c.h), (crop.w, crop.h), "only slides");

        let across = project(vec![photo("a", 1080.0, 800.0, 800.0)]);
        let on_seam = at(&[(0.45, 0.3, 0.1, 0.25)]);
        let crop = frame_faces(&across, &on_seam)[0].crop;
        let done = apply(&across, "a", &FaceFix { crop, dx: 0.0, dy: 0.0 });
        assert!(face_cut_issues(&done, &on_seam).is_empty());

        // Already fine: nothing changes.
        let fine = project(vec![photo("a", 500.0, 800.0, 800.0)]);
        assert!(frame_faces(&fine, &on_seam).is_empty());
    }
}
