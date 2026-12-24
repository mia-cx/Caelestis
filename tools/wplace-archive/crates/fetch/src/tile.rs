//! Check that a tile body is one the timelapse encoder can read, before it is archived: the
//! encoder stops at the first revision it can't decode, so a bad body must never become one.

use std::io::Cursor;

use wpa_pyramid::TILE;

/// The largest tile body read: above any `TILE`×`TILE` 8-bit RGBA PNG, even one stored
/// uncompressed (4,001,000 bytes of scanlines).
pub const MAX_TILE_BYTES: usize = 4 << 20;

/// What the decoder may allocate beside the pixel buffer it is handed: just above one decoded
/// `TILE`×`TILE` RGBA tile (4,000,000 bytes). With colour profiles and text skipped, its own
/// needs are a row and small chunks.
const DECODER_BYTES: usize = 4 << 20;

/// Wplace's palette in Wplace's own array order, as `wpa_encode::PALETTE` holds it: index 0 is
/// transparent, the rest are opaque.
pub const PALETTE: [[u8; 4]; 64] = {
    const RGB: [u32; 63] = [
        0x000000, 0x3C3C3C, 0x787878, 0xD2D2D2, 0xFFFFFF, 0x600018, 0xED1C24, 0xFF7F27, 0xF6AA09,
        0xF9DD3B, 0xFFFABC, 0x0EB968, 0x13E67B, 0x87FF5E, 0x0C816E, 0x10AEA6, 0x13E1BE, 0x28509E,
        0x4093E4, 0x60F7F2, 0x6B50F6, 0x99B1FB, 0x780C99, 0xAA38B9, 0xE09FF9, 0xCB007A, 0xEC1F80,
        0xF38DA9, 0x684634, 0x95682A, 0xF8B277, 0xAAAAAA, 0xA50E1E, 0xFA8072, 0xE45C1A, 0xD6B594,
        0x9C8431, 0xC5AD31, 0xE8D45F, 0x4A6B3A, 0x5A944A, 0x84C573, 0x0F799F, 0xBBFAF2, 0x7DC7FF,
        0x4D31B8, 0x4A4284, 0x7A71C4, 0xB5AEF1, 0xDBA463, 0xD18051, 0xFFC5A5, 0x9B5249, 0xD18078,
        0xFAB6A4, 0x7B6352, 0x9C846B, 0x333941, 0x6D758D, 0xB3B9D1, 0x6D643F, 0x948C6B, 0xCDC59E,
    ];
    let mut palette = [[0; 4]; 64];
    let mut i = 0;
    while i < RGB.len() {
        let [_, r, g, b] = RGB[i].to_be_bytes();
        palette[i + 1] = [r, g, b, 255];
        i += 1;
    }
    palette
};

/// A decoded tile: its pixel buffer, how many bytes each pixel takes, and how to read one as
/// RGBA.
struct Pixels {
    bytes: Vec<u8>,
    samples: usize,
    rgba: fn(&[u8]) -> [u8; 4],
}

impl Pixels {
    fn colors(&self) -> impl Iterator<Item = [u8; 4]> + '_ {
        self.bytes.chunks_exact(self.samples).map(self.rgba)
    }
}

/// Decode a PNG of `TILE`×`TILE` pixels, or say why it isn't one.
fn decode(bytes: &[u8]) -> Result<Pixels, String> {
    let limits = png::Limits { bytes: DECODER_BYTES };
    let mut decoder = png::Decoder::new_with_limits(Cursor::new(bytes), limits);
    // Neither colours a pixel, and either can inflate far past the tile.
    decoder.set_ignore_iccp_chunk(true);
    decoder.set_ignore_text_chunk(true);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|error| format!("not a PNG: {error}"))?;
    let (width, height) = reader.info().size();
    if (width, height) != (TILE, TILE) {
        return Err(format!("a {width}×{height} PNG, not {TILE}×{TILE}"));
    }
    let size = reader.output_buffer_size().ok_or("PNG buffer is too large")?;
    let mut pixels = vec![0; size];
    let frame = reader.next_frame(&mut pixels).map_err(|error| format!("a broken PNG: {error}"))?;
    // The encoder's own check; png 0.18 already gives a first frame of the header's size.
    if (frame.width, frame.height) != (TILE, TILE) || frame.bit_depth != png::BitDepth::Eight {
        let (width, height, depth) = (frame.width, frame.height, frame.bit_depth as u8);
        return Err(format!("a first frame of {width}×{height} in {depth}-bit channels"));
    }
    let rgba: fn(&[u8]) -> [u8; 4] = match frame.color_type {
        png::ColorType::Rgba => |p| [p[0], p[1], p[2], p[3]],
        png::ColorType::Rgb => |p| [p[0], p[1], p[2], 255],
        png::ColorType::GrayscaleAlpha => |p| [p[0], p[0], p[0], p[1]],
        png::ColorType::Grayscale => |p| [p[0], p[0], p[0], 255],
        png::ColorType::Indexed => return Err("PNG palette didn't expand".into()),
    };
    pixels.truncate(frame.buffer_size());
    Ok(Pixels { bytes: pixels, samples: frame.color_type.samples(), rgba })
}

