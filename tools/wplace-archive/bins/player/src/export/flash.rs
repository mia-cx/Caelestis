//! Flashing what changes in an animation: a sample turns white on the frame it changes, then
//! fades to its new colour over [`frames`], fast at first. An erased one fades to nothing.

use super::stamp;

/// The most a coarse sample's colour, as far as it covers the canvas, may move without
/// flashing. The mips' keyframes are lossy, so where a page's next segment begins its samples
/// shift with nothing painted.
const COARSE_NOISE: u8 = 32;
/// The most a coarse sample's coverage may move without flashing: a sixteenth of the sample.
const COARSE_COVER: u8 = 16;

/// How strongly white covers a sample that isn't opaque for a hard flash to show there.
const HARD: u8 = 128;

/// How many frames a flash takes at `fps`: half a second.
pub fn frames(fps: u32) -> u32 {
    fps.div_ceil(2)
}

pub struct Flash {
    lasts: u8,
    /// Whether only changes past [`COARSE_NOISE`] or [`COARSE_COVER`] flash.
    coarse: bool,
    /// Where the art isn't opaque, show the flash whole and then not at all.
    hard: bool,
    /// The samples of the frame before, straight RGBA, and how many frames each one's flash
    /// has left.
    before: Vec<u8>,
    left: Vec<u8>,
    /// How strongly white covers a sample with each number of frames left, in the frame painted
    /// last.
    cover: Vec<u8>,
}

impl Flash {
    /// Flashes over frames of `samples` at `level`, `fps` a second. `hard` keeps them from
    /// adding translucent pixels: a GIF can't hold them, and an APNG or WebP rewrites whole areas
    /// for them.
    pub fn new(samples: usize, level: u8, fps: u32, hard: bool) -> Self {
        Self {
            lasts: frames(fps).min(u8::MAX.into()) as u8,
            coarse: level > 0,
            hard,
            before: vec![0; samples * 4],
            left: vec![0; samples],
            cover: vec![u8::MAX; frames(fps) as usize + 1],
        }
    }

    /// Take the next frame's art: age every flash and, unless this frame `begins` the art,
    /// start one where it changed.
    pub fn next(&mut self, art: &[u8], begins: bool) {
        let samples = art.chunks_exact(4).zip(self.before.chunks_exact(4));
        for ((now, before), left) in samples.zip(&mut self.left) {
            *left = if starts(self.coarse, before, now) && !begins { self.lasts } else { left.saturating_sub(1) };
        }
        self.before.copy_from_slice(art);
    }

    /// Whether a sample going from `before` to `now` flashes.
    pub fn starts(&self, before: &[u8], now: &[u8]) -> bool {
        starts(self.coarse, before, now)
    }

    /// How many frames a flash takes, from the one its sample changes on.
    pub fn lasts(&self) -> u8 {
        self.lasts
    }

    /// How many frames after it changes a sample that isn't opaque stays white, where fades take
    /// `shades` steps; none when it fades instead.
    pub fn hides(&self, shades: usize) -> u8 {
        let white = self.white(shades);
        let hidden = |&after: &u8| self.hard && white[usize::from(self.lasts - after)] >= HARD;
        (0..self.lasts).take_while(hidden).count() as u8
    }

    /// Carry on from a frame of `art` whose flashes each have `left` frames to go.
    pub fn resume(&mut self, art: &[u8], left: &[u8]) {
        self.before.copy_from_slice(art);
        self.left.copy_from_slice(left);
        self.cover.fill(u8::MAX);
    }

    /// The shades between white and its colour each fading sample may take for a frame to hold
    /// at most `colours` colours, given its palette `indices`.
    pub fn shades(&self, indices: &[u8], colours: usize) -> usize {
        let (mut used, mut fading) = ([false; 256], [false; 256]);
        for (&i, &left) in indices.iter().zip(&self.left) {
            used[usize::from(i)] = true;
            fading[usize::from(i)] |= left > 0;
        }
        let count = |of: [bool; 256]| of.into_iter().filter(|&on| on).count();
        (colours.saturating_sub(count(used)) / count(fading).max(1)).max(1)
    }

    /// Lay the flashes over the art, each fade in at most `shades` steps.
    pub fn paint(&mut self, art: &mut [u8], shades: usize) {
        // On another number of shades than the last frame's, a fade must not brighten again.
        let white = self.white(shades);
        for left in 1..usize::from(self.lasts) {
            let most = white[left].min(self.cover[left + 1]);
            self.cover[left] = white.iter().copied().rfind(|&shade| shade <= most).unwrap_or(0);
        }
        for (pixel, &left) in art.chunks_exact_mut(4).zip(&self.left) {
            if left > 0 {
                let under = [pixel[0], pixel[1], pixel[2], pixel[3]];
                let cover = match self.cover[usize::from(left)] {
                    white if self.hard && under[3] < 255 => if white < HARD { 0 } else { 255 },
                    white => white,
                };
                pixel.copy_from_slice(&stamp::blend(under, [255, 255, 255, cover]));
            }
        }
    }

