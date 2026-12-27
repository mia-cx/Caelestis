//! Lossless WebP files: a still, or an animation that loops for good. image-webp encodes each
//! image; an animation wraps them in the extended format's chunks (VP8X, ANIM, then an ANMF
//! per frame), as Google's container spec lays them out
//! (<https://developers.google.com/speed/webp/docs/riff_container>). A frame holds only the
//! rectangle that changed, blended over the frame before: either the rectangle's pixels, or
//! only those that changed with the rest transparent. Changes
//! scattered across a wide view leave most of their rectangle as it was, and a transparent
//! pixel costs next to nothing, where the same pixel repeated costs as much as any other.

use anyhow::{Context, ensure};
use image_webp::{ColorType, WebPEncoder};

/// The longest a frame lasts, in milliseconds: 24 bits.
const MAX_DURATION: u32 = (1 << 24) - 1;
/// Give viewers time to compare the start and end of a looping preview.
const FIRST_FRAME_MS: u32 = 1_000;
const LAST_FRAME_MS: u32 = 5_000;
/// An ANMF header and chunk prefix replace the still's 12-byte RIFF header.
const FRAME_OVERHEAD: usize = 8 + 16 - 12;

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
    pub canvas: Vec<u8>,
    file: Vec<u8>,
    /// The most bytes the file may take.
    max: usize,
    /// Byte offset of the last frame's duration, and its start in milliseconds.
    last: Option<(usize, u32)>,
}

impl Animation {
    pub fn new(size: [u32; 2], max: usize) -> Self {
        // Write the container in place. Copying a finished animation into another
        // buffer just to prepend its header can exhaust the Worker's memory.
        let mut file = b"RIFF\0\0\0\0WEBP".to_vec();
        // Animated (bit 1), with frames that may hold transparent pixels (bit 4).
        let mut vp8x = vec![0b1_0010, 0, 0, 0];
        u24(&mut vp8x, size[0] - 1);
        u24(&mut vp8x, size[1] - 1);
        chunk(&mut file, b"VP8X", &vp8x);
        // Opaque background and loop count 0 (forever).
        chunk(&mut file, b"ANIM", &[0, 0, 0, 0xff, 0, 0]);
        Self { size, canvas: Vec::new(), file, max, last: None }
    }

    /// Set the previous frame's duration once we know when the next change occurs.
    /// This lets us keep just one previous full HD canvas.
    fn end_at(&mut self, end: u32, minimum_ms: u32) {
        if let Some((at, start)) = self.last {
            // Only extend the encoded delay. Later samples keep their original pace.
            let minimum = if start == 0 { minimum_ms.max(FIRST_FRAME_MS) } else { minimum_ms };
            let duration = (end - start).clamp(minimum, MAX_DURATION);
            self.file[at..at + 3].copy_from_slice(&duration.to_le_bytes()[..3]);
        }
    }

    /// Bytes written so far.
    pub fn len(&self) -> usize {
        self.file.len()
    }

    /// A frame starting at `start` milliseconds, the first in full, each later one
    /// where it differs from the canvas. The caller skips unchanged frames.
    /// Returns false if the frame would take the file over budget.
    pub fn push(&mut self, rgb: &[u8], start: u32) -> anyhow::Result<bool> {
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
        let opaque = || {
            if w == width {
                let row = width as usize * 3;
                return still(&rgb[y as usize * row..(y + h) as usize * row], [w, h]);
            }
            let mut rect = Vec::with_capacity(pixels * 3);
            rows().for_each(|at| rect.extend_from_slice(&rgb[at]));
            still(&rect, [w, h])
        };
        let image = if self.canvas.is_empty() {
            opaque()?
        } else {
            let mut masked = Vec::with_capacity(pixels * 4);
            for at in rows() {
                for (new, old) in rgb[at.clone()].chunks_exact(3).zip(self.canvas[at].chunks_exact(3)) {
                    masked.extend_from_slice(&if new == old { [0; 4] } else { [new[0], new[1], new[2], u8::MAX] });
                }
            }
            let mut out = Vec::new();
            WebPEncoder::new(&mut out).encode(&masked, w, h, ColorType::Rgba8).context("encoding WebP")?;
            drop(masked);
            // Below one bit per pixel the delta is already compact. Re-encoding
            // every unchanged street and painting can cost seconds on a busy view.
            if out.len() * 8 < pixels && self.file.len() + FRAME_OVERHEAD + out.len() <= self.max {
                out
            } else {
                let full = opaque()?;
                if out.len() < full.len() { out } else { full }
            }
        };
        let payload = vp8l(&image)?;
        let needed = self.file.len() + FRAME_OVERHEAD + image.len();
        if needed > self.max {
            return Ok(false);
        }
        if needed > self.file.capacity() {
            let capacity = (2 * self.file.capacity()).clamp(needed, self.max);
            self.file.reserve_exact(capacity - self.file.len());
        }
        self.end_at(start, 1);
        self.file.extend_from_slice(b"ANMF");
        self.file.extend_from_slice(&(16 + payload.len() as u32).to_le_bytes());
        u24(&mut self.file, x / 2);
        u24(&mut self.file, y / 2);
        u24(&mut self.file, w - 1);
        u24(&mut self.file, h - 1);
        self.last = Some((self.file.len(), start));
        u24(&mut self.file, 0);
        // Blend (bit 1 clear): opaque pixels replace those under them, transparent ones keep
        // them; don't dispose.
        self.file.push(0);
        self.file.extend_from_slice(payload);
        self.canvas.clear();
        self.canvas.extend_from_slice(rgb);
        Ok(true)
    }

    /// The file, looping for good.
    pub fn finish(mut self, end: u32) -> Vec<u8> {
        self.end_at(end, LAST_FRAME_MS);
        let size = (self.file.len() - 8) as u32;
        self.file[4..8].copy_from_slice(&size.to_le_bytes());
        self.file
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
