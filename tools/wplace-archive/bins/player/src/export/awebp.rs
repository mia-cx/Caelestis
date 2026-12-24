//! An animated WebP's bytes, laid out as Google's container spec has them
//! (<https://developers.google.com/speed/webp/docs/riff_container>): VP8X and ANIM chunks, then
//! an ANMF chunk per frame holding a lossless image.
//!
//! webp-rust encodes the images: image-webp, which writes the stills, has no backward
//! references, so dithered art takes it three times the bytes.

use anyhow::{Context, ensure};
use webp_rust::{ImageBuffer, LosslessEncodingConfig, encode_lossless_with_config};

use super::plan::Rect;

/// webp-rust's levels. The usual one saves 8% over the quickest for a tenth more time; the
/// tight one saves another 4 to 17% and takes about four times as long.
const EFFORT: LosslessEncodingConfig = LosslessEncodingConfig { z_level: 1 };
const TIGHT: LosslessEncodingConfig = LosslessEncodingConfig { z_level: 3 };
/// The longest a frame lasts, in milliseconds: 24 bits.
pub const MAX_DELAY: u32 = (1 << 24) - 1;

/// The file's start, for `size` pixels, looping for good when it `loops` or else playing once.
pub fn header([width, height]: [u32; 2], loops: bool) -> Vec<u8> {
    let mut file = b"RIFF\0\0\0\0WEBP".to_vec();
    // Animated (bit 1), with transparency (bit 4).
    let mut vp8x = vec![0b1_0010, 0, 0, 0];
    vp8x.extend(u24(width - 1));
    vp8x.extend(u24(height - 1));
    chunk(&mut file, b"VP8X", &[&vp8x]);
    // A transparent background, then how often it plays: 0 is forever.
    chunk(&mut file, b"ANIM", &[&[0; 4], &[u8::from(!loops), 0]]);
    file
}

/// Append a frame of `rgba`, the pixels of `rect` (its corner on even coordinates), lasting
/// `delay` milliseconds. It is drawn over what shows when `over`, else replaces it.
pub fn frame(
    file: &mut Vec<u8>,
    rect: Rect,
    rgba: Vec<u8>,
    delay: u32,
    over: bool,
    tight: bool,
) -> anyhow::Result<()> {
    let image = ImageBuffer { width: rect.width() as usize, height: rect.height() as usize, rgba };
    let still = encode_lossless_with_config(&image, if tight { &TIGHT } else { &EFFORT }, None).map_err(|error| anyhow::anyhow!("encoding WebP: {error}"))?;
    // RIFF, its size and WEBP, then the one image chunk.
    let image = still.get(12..).context("a WebP file too short")?;
    ensure!(image.starts_with(b"VP8L"), "a lossless WebP holds a VP8L chunk first");
    let mut head = Vec::with_capacity(16);
    for value in [rect.x[0] / 2, rect.y[0] / 2, rect.width() - 1, rect.height() - 1, delay.min(MAX_DELAY)] {
        head.extend(u24(value));
    }
    // Bit 1 replaces rather than blends; bit 0 clear keeps the frame for the next.
    head.push(if over { 0 } else { 0b10 });
    chunk(file, b"ANMF", &[&head, image]);
    Ok(())
}

/// Write the finished file's size into its header.
pub fn finish(file: &mut [u8]) {
    let size = (file.len() - 8) as u32;
    file[4..8].copy_from_slice(&size.to_le_bytes());
}

fn u24(value: u32) -> [u8; 3] {
    let [a, b, c, _] = value.to_le_bytes();
    [a, b, c]
}

fn chunk(file: &mut Vec<u8>, name: &[u8; 4], parts: &[&[u8]]) {
    let len: usize = parts.iter().map(|part| part.len()).sum();
    file.extend(name);
    file.extend((len as u32).to_le_bytes());
    parts.iter().for_each(|part| file.extend(*part));
    if len % 2 == 1 {
        file.push(0);
    }
}