    /// How strongly white covers a sample with each number of frames left.
    fn white(&self, shades: usize) -> Vec<u8> {
        let lasts = usize::from(self.lasts);
        let between = lasts.saturating_sub(1).max(1);
        let shades = shades.min(between);
        (0..=lasts)
            .map(|left| {
                let step = if left == lasts { 1.0 } else {
                    (left * shades).div_ceil(between) as f32 * between as f32 / (shades * lasts) as f32
                };
                (step.powi(3) * 255.0).round() as u8
            })
            .collect()
    }
}

/// Whether a sample (straight RGBA) going from `before` to `now` flashes.
fn starts(coarse: bool, before: &[u8], now: &[u8]) -> bool {
    if coarse { shows(now, before) } else { now != before }
}

/// Whether coarse samples `a` and `b` (straight RGBA) differ enough to see.
fn shows(a: &[u8], b: &[u8]) -> bool {
    let covered = |s: &[u8], c: usize| (u16::from(s[c]) * u16::from(s[3]) / 255) as u8;
    a[3].abs_diff(b[3]) > COARSE_COVER
        || (0..3).any(|c| covered(a, c).abs_diff(covered(b, c)) > COARSE_NOISE)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: [u8; 4] = [200, 0, 0, 255];
    const CLEAR: [u8; 4] = [0; 4];

    /// Three samples at 10 fps, a flash lasting five frames: one stays, one is painted and one
    /// is erased.
    #[test]
    fn a_changed_sample_turns_white_and_fades_to_its_colour() {
        let mut flash = Flash::new(3, 0, 10, false);
        let mut frame = |art: [[u8; 4]; 3], begins| {
            flash.next(art.as_flattened(), begins);
            let mut out = art;
            flash.paint(out.as_flattened_mut(), usize::MAX);
            out
        };
        let (old, new) = ([RED, CLEAR, RED], [RED, RED, CLEAR]);
        assert_eq!(frame(old, true), old);
        assert_eq!(frame(new, false), [RED, [255; 4], [255; 4]]);
        let mut last = [255; 4];
        for _ in 0..4 {
            let [kept, painted, erased] = frame(new, false);
            assert_eq!(kept, RED);
            assert!(painted[1] < last[1] && painted[1] > 0 && painted[3] == 255);
            assert!(erased[3] < last[3] && erased[3] > 0);
            last = [255, painted[1], painted[1], erased[3]];
        }
        assert_eq!(frame(new, false), new);
    }

    /// With every colour of a full palette fading at every age at once, a frame still fits the
    /// colours it is given, and the finished colours stay exact.
    #[test]
    fn a_fade_takes_fewer_shades_when_colours_run_short() {
        let palette: Vec<[u8; 4]> = (0..64).map(|i| [i * 4, 255 - i * 4, i, 255]).collect();
        let mut flash = Flash::new(64 * 15, 0, 30, true);
        // Row k changes at frame k + 1.
        let art = |k: usize| -> (Vec<u8>, Vec<u8>) {
            let indices: Vec<u8> = (0..64 * 15).map(|i| ((i % 64 + usize::from(i / 64 < k)) % 64) as u8).collect();
            let rgba = indices.iter().flat_map(|&i| palette[usize::from(i)]).collect();
            (indices, rgba)
        };
        flash.next(&art(0).1, true);
        for k in 1..=15 {
            let (indices, mut rgba) = art(k);
            flash.next(&rgba, false);
            flash.paint(&mut rgba, flash.shades(&indices, 254));
            let mut colours: Vec<_> = rgba.chunks_exact(4).collect();
            colours.sort_unstable();
            colours.dedup();
            assert!(colours.len() <= 255, "{} colours at frame {k}", colours.len());
        }
    }

    /// A fade keeps darkening whichever numbers of shades its frames get.
    #[test]
    fn a_fade_never_brightens_as_its_shades_change() {
        let mut flash = Flash::new(1, 0, 30, true);
        flash.next(&RED, true);
        let mut last = u8::MAX;
        for shades in [14, 14, 3, 14, 5, 14, 4, 1, 14, 2, 3, 14, 6, 14, 14] {
            let mut art = [0, 0, 0, 255];
            flash.next(&art, false);
            flash.paint(&mut art, shades);
            assert!(art[0] <= last, "{} after {last}", art[0]);
            last = art[0];
        }
    }

    /// At 1:8, a lossy keyframe's error and one pixel in an empty 8 × 8 block stay quiet; a new
    /// colour and a line across an empty block flash.
    #[test]
    fn a_coarse_level_flashes_only_what_shows() {
        let mut flash = Flash::new(4, 3, 30, false);
        let grey = [100, 100, 100, 255];
        flash.next([grey, CLEAR, grey, CLEAR].as_flattened(), true);
        let quiet = [[100 + COARSE_NOISE, 100, 100, 255], [255, 255, 255, 4]];
        let mut art = [quiet[0], quiet[1], [100, 200, 100, 255], [0, 0, 0, 32]];
        flash.next(art.as_flattened(), false);
        flash.paint(art.as_flattened_mut(), usize::MAX);
        assert_eq!(art, [quiet[0], quiet[1], [255; 4], [255; 4]]);
    }
}
