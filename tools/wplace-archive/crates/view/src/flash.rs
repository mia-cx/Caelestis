//! Flashing what playback changes: a sample turns white as it changes, then fades to its new
//! colour over [`FADE`] seconds, fast at first. The player and a link's preview share which
//! changes flash and how a flash fades; an export has its own (`wpa-player`'s
//! `export/flash.rs`), over frames rather than a clock.

use std::ops::Range;

use wpa_codec::Decoder;

/// Seconds a flash takes.
pub const FADE: f64 = 0.5;
/// The most a coarse sample's colour, as far as it covers the canvas, may move without
/// flashing: the mips average many pixels, and faint changes don't show.
const COARSE_COLOUR: u8 = 32;
/// The most a coarse sample's coverage may move without flashing: a sixteenth of the sample.
const COARSE_COVER: u8 = 16;

/// How strongly white covers a sample `age` seconds after it changed, in linear light, where it
/// fades as an export's flash does in sRGB. `texel` in the player's `map.wgsl` does the same.
pub fn cover(age: f64) -> f32 {
    (1.0 - age / FADE).clamp(0.0, 1.0).powi(5) as f32
}

/// Move `decoder`'s page to how it was at `t`. Returns the byte ranges that may have changed, as
/// [`Decoder::seek`] does, and the samples whose change flashes, in order.
pub fn seek(decoder: &mut Decoder, t: u64) -> (Vec<Range<u32>>, Vec<u32>) {
    let bytes = decoder.sample_bytes();
    let mut samples = decoder.pending(t);
    let at = |i: u32| i as usize * bytes..(i as usize + 1) * bytes;
    let before: Vec<u8> = samples.iter().flat_map(|&i| &decoder.state()[at(i)]).copied().collect();
    let ranges = decoder.seek(t);
    let mut before = before.chunks_exact(bytes);
    samples.retain(|&i| shows(before.next().expect("a sample each"), &decoder.state()[at(i)]));
    (ranges, samples)
}

/// The samples that flash as a page of `bytes` a sample goes from `before` to `after`, in order:
/// what [`seek`] finds, where the page moves on to its next segment.
pub fn between(before: &[u8], after: &[u8], bytes: usize) -> Vec<u32> {
    let pairs = before.chunks_exact(bytes).zip(after.chunks_exact(bytes));
    (0..).zip(pairs).filter(|(_, (a, b))| shows(a, b)).map(|(i, _)| i).collect()
}

/// Whether a sample going from `a` to `b` flashes: any change to a palette index; to a coarse
/// sample (premultiplied, each colour channel sRGB-encoded, alpha linear), one enough to see.
fn shows(a: &[u8], b: &[u8]) -> bool {
    let (&[.., alpha_a], &[.., alpha_b]) = (a, b) else { return false };
    if a.len() == 1 {
        return a != b;
    }
    // Encoding brightens a faint sample; its coverage's square root takes that back off, near
    // enough for a threshold.
    let covered = |channel: u8, alpha: u8| (f32::from(channel) * (f32::from(alpha) / 255.0).sqrt()) as u8;
    alpha_a.abs_diff(alpha_b) > COARSE_COVER
        || (0..3).any(|c| covered(a[c], alpha_a).abs_diff(covered(b[c], alpha_b)) > COARSE_COLOUR)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// At 1:8, one white pixel in an empty 8 × 8 block and a slight change of colour stay quiet;
    /// a line across an empty block and a new colour flash. Any new palette index does.
    #[test]
    fn a_change_flashes_when_it_shows() {
        let clear = [0; 4];
        assert!(!shows(&clear, &[33, 33, 33, 4]));
        assert!(shows(&clear, &[99, 99, 99, 32]));
        assert!(!shows(&[100, 100, 100, 255], &[120, 100, 100, 255]));
        assert!(shows(&[100, 100, 100, 255], &[100, 200, 100, 255]));
        assert!(shows(&[1], &[2]));
        assert!(!shows(&[1], &[1]));
    }

    #[test]
    fn a_flash_starts_white_and_ends_clear() {
        assert_eq!(cover(0.0), 1.0);
        assert!(cover(0.1) > cover(0.2) && cover(0.2) > 0.0);
        assert_eq!(cover(FADE), 0.0);
        assert_eq!(cover(60.0), 0.0);
    }
}
