//! A segment's keyframe as a WebP image of the page's `PAGE × PAGE` samples.
//!
//! Level 0 stores real colours: palette index `i` is `palette[i]`, and index 0 (transparent)
//! is `[0, 0, 0, 0]`, whatever the palette says. Reading maps each pixel back to its index,
//! and a colour outside the palette is an error. RGBA samples are stored lossless, which
//! reads back byte for byte, or lossy ([`encode_lossy`]), which reads back near, clamped to
//! premultiplied colour.

use std::io::Cursor;

use anyhow::{Context, bail, ensure};
use wpa_pyramid::{PAGE, PAGE_SAMPLES, clamp_premultiplied};

use crate::vp8l;

/// The quality of lossy keyframes. Higher barely helps: lossy WebP halves colour resolution,
/// which bounds how close a mip comes back.
#[cfg(feature = "write")]
const LOSSY_QUALITY: f32 = 85.0;

/// What index 0 is stored as.
const TRANSPARENT: [u8; 4] = [0; 4];

/// Encode `state`, samples of `sample` bytes, as a lossless WebP image: libwebp, method 2.
#[cfg(feature = "write")]
pub(crate) fn encode(state: &[u8], sample: usize, palette: &[[u8; 4]]) -> anyhow::Result<Vec<u8>> {
    let colours;
    let rgba = match sample {
        4 => state,
        _ => {
            colours = to_colours(state, palette)?;
            colours.as_slice()
        }
    };
    let mut config = webp::WebPConfig::new().map_err(|()| anyhow::anyhow!("libwebp's config"))?;
    config.lossless = 1;
    config.method = 2;
    // Keep the colour of transparent pixels, so samples read back byte for byte.
    config.exact = 1;
    let image = webp::Encoder::from_rgba(rgba, PAGE, PAGE)
        .encode_advanced(&config)
        .map_err(|error| anyhow::anyhow!("libwebp failed to encode a keyframe: {error:?}"))?;
    Ok(image.to_vec())
}

/// Encode RGBA samples as a lossy WebP image, alpha lossless: libwebp, method 2. On busy
/// level 1–4 pages method 2 took 56 ms a keyframe for 35% of the lossless size, method 4
/// 95 ms for 34%; every upload re-encodes each changed open mip segment, so speed wins.
#[cfg(feature = "write")]
pub(crate) fn encode_lossy(rgba: &[u8]) -> anyhow::Result<Vec<u8>> {
    lossy_webp(rgba, LOSSY_QUALITY, 100)
}

/// Short-lived map previews can trade some colour and coverage precision for a
/// faster first image. The recording always keeps its original alpha.
#[cfg(feature = "write")]
pub(crate) fn preview(rgba: &[u8]) -> anyhow::Result<Vec<u8>> {
    lossy_webp(rgba, 40.0, 40)
}

#[cfg(feature = "write")]
fn lossy_webp(rgba: &[u8], quality: f32, alpha_quality: i32) -> anyhow::Result<Vec<u8>> {
    let mut config = webp::WebPConfig::new().map_err(|()| anyhow::anyhow!("libwebp's config"))?;
    config.quality = quality;
    config.method = 2;
    config.alpha_quality = alpha_quality;
    let image = webp::Encoder::from_rgba(rgba, PAGE, PAGE)
        .encode_advanced(&config)
        .map_err(|error| anyhow::anyhow!("libwebp failed to encode a keyframe: {error:?}"))?;
    Ok(image.to_vec())
}

/// Whether a keyframe was written by [`encode_lossy`], from its header alone; an error for
/// anything but one still `PAGE × PAGE` image, so a keyframe another decoder reads has the
/// shape [`decode_general`] would accept.
pub(crate) fn is_lossy(bytes: &[u8]) -> anyhow::Result<bool> {
    Ok(open(bytes)?.is_lossy())
}

/// The keyframe's header read by image-webp, checked to be one still `PAGE × PAGE` image.
fn open(bytes: &[u8]) -> anyhow::Result<image_webp::WebPDecoder<Cursor<&[u8]>>> {
    let decoder =
        image_webp::WebPDecoder::new(Cursor::new(bytes)).context("reading the keyframe")?;
    ensure!(
        decoder.dimensions() == (PAGE, PAGE) && !decoder.is_animated(),
        "the keyframe isn't one {PAGE}×{PAGE} image"
    );
    Ok(decoder)
}

