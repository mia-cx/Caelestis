//! The band a card lays over its art: a chip at the bottom left naming the place and the
//! moment, in the page's night colours (apps/timelapse/DESIGN.md): `surface-glass` with a 1 px
//! `border` edge and 8 px corners, the throbber's 3×3 mark, the title in `text` and a second
//! line in `muted`. Text is a 1-bit pixel font scaled up whole, like the export's stamp, so it
//! stays crisp over pixel art and reads at thumbnail size.

use crate::glyphs::{CELL, GLYPHS};

/// What the band says: a title (the place) and a line under it (the moment and the site).
pub struct Band<'a> {
    pub title: &'a str,
    pub line: &'a str,
}

/// DESIGN.md's night roles.
const SURFACE: [u8; 3] = [0x1b, 0x1c, 0x20];
/// `surface-glass`: the surface 5% transparent over the map.
const GLASS: f32 = 0.95;
const BORDER: [u8; 3] = [0x2c, 0x2e, 0x34];
const TEXT: [u8; 3] = [0xe4, 0xe4, 0xe7];
const MUTED: [u8; 3] = [0x8b, 0x8d, 0x94];
/// The throbber's ring clockwise from the top left (src/lib/Throbber.svelte): Wplace palette
/// colours, red through pink, around a `border` centre.
const MARK: [[u8; 3]; 9] = [
    [0xed, 0x1c, 0x24],
    [0xff, 0x7f, 0x27],
    [0xf6, 0xaa, 0x09],
    [0xec, 0x1f, 0x80],
    BORDER,
    [0x0e, 0xb9, 0x68],
    [0x6b, 0x50, 0xf6],
    [0x40, 0x93, 0xe4],
    [0x10, 0xae, 0xa6],
];

/// Image pixels from the card's edges to the chip, and from the chip's edges to its content.
const MARGIN: u32 = 24;
const PAD: [u32; 2] = [20, 16];
const RADIUS: f32 = 8.0;
/// Font pixels to image pixels: the title's, falling back to the smaller for a long one, and
/// the line's.
const TITLE_SCALES: [u32; 2] = [3, 2];
const LINE_SCALE: u32 = 2;
/// Image pixels between the title and the line, and between the mark and the text.
const LEADING: u32 = 8;
const GUTTER: u32 = 20;
/// The mark's cells and gaps, in mark units, as the throbber's: 4 and 1.
const MARK_CELL: u32 = 4;
const MARK_GAP: u32 = 1;

/// The glyph drawn for `c`: its rows, or `?`'s for a character the font lacks.
fn glyph(c: char) -> &'static [u16; CELL[1] as usize] {
    let find = |c| GLYPHS.binary_search_by_key(&c, |&(k, _)| k).ok().map(|i| &GLYPHS[i].1);
    find(c).or_else(|| find('?')).expect("the font has `?`")
}

/// `text` cut with an ellipsis to at most `chars` characters.
fn fit(text: &str, chars: usize) -> String {
    if text.chars().count() <= chars {
        return text.to_owned();
    }
    let mut cut: String = text.chars().take(chars.saturating_sub(1)).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

/// An RGB image to draw on.
pub struct Canvas<'a> {
    pub rgb: &'a mut [u8],
    pub size: [u32; 2],
}