/// `Ok` when `bytes` is a PNG of `TILE`×`TILE` pixels, each fully transparent or exactly a
/// colour of [`PALETTE`]: what the encoder accepts. Otherwise why not. Its decoding checks are
/// the encoder's own, so a tile this passes is one the encoder reads.
pub fn check(bytes: &[u8]) -> Result<(), String> {
    let mut last = PALETTE[0];
    for color in decode(bytes)?.colors() {
        if color == last || color[3] == 0 {
            continue;
        }
        if !PALETTE.contains(&color) {
            let [r, g, b, a] = color;
            return Err(format!("rgba({r}, {g}, {b}, {a}) isn't a colour on Wplace's palette"));
        }
        last = color;
    }
    Ok(())
}

/// How many pixels differ between two bodies of one tile, `None` being an unpainted one.
pub fn changed_pixels(before: Option<&[u8]>, after: Option<&[u8]>) -> Result<u64, String> {
    /// The colour a pixel shows: every transparent one looks the same.
    fn shown(color: [u8; 4]) -> [u8; 4] {
        if color[3] == 0 { PALETTE[0] } else { color }
    }
    match (before, after) {
        (None, None) => Ok(0),
        (Some(only), None) | (None, Some(only)) => Ok(decode(only)?.colors().filter(|color| color[3] != 0).count() as u64),
        (Some(before), Some(after)) => {
            let (before, after) = (decode(before)?, decode(after)?);
            Ok(before.colors().zip(after.colors()).filter(|&(a, b)| shown(a) != shown(b)).count() as u64)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An RGBA PNG of `width`×`height` pixels, transparent but for a first pixel of `first`.
    fn rgba(width: u32, height: u32, first: [u8; 4]) -> Vec<u8> {
        let mut pixels = vec![0; (width * height * 4) as usize];
        pixels[..4].copy_from_slice(&first);
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.write_header().unwrap().write_image_data(&pixels).unwrap();
        png
    }

    /// An animated PNG whose `TILE`×`TILE` header opens on a 1×1 frame.
    fn small_first_frame() -> Vec<u8> {
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, TILE, TILE);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_animated(1, 0).unwrap();
        let mut writer = encoder.write_header().unwrap();
        writer.set_frame_dimension(1, 1).unwrap();
        writer.write_image_data(&PALETTE[7]).unwrap();
        writer.finish().unwrap();
        png
    }

    #[test]
    fn accepts_only_tiles_the_encoder_reads() {
        let red = PALETTE[7];
        let whole = rgba(TILE, TILE, red);
        let cases: [(&str, &[u8], Result<(), &str>); 7] = [
            ("an animated tile opening on a small frame", &small_first_frame(), Err("not a PNG")),
            ("a palette tile", &whole, Ok(())),
            ("transparent of any colour", &rgba(TILE, TILE, [1, 2, 3, 0]), Ok(())),
            ("an HTML page", b"<html>rate limited</html>", Err("not a PNG")),
            ("a truncated tile", &whole[..whole.len() / 2], Err("a broken PNG")),
            ("the wrong size", &rgba(1, 1, red), Err("a 1×1 PNG")),
            ("an off-palette pixel", &rgba(TILE, TILE, [1, 2, 3, 255]), Err("rgba(1, 2, 3, 255)")),
        ];
        for (case, bytes, expected) in cases {
            match (check(bytes), expected) {
                (Ok(()), Ok(())) => {}
                (Err(error), Err(start)) => assert!(error.starts_with(start), "{case}: {error}"),
                (actual, _) => panic!("{case}: {actual:?}"),
            }
        }
    }

    /// Only what a viewer would see counts as a change, erased pixels included.
    #[test]
    fn changed_pixels_are_the_ones_that_look_different() {
        let (red, clear) = (rgba(TILE, TILE, PALETTE[7]), rgba(TILE, TILE, [1, 2, 3, 0]));
        let blank = rgba(TILE, TILE, [0; 4]);
        for (before, after, expected) in [
            (Some(&red), Some(&red), 0),
            (Some(&red), Some(&clear), 1),
            (Some(&clear), Some(&blank), 0),
            (Some(&red), None, 1),
            (None, Some(&red), 1),
            (None, None, 0),
        ] {
            assert_eq!(changed_pixels(before.map(Vec::as_slice), after.map(Vec::as_slice)), Ok(expected));
        }
    }

    /// Capture accepts exactly the colours the encoder does.
    #[test]
    fn the_palette_is_the_encoders() {
        assert_eq!(PALETTE, wpa_encode::PALETTE);
    }
}
