//! LANE A2. EXIF orientation (all 8 cases) applied to pixels.

use std::io::Cursor;

use image::imageops;

/// EXIF orientation 1–8 from JPEG/PNG/WebP bytes; 1 when absent.
pub fn read_orientation(bytes: &[u8]) -> u16 {
    let reader = exif::Reader::new();
    let exif = match reader.read_from_container(&mut Cursor::new(bytes)) {
        Ok(exif) => exif,
        // A damaged maker note must not cost us the orientation tag.
        Err(exif::Error::PartialResult(partial)) => partial.into_inner().0,
        Err(_) => return 1,
    };
    exif.get_field(exif::Tag::Orientation, exif::In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .and_then(|v| u16::try_from(v).ok())
        .filter(|v| (1..=8).contains(v))
        .unwrap_or(1)
}

/// True when orientation `o` swaps width and height (the transposing cases 5–8).
pub fn swaps_dimensions(orientation: u16) -> bool {
    matches!(orientation, 5..=8)
}

/// Apply orientation so the result displays upright with no tag.
pub fn apply_orientation(img: image::RgbaImage, orientation: u16) -> image::RgbaImage {
    let mut img = img;
    match orientation {
        2 => imageops::flip_horizontal_in_place(&mut img),
        3 => imageops::rotate180_in_place(&mut img),
        4 => imageops::flip_vertical_in_place(&mut img),
        // Transpose: mirror about the top-left → bottom-right diagonal.
        5 => {
            img = imageops::rotate90(&img);
            imageops::flip_horizontal_in_place(&mut img);
        }
        6 => img = imageops::rotate90(&img),
        // Transverse: mirror about the top-right → bottom-left diagonal.
        7 => {
            img = imageops::rotate270(&img);
            imageops::flip_horizontal_in_place(&mut img);
        }
        8 => img = imageops::rotate270(&img),
        // 1 and anything out of range: already upright.
        _ => {}
    }
    img
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 3×2 image with distinct pixels so every mapping is observable.
    fn sample() -> image::RgbaImage {
        image::RgbaImage::from_fn(3, 2, |x, y| image::Rgba([x as u8, y as u8, 0, 255]))
    }

    fn at(img: &image::RgbaImage, x: u32, y: u32) -> (u8, u8) {
        let p = img.get_pixel(x, y);
        (p[0], p[1])
    }

    #[test]
    fn transpose_and_transverse_follow_exif_definitions() {
        // 5: stored (x, y) displays at (y, x).
        let t = apply_orientation(sample(), 5);
        assert_eq!(t.dimensions(), (2, 3));
        assert_eq!(at(&t, 1, 2), (2, 1));
        assert_eq!(at(&t, 0, 0), (0, 0));
        // 7: stored (x, y) displays at (h-1-y, w-1-x).
        let t = apply_orientation(sample(), 7);
        assert_eq!(t.dimensions(), (2, 3));
        assert_eq!(at(&t, 1, 2), (0, 0));
        assert_eq!(at(&t, 0, 0), (2, 1));
    }

    #[test]
    fn rotations_are_clockwise_for_6_and_counter_for_8() {
        // 6: stored top-left ends at top-right.
        let t = apply_orientation(sample(), 6);
        assert_eq!(at(&t, 1, 0), (0, 0));
        // 8: stored top-left ends at bottom-left.
        let t = apply_orientation(sample(), 8);
        assert_eq!(at(&t, 0, 2), (0, 0));
    }

    #[test]
    fn garbage_has_orientation_1() {
        assert_eq!(read_orientation(b"not an image"), 1);
        assert_eq!(read_orientation(&[]), 1);
    }
}