impl Canvas<'_> {
    /// Lay `colour` over pixel `(x, y)` covering `alpha` of it, blended in sRGB as a browser
    /// composites.
    fn blend(&mut self, x: u32, y: u32, colour: [u8; 3], alpha: f32) {
        if x >= self.size[0] || y >= self.size[1] || alpha <= 0.0 {
            return;
        }
        let at = ((y * self.size[0] + x) * 3) as usize;
        for (under, over) in self.rgb[at..at + 3].iter_mut().zip(colour) {
            *under = (f32::from(*under) * (1.0 - alpha) + f32::from(over) * alpha).round() as u8;
        }
    }

    fn fill(&mut self, [x, y]: [u32; 2], [w, h]: [u32; 2], colour: [u8; 3]) {
        for y in y..y + h {
            for x in x..x + w {
                self.blend(x, y, colour, 1.0);
            }
        }
    }

    /// `text` with its top left at `at`, each font pixel `scale` image pixels a side.
    fn text(&mut self, text: &str, [x0, y0]: [u32; 2], scale: u32, colour: [u8; 3]) {
        for (i, c) in text.chars().enumerate() {
            let left = x0 + i as u32 * CELL[0] * scale;
            for (row, bits) in glyph(c).iter().enumerate() {
                for column in 0..CELL[0] {
                    if bits >> (CELL[0] - 1 - column) & 1 == 1 {
                        self.fill([left + column * scale, y0 + row as u32 * scale], [scale, scale], colour);
                    }
                }
            }
        }
    }

    /// A rounded `surface-glass` rectangle with a 1 px `border` edge, anti-aliased.
    fn chip(&mut self, [x0, y0]: [u32; 2], [w, h]: [u32; 2]) {
        let half = [w as f32 / 2.0, h as f32 / 2.0];
        let centre = [x0 as f32 + half[0], y0 as f32 + half[1]];
        for y in y0..y0 + h {
            for x in x0..x0 + w {
                // Signed distance from the pixel's centre to the rounded rectangle's edge.
                let d = [x as f32 + 0.5 - centre[0], y as f32 + 0.5 - centre[1]];
                let q = [0, 1].map(|i| d[i].abs() - half[i] + RADIUS);
                let outside = q[0].max(0.0).hypot(q[1].max(0.0));
                let sdf = outside + q[0].max(q[1]).min(0.0) - RADIUS;
                let outer = (0.5 - sdf).clamp(0.0, 1.0);
                let inner = (0.5 - (sdf + 1.0)).clamp(0.0, 1.0);
                let ring = outer - inner;
                let at = ((y * self.size[0] + x) * 3) as usize;
                for c in 0..3 {
                    let under = f32::from(self.rgb[at + c]);
                    let mixed = under * (1.0 - ring - inner * GLASS)
                        + f32::from(BORDER[c]) * ring
                        + f32::from(SURFACE[c]) * inner * GLASS;
                    self.rgb[at + c] = mixed.round().clamp(0.0, 255.0) as u8;
                }
            }
        }
    }

    /// The throbber's ring, still, `unit` image pixels a mark unit, its top left at `at`.
    fn mark(&mut self, [x0, y0]: [u32; 2], unit: u32) {
        for (i, colour) in MARK.iter().enumerate() {
            let [cx, cy] = [i as u32 % 3, i as u32 / 3].map(|v| v * (MARK_CELL + MARK_GAP) * unit);
            self.fill([x0 + cx, y0 + cy], [MARK_CELL * unit; 2], *colour);
        }
    }

    /// `band` in its chip at the bottom left.
    pub fn band(&mut self, band: &Band) {
        let [title_h, line_h] = [TITLE_SCALES[0], LINE_SCALE].map(|s| CELL[1] * s);
        let block = title_h + LEADING + line_h;
        // The mark's side spans the text block, in whole image pixels per mark unit.
        let units = 3 * MARK_CELL + 2 * MARK_GAP;
        let unit = block / units;
        let mark = units * unit;
        let room = self.size[0] - 2 * MARGIN - 2 * PAD[0] - mark - GUTTER;
        // The title at the largest scale it fits, else cut at the smallest.
        let chars = |scale: u32| (room / (CELL[0] * scale)) as usize;
        let count = band.title.chars().count();
        let scale = TITLE_SCALES.into_iter().find(|&s| count <= chars(s)).unwrap_or(TITLE_SCALES[1]);
        let title = fit(band.title, chars(scale));
        let line = fit(band.line, chars(LINE_SCALE));
        let text_w = (title.chars().count() as u32 * scale).max(line.chars().count() as u32 * LINE_SCALE) * CELL[0];
        let size = [2 * PAD[0] + mark + GUTTER + text_w, 2 * PAD[1] + block];
        let corner = [MARGIN, self.size[1] - MARGIN - size[1]];
        self.chip(corner, size);
        let [left, top] = [corner[0] + PAD[0], corner[1] + PAD[1]];
        self.mark([left, top + (block - mark) / 2], unit);
        let text_left = left + mark + GUTTER;
        // A smaller title sits on the larger one's baseline, so the line keeps its place.
        self.text(&title, [text_left, top + title_h - CELL[1] * scale], scale, TEXT);
        self.text(&line, [text_left, top + title_h + LEADING], LINE_SCALE, MUTED);
    }

    /// `band` centred on its own: the throbber's ring, the title under it, then the line.
    pub fn emblem(&mut self, band: &Band) {
        let unit = 8;
        let side = (3 * MARK_CELL + 2 * MARK_GAP) * unit;
        let [title_h, line_h] = [TITLE_SCALES[0], LINE_SCALE].map(|s| CELL[1] * s);
        let height = side + 2 * GUTTER + title_h + LEADING + line_h;
        let top = (self.size[1] - height) / 2;
        let width = self.size[0];
        let centred = |chars: usize, scale: u32| (width - chars as u32 * CELL[0] * scale) / 2;
        self.mark([(self.size[0] - side) / 2, top], unit);
        let title_top = top + side + 2 * GUTTER;
        self.text(band.title, [centred(band.title.chars().count(), TITLE_SCALES[0]), title_top], TITLE_SCALES[0], TEXT);
        self.text(band.line, [centred(band.line.chars().count(), LINE_SCALE), title_top + title_h + LEADING], LINE_SCALE, MUTED);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A title too long for the band is cut with an ellipsis, never run off the card.
    #[test]
    fn a_long_title_is_cut_to_fit() {
        assert_eq!(fit("Berlin, Germany", 36), "Berlin, Germany");
        assert_eq!(fit("Llanfairpwllgwyngyll, United Kingdom", 12), "Llanfairpwl…");
        assert_eq!(fit("Saint Pierre, France", 7), "Saint…");
    }
}
