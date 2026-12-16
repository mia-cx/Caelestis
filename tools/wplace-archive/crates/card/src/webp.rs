//! Lossless WebP files: a still, or an animation that loops for good. image-webp encodes each
//! image; an animation wraps them in the extended format's chunks (VP8X, ANIM, then an ANMF
//! per frame), as Google's container spec lays them out
//! (<https://developers.google.com/speed/webp/docs/riff_container>). A frame holds only the
//! rectangle that changed, replacing what was there.

use anyhow::{Context, ensure};
use image_webp::{ColorType, WebPEncoder};

/// The longest a frame lasts, in milliseconds: 24 bits.
const MAX_DURATION: u32 = (1 << 24) - 1;

/// `rgb` (`size` pixels) as a lossless WebP file.
pub fn still(rgb: &[u8], size: [u32; 2]) -> anyhow::Result<Vec<u8>> {
    let mut out = Vec::new();
    WebPEncoder::new(&mut out).encode(rgb, size[0], size[1], ColorType::Rgb8).context("encoding WebP")?;
    Ok(out)
}

/// The VP8L chunk of a still from [`still`], header and padding included.
fn vp8l(file: &[u8]) -> anyhow::Result<&[u8]> {
    // RIFF, its size, WEBP, then the one image chunk.
    let chunk = file.get(12..).context("a WebP file too short")?;
    ensure!(chunk.starts_with(b"VP8L"), "a still WebP holds a VP8L chunk first");
    Ok(chunk)
}

fn chunk(out: &mut Vec<u8>, name: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(name);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
}

fn u24(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes()[..3]);
}

/// An animation under way: a `size` canvas whose frames each replace a rectangle.
pub struct Animation {
    size: [u32; 2],
    frames: Vec<u8>,
}

impl Animation {
    pub fn new(size: [u32; 2]) -> Self {
        Self { size, frames: Vec::new() }
    }

    /// A frame lasting `duration` milliseconds: the pixels `rect` (`[x, y, width, height]`,
    /// `x` and `y` even) of `rgb`, a whole canvas of RGB rows, over the frame before.
    pub fn push(&mut self, rgb: &[u8], rect: [u32; 4], duration: u32) -> anyhow::Result<()> {
        let [x, y, w, h] = rect;
        ensure!(x % 2 == 0 && y % 2 == 0, "a frame's offsets are even");
        let crop: Vec<u8> = (y..y + h)
            .flat_map(|row| {
                let at = ((row * self.size[0] + x) * 3) as usize;
                rgb[at..at + (w * 3) as usize].iter().copied()
            })
            .collect();
        let image = still(&crop, [w, h])?;
        let mut data = Vec::new();
        u24(&mut data, x / 2);
        u24(&mut data, y / 2);
        u24(&mut data, w - 1);
        u24(&mut data, h - 1);
        u24(&mut data, duration.clamp(1, MAX_DURATION));
        // Don't blend (bit 1): the frame's pixels replace those under it; don't dispose.
        data.push(0b10);
        data.extend_from_slice(vp8l(&image)?);
        chunk(&mut self.frames, b"ANMF", &data);
        Ok(())
    }

    /// The bytes of the frames so far.
    pub fn len(&self) -> usize {
        self.frames.len()
    }

    /// The file, looping for good.
    pub fn finish(self) -> Vec<u8> {
        let mut body = b"WEBP".to_vec();
        let mut vp8x = vec![0b10, 0, 0, 0];
        u24(&mut vp8x, self.size[0] - 1);
        u24(&mut vp8x, self.size[1] - 1);
        chunk(&mut body, b"VP8X", &vp8x);
        // Background colour (unused: every frame is opaque) and loop count, 0 for forever.
        chunk(&mut body, b"ANIM", &[0, 0, 0, 0xff, 0, 0]);
        body.extend_from_slice(&self.frames);
        let mut file = b"RIFF".to_vec();
        file.extend_from_slice(&(body.len() as u32).to_le_bytes());
        file.extend_from_slice(&body);
        file
    }
}
