//! Lossless WebP files: a still, or an animation that loops for good. image-webp encodes each
//! image; an animation wraps them in the extended format's chunks (VP8X, ANIM, then an ANMF
//! per frame), as Google's container spec lays them out
//! (<https://developers.google.com/speed/webp/docs/riff_container>). A frame holds only the
//! rectangle that changed, blended over the frame before: either the rectangle's pixels, or
//! only those that changed with the rest transparent, whichever file is smaller. Changes
//! scattered across a wide view leave most of their rectangle as it was, and a transparent
//! pixel costs next to nothing, where the same pixel repeated costs as much as any other.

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

/// An animation under way: a `size` canvas whose frames each change a rectangle of it.
pub struct Animation {
    size: [u32; 2],
    /// What the frames so far leave on the canvas, as RGB rows; empty before the first.
    canvas: Vec<u8>,
    frames: Vec<u8>,
}

impl Animation {
    pub fn new(size: [u32; 2]) -> Self {
        Self { size, canvas: Vec::new(), frames: Vec::new() }
    }

    /// A frame lasting `duration` milliseconds showing `rgb`, a whole canvas of RGB rows: the
    /// first in full, each later one where it differs from the canvas. A frame that changes
    /// nothing is an error: the caller lengthens the one before instead.
    pub fn push(&mut self, rgb: &[u8], duration: u32) -> anyhow::Result<()> {
        let [x, y, w, h] = if self.canvas.is_empty() {
            [0, 0, self.size[0], self.size[1]]
        } else {
            changed(&self.canvas, rgb, self.size).context("a frame changes something")?
        };
        // Each row of the rectangle, as a range of the canvas's bytes.
        let width = self.size[0];
        let rows = || {
            (y..y + h).map(move |row| {
                let at = ((row * width + x) * 3) as usize;
                at..at + (w * 3) as usize
            })
        };
        let pixels = (w * h) as usize;
        let mut opaque = Vec::with_capacity(pixels * 3);
        rows().for_each(|at| opaque.extend_from_slice(&rgb[at]));
        let mut image = still(&opaque, [w, h])?;
        drop(opaque);
        if !self.canvas.is_empty() {
            let mut masked = Vec::with_capacity(pixels * 4);
            for at in rows() {
                for (new, old) in rgb[at.clone()].chunks_exact(3).zip(self.canvas[at].chunks_exact(3)) {
                    masked.extend_from_slice(&if new == old { [0; 4] } else { [new[0], new[1], new[2], u8::MAX] });
                }
            }
            let mut out = Vec::new();
            WebPEncoder::new(&mut out).encode(&masked, w, h, ColorType::Rgba8).context("encoding WebP")?;
            if out.len() < image.len() {
                image = out;
            }
        }
        let mut data = Vec::new();
        u24(&mut data, x / 2);
        u24(&mut data, y / 2);
        u24(&mut data, w - 1);
        u24(&mut data, h - 1);
        u24(&mut data, duration.clamp(1, MAX_DURATION));
        // Blend (bit 1 clear): opaque pixels replace those under them, transparent ones keep
        // them; don't dispose.
        data.push(0);
        data.extend_from_slice(vp8l(&image)?);
        chunk(&mut self.frames, b"ANMF", &data);
        self.canvas.clear();
        self.canvas.extend_from_slice(rgb);
        Ok(())
    }

    /// The bytes of the frames so far.
    pub fn len(&self) -> usize {
        self.frames.len()
    }

    /// The file, looping for good.
    pub fn finish(self) -> Vec<u8> {
        let mut body = b"WEBP".to_vec();
        // Animated (bit 1), with frames that may hold transparent pixels (bit 4).
        let mut vp8x = vec![0b1_0010, 0, 0, 0];
        u24(&mut vp8x, self.size[0] - 1);
        u24(&mut vp8x, self.size[1] - 1);
        chunk(&mut body, b"VP8X", &vp8x);
        // Background colour (unused: the first frame is opaque and covers the canvas) and loop
        // count, 0 for forever.
        chunk(&mut body, b"ANIM", &[0, 0, 0, 0xff, 0, 0]);
        body.extend_from_slice(&self.frames);
        let mut file = b"RIFF".to_vec();
        file.extend_from_slice(&(body.len() as u32).to_le_bytes());
        file.extend_from_slice(&body);
        file
    }
}

/// The rectangle `[x, y, width, height]` where `b` differs from `a` (RGB rows of a `size`
/// image), its corner moved to even coordinates as an animation's frames need; `None` where
/// nothing does.
fn changed(a: &[u8], b: &[u8], size: [u32; 2]) -> Option<[u32; 4]> {
    let row = (size[0] * 3) as usize;
    let rows: Vec<usize> = (0..size[1] as usize).filter(|&y| a[y * row..(y + 1) * row] != b[y * row..(y + 1) * row]).collect();
    let (&top, &bottom) = (rows.first()?, rows.last()?);
    let column_differs = |x: usize| (top..=bottom).any(|y| a[y * row + x * 3..y * row + x * 3 + 3] != b[y * row + x * 3..y * row + x * 3 + 3]);
    let left = (0..size[0] as usize).find(|&x| column_differs(x))?;
    let right = (0..size[0] as usize).rev().find(|&x| column_differs(x))?;
    let [x, y] = [left as u32 & !1, top as u32 & !1];
    Some([x, y, right as u32 + 1 - x, bottom as u32 + 1 - y])
}
