//! The timestamp burned into an export: UTC as `2026-12-10 14:30`, white on a translucent
//! dark band at the bottom left. Drawn after upscaling from a 1-bit pixel font, so it keeps its
//! size at any upscale, stays crisp, and adds only two colours: an indexed export stays exact.

use eframe::egui::Color32;

use crate::theme::NIGHT;

/// What covers a pixel of the frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cover {
    Band,
    Text,
}

/// The band's colour: the night `background` role (apps/timelapse/DESIGN.md) in either theme,
/// so the white text reads, three quarters opaque.
pub const BAND: [u8; 4] = {
    const DARK: Color32 = NIGHT.background;
    [DARK.r(), DARK.g(), DARK.b(), 0xc0]
};
pub const TEXT: [u8; 4] = [0xff, 0xff, 0xff, 0xff];

/// Glyph cells are 5 × 7 font pixels; each font pixel is this many image pixels a side, so the
/// text is 14 px tall: readable on a 512 px export, small on a large one.
const SCALE: u32 = 2;
const GLYPH: [u32; 2] = [5, 7];
/// Font pixels between glyphs, and around the text inside the band.
const GAP: u32 = 1;
const PAD: u32 = 3;

/// The 5 × 7 glyph for `c`, a row per byte, the low 5 bits left to right; blank for anything
/// but a digit, `-` or `:`.
fn glyph(c: char) -> [u8; 7] {
    match c {
        '0' => [
            0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110,
        ],
        '1' => [
            0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110,
        ],
        '2' => [
            0b01110, 0b10001, 0b00001, 0b00010, 0b00100, 0b01000, 0b11111,
        ],
        '3' => [
            0b11111, 0b00010, 0b00100, 0b00010, 0b00001, 0b10001, 0b01110,
        ],
        '4' => [
            0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010,
        ],
        '5' => [
            0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110,
        ],
        '6' => [
            0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110,
        ],
        '7' => [
            0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000,
        ],
        '8' => [
            0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110,
        ],
        '9' => [
            0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100,
        ],
        '-' => [0, 0, 0, 0b11111, 0, 0, 0],
        ':' => [0, 0b01100, 0b01100, 0, 0b01100, 0b01100, 0],
        _ => [0; 7],
    }
}

/// `ms` (Unix milliseconds) as the stamp shows it.
pub fn text(ms: u64) -> String {
    chrono::DateTime::from_timestamp_millis(ms as i64)
        .map_or_else(String::new, |t| t.format("%Y-%m-%d %H:%M").to_string())
}

/// Calls `cover` with each pixel of a `width` × `height` image that the stamp of `text` covers,
/// as `x`, `y` and what covers it; clipped to the image.
pub fn draw(text: &str, [width, height]: [u32; 2], mut cover: impl FnMut(u32, u32, Cover)) {
    let chars = text.chars().count() as u32;
    let band = [
        (2 * PAD + chars * (GLYPH[0] + GAP) - GAP) * SCALE,
        (2 * PAD + GLYPH[1]) * SCALE,
    ];
    let top = height.saturating_sub(band[1]);
    for y in top..height {
        for x in 0..band[0].min(width) {
            // Font pixel within the band, then within the glyph it falls in.
            let [fx, fy] = [x / SCALE, (y - top) / SCALE];
            let lit = fx >= PAD && fy >= PAD && fy < PAD + GLYPH[1] && {
                let (i, gx) = ((fx - PAD) / (GLYPH[0] + GAP), (fx - PAD) % (GLYPH[0] + GAP));
                let row = text
                    .chars()
                    .nth(i as usize)
                    .map_or(0, |c| glyph(c)[(fy - PAD) as usize]);
                gx < GLYPH[0] && (row >> (GLYPH[0] - 1 - gx)) & 1 == 1
            };
            cover(x, y, if lit { Cover::Text } else { Cover::Band });
        }
    }
}

/// `under` (straight RGBA) with `over` (straight RGBA) laid on top.
pub fn blend(under: [u8; 4], over: [u8; 4]) -> [u8; 4] {
    let (a, b) = (u32::from(over[3]), u32::from(under[3]));
    let alpha = a * 255 + b * (255 - a);
    if alpha == 0 {
        return [0; 4];
    }
    let channel = |c: usize| {
        ((u32::from(over[c]) * a * 255 + u32::from(under[c]) * b * (255 - a) + alpha / 2) / alpha)
            as u8
    };
    [
        channel(0),
        channel(1),
        channel(2),
        ((alpha + 127) / 255) as u8,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The stamp reads its moment in UTC, lies flush with the bottom left corner, and draws the
    /// glyphs' pixels as text over a band around them.
    #[test]
    fn the_stamp_sits_bottom_left_and_spells_its_moment() {
        // 2026-12-10 14:30:59 UTC: the stamp shows the minute.
        let t = 1_796_913_059_000;
        assert_eq!(text(t), "2026-12-10 14:30");
        let mut covered = std::collections::HashMap::new();
        draw("1", [100, 100], |x, y, cover| {
            covered.insert((x, y), cover);
        });
        // One glyph and the padding: (3 + 5 + 3) × 2 by (3 + 7 + 3) × 2.
        assert_eq!(covered.len(), 22 * 26);
        assert!(
            covered
                .keys()
                .all(|&(x, y)| x < 22 && (74..100).contains(&y))
        );
        // The top of the 1's stem is font pixel (2, 0) of the glyph: band pixel (5, 3).
        assert_eq!(covered[&(10, 74 + 6)], Cover::Text);
        assert_eq!(covered[&(0, 74)], Cover::Band);
        // Clipped to a smaller image.
        let mut count = 0;
        draw("2026-12-10 14:30", [8, 4], |_, _, _| count += 1);
        assert_eq!(count, 32);
    }

    #[test]
    fn blending_lays_colour_over() {
        assert_eq!(blend([0; 4], BAND), BAND);
        assert_eq!(blend([255, 0, 0, 255], [0, 0, 0, 255]), [0, 0, 0, 255]);
        assert_eq!(blend([200, 100, 0, 255], [0, 0, 0, 128]), [100, 50, 0, 255]);
    }
}