/// Read a keyframe written by [`encode`] or [`encode_lossy`] back into samples of `sample`
/// bytes. Level 0's take [`vp8l::decode_indices`], falling back to [`decode_general`].
pub(crate) fn decode(
    bytes: &[u8],
    sample: usize,
    palette: &[[u8; 4]],
) -> anyhow::Result<Box<[u8]>> {
    if sample == 1
        && let Some(indices) = vp8l::decode_indices(bytes, palette)
    {
        return Ok(indices);
    }
    decode_general(bytes, sample, palette)
}

/// [`decode`] through image-webp, for any keyframe.
pub(crate) fn decode_general(
    bytes: &[u8],
    sample: usize,
    palette: &[[u8; 4]],
) -> anyhow::Result<Box<[u8]>> {
    let mut decoder = open(bytes)?;
    let channels = if decoder.has_alpha() { 4 } else { 3 };
    let mut pixels = vec![0; PAGE_SAMPLES * channels];
    decoder
        .read_image(&mut pixels)
        .context("decoding the keyframe")?;
    if sample != 4 {
        return to_indices(&pixels, channels, palette);
    }
    if channels == 3 {
        // libwebp leaves out an alpha channel that is opaque throughout.
        pixels = pixels
            .chunks_exact(3)
            .flat_map(|p| [p[0], p[1], p[2], 255])
            .collect();
    }
    if decoder.is_lossy() {
        clamp_premultiplied(&mut pixels);
    }
    Ok(pixels.into())
}

/// A lossy keyframe that another decoder read into `rgba` (straight alpha), as [`decode`]
/// keeps it: clamped to premultiplied colour.
pub(crate) fn from_lossy_rgba(mut rgba: Vec<u8>) -> anyhow::Result<Box<[u8]>> {
    ensure!(
        rgba.len() == PAGE_SAMPLES * 4,
        "the keyframe's pixels aren't one {PAGE}×{PAGE} RGBA image"
    );
    clamp_premultiplied(&mut rgba);
    Ok(rgba.into())
}

/// Palette indices → RGBA.
#[cfg(feature = "write")]
fn to_colours(indices: &[u8], palette: &[[u8; 4]]) -> anyhow::Result<Vec<u8>> {
    let mut rgba = Vec::with_capacity(indices.len() * 4);
    for &index in indices {
        let colour = match index {
            0 => TRANSPARENT,
            _ => *palette.get(usize::from(index)).with_context(|| {
                format!(
                    "sample {index} is outside the palette's {} colours",
                    palette.len()
                )
            })?,
        };
        rgba.extend(colour);
    }
    Ok(rgba)
}

/// The palette as a sorted list of colours as numbers (RGBA bytes, little-endian), to look
/// up a level-0 keyframe's colours: a million pixels a page, so faster than hashing.
pub(crate) struct Lookup(Vec<(u32, u8)>);

impl Lookup {
    pub(crate) fn new(palette: &[[u8; 4]]) -> Self {
        let mut lookup: Vec<(u32, u8)> = (1..=u8::MAX)
            .zip(palette.iter().skip(1))
            .map(|(i, &c)| (u32::from_le_bytes(c), i))
            .chain([(u32::from_le_bytes(TRANSPARENT), 0)])
            .collect();
        lookup.sort_unstable();
        Self(lookup)
    }

    /// The index of `colour`, if it is on the palette.
    pub(crate) fn index(&self, colour: u32) -> Option<u8> {
        let found = self.0.binary_search_by_key(&colour, |&(c, _)| c).ok()?;
        Some(self.0[found].1)
    }
}

/// Pixels of `channels` bytes (RGBA, or RGB when opaque throughout) → palette indices; a
/// colour not on the palette is an error.
fn to_indices(pixels: &[u8], channels: usize, palette: &[[u8; 4]]) -> anyhow::Result<Box<[u8]>> {
    let lookup = Lookup::new(palette);
    let mut indices = Vec::with_capacity(PAGE_SAMPLES);
    // Neighbouring pixels are mostly the same colour.
    let (mut last, mut index) = (u32::from_le_bytes(TRANSPARENT), 0);
    for pixel in pixels.chunks_exact(channels) {
        let alpha = if channels == 4 { pixel[3] } else { u8::MAX };
        let colour = u32::from_le_bytes([pixel[0], pixel[1], pixel[2], alpha]);
        if colour != last {
            let Some(found) = lookup.index(colour) else {
                let [r, g, b, a] = colour.to_le_bytes();
                bail!("the keyframe has rgba({r}, {g}, {b}, {a}), which isn't on the palette");
            };
            (last, index) = (colour, found);
        }
        indices.push(index);
    }
    Ok(indices.into())
}
