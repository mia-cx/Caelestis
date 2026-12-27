//! The source strip beneath the full HD view, drawn once per replay.

use tiny_skia::{Color, FillRule, Paint, PathBuilder, Pixmap, Transform};

use crate::{SIZE, Theme, Themed, shrunk};

// Match the credits in apps/museum/src/lib/basemap.ts.
const CANVAS: &str = "Canvas from wplace.live";
const STREETS: &str = " · OpenFreeMap © OpenMapTiles Data from OpenStreetMap";
/// FalseType, Mia's pixel font (SIL OFL 1.1, bins/player/assets/FalseType-OFL.txt): twelve
/// font pixels to the em, and from its descender to its ascender.
const FALSETYPE: &[u8] = include_bytes!("../../../bins/player/assets/FalseType.ttf");
const FONT_PIXELS_PER_EM: u32 = 12;
/// Card pixels a font pixel: a card shown at a quarter of its width still reads.
const FONT_SCALE: u32 = 3;
/// Font pixels around the text inside the credit banner.
const PAD: [u32; 2] = [6, 2];
/// The credit banner's rows: one line of FalseType and its padding.
pub(crate) const CREDIT_HEIGHT: u32 = (FONT_PIXELS_PER_EM + 2 * PAD[1]) * FONT_SCALE;
/// The credit banner as the archive's export draws it (apps/museum/DESIGN.md):
/// `muted` on `surface-glass`, here opaque.
const SURFACE: Themed<[u8; 3]> = Themed { day: [0xfb, 0xfb, 0xfc], night: [0x1b, 0x1c, 0x20] };
const MUTED: Themed<[u8; 3]> = Themed { day: [0x5f, 0x62, 0x6a], night: [0x8b, 0x8d, 0x94] };

/// Fill the strip below the artwork of a card `shrink` times smaller than [`SIZE`], naming only
/// the layers actually rendered.
pub(crate) fn draw(rgb: &mut [u8], street: bool, theme: Theme, shrink: u32) {
    let (surface, muted) = (SURFACE.of(theme), MUTED.of(theme));
    let face = ttf_parser::Face::parse(FALSETYPE, 0).expect("FalseType is a font");
    let units = f32::from(face.units_per_em()) / FONT_PIXELS_PER_EM as f32;
    let ascender = (f32::from(face.ascender()) / units).round() as u32;
    let mut glyphs = Outline {
        builder: PathBuilder::new(),
        at: [(PAD[0] * FONT_SCALE) as f32, ((PAD[1] + ascender) * FONT_SCALE) as f32],
        scale: FONT_SCALE as f32 / units,
    };
    let map = if street { STREETS } else { "" };
    for c in CANVAS.chars().chain(map.chars()) {
        let glyph = face.glyph_index(c).unwrap_or_default();
        face.outline_glyph(glyph, &mut glyphs);
        glyphs.at[0] += f32::from(face.glyph_hor_advance(glyph).unwrap_or_default()) * glyphs.scale;
    }
    let mut pixmap = Pixmap::new(SIZE[0], CREDIT_HEIGHT).expect("the banner has pixels");
    pixmap.fill(Color::from_rgba8(surface[0], surface[1], surface[2], 255));
    if let Some(path) = glyphs.builder.finish() {
        let mut paint = Paint::default();
        paint.set_color_rgba8(muted[0], muted[1], muted[2], 255);
        // A pixel font at a whole scale: every edge on a pixel, nothing to smooth.
        paint.anti_alias = false;
        pixmap.fill_path(&path, &paint, FillRule::Winding, Transform::identity(), None);
    }
    let banner: Vec<u8> = pixmap.data().chunks_exact(4).flat_map(|pixel| [pixel[0], pixel[1], pixel[2]]).collect();
    let banner = shrunk(&banner, SIZE[0], shrink);
    let map = rgb.len() - banner.len();
    rgb[map..].copy_from_slice(&banner);
}

/// Glyph outlines into one path: font units up from the baseline at `at`, in pixels down.
struct Outline {
    builder: PathBuilder,
    at: [f32; 2],
    scale: f32,
}

impl Outline {
    fn point(&self, x: f32, y: f32) -> (f32, f32) {
        (self.at[0] + x * self.scale, self.at[1] - y * self.scale)
    }
}

impl ttf_parser::OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.point(x, y);
        self.builder.move_to(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let (x, y) = self.point(x, y);
        self.builder.line_to(x, y);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let ((x1, y1), (x, y)) = (self.point(x1, y1), self.point(x, y));
        self.builder.quad_to(x1, y1, x, y);
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let ((x1, y1), (x2, y2), (x, y)) = (self.point(x1, y1), self.point(x2, y2), self.point(x, y));
        self.builder.cubic_to(x1, y1, x2, y2, x, y);
    }
    fn close(&mut self) {
        self.builder.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The credit fills the last rows of a frame, in `muted` on `surface-glass`, and only those;
    /// its text fits inside the banner's padding; burning it twice changes nothing.
    #[test]
    fn the_credit_is_a_banner_along_the_bottom() {
        let width = SIZE[0] as usize;
        let rows = SIZE[1] as usize + CREDIT_HEIGHT as usize;
        let mut frame = vec![7u8; width * rows * 3];
        draw(&mut frame, true, Theme::Night, 1);
        let banner_start = (rows - CREDIT_HEIGHT as usize) * width * 3;
        assert!(frame[..banner_start].iter().all(|&v| v == 7), "the art above stays");
        let pixel = |x: usize, y: usize| -> [u8; 3] {
            let at = banner_start + (y * width + x) * 3;
            frame[at..at + 3].try_into().unwrap()
        };
        let mut text = 0;
        for y in 0..CREDIT_HEIGHT as usize {
            for x in 0..width {
                match pixel(x, y) {
                    [0x8b, 0x8d, 0x94] => text += 1,
                    [0x1b, 0x1c, 0x20] => {}
                    other => panic!("{other:?} at {x}, {y}"),
                }
            }
        }
        assert!(text > 1000, "the credit's text shows");
        let padded = |x: usize, y: usize| pixel(x, y) == [0x1b, 0x1c, 0x20];
        assert!((0..width).all(|x| padded(x, 0) && padded(x, CREDIT_HEIGHT as usize - 1)), "text clear of the top and bottom");
        assert!((0..CREDIT_HEIGHT as usize).all(|y| padded(0, y) && padded(width - 1, y)), "text clear of both sides");
        let once = frame.clone();
        draw(&mut frame, true, Theme::Night, 1);
        assert_eq!(frame, once);
        draw(&mut frame, false, Theme::Night, 1);
        let ink = |frame: &[u8]| frame[banner_start..].chunks_exact(3).filter(|p| *p == MUTED.night).count();
        let canvas = ink(&frame);
        assert!(canvas > 0 && canvas < text, "the canvas credit remains without streets");
    }
}
