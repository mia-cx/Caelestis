# Encoding animated exports in the browser

Researched December 11, 2026 for [#1291](https://github.com/mia-cx/Caelestis/issues/1291), part of [#1283](https://github.com/mia-cx/Caelestis/issues/1283). Source checkout: `6cca0b42`.

**Question:** which in-browser encoders can export a timelapse selection (64-colour palette plus transparency, up to a few thousand pixels square, about 300 frames) as an animation with exact colours, transparency, a small file, no server?

**Answer:** write APNG and GIF directly from palette indices, using the Rust `png` and `gif` crates compiled into the player's wasm. Both are exact and permissively licensed, and the pair adds roughly 127 KB of wasm (58 KB gzipped). WebCodecs video cannot carry transparency in Chromium and its lossless path is unproven. gifski and ffmpeg.wasm are ruled out by licence, and gifski also by design (it quantizes).

## Summary

| Option | Exact colours | Transparency | Size, 300 × 2000² | Speed, 300 × 2000² | Browser support | Licence | Bundle |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **APNG via `png` crate** | Yes: indexed colour, pixels are palette indices | Yes: `tRNS` alpha per palette entry, `fcTL` blend ops | 2.6 MiB (Balanced) to 7.1 MiB (Fast), light activity | 0.16 s (Fast), 1.9 s (Balanced), native; 1.4 s and 3.2 s in wasm | 97.36% of users | MIT OR Apache-2.0 | ~0.1 MB wasm |
| **GIF via `gif` crate** | Yes, if you supply the palette and indices | 1 bit: one transparent index | 2.4 MiB, light activity; delta frames only | 4.4 s native, 8.2 s wasm | Universal | MIT OR Apache-2.0 | ~0.1 MB wasm |
| **gifski (wasm)** | No: quantizes with pngquant, temporal dithering | Not documented | Not measured | Not measured | Universal output | AGPL-3.0-or-later (commercial on request) | Not measured |
| **ffmpeg.wasm** | Depends on the filter graph | Yes for GIF/APNG output | Not measured | Slow: its FAQ says so | Needs the wasm core | Wrapper MIT; core GPL-2.0-or-later | 64.7 MB unpacked |
| **WebCodecs AV1 / VP9** | Possible but unverified: needs lossless plus 4:4:4 plus an RGB-safe matrix | **No in Chromium**: `alpha: "keep"` is rejected | Not measured | Not measured | Chrome 94, Firefox 130, Safari 26 | Browser built-in; muxer MPL-2.0 | Muxer only |
| **WebCodecs H.264** | Unverified, 4:4:4 not in the registration | No in Chromium | Not measured | Not measured | As above | Browser built-in | Muxer only |

Measurements are synthetic, from this machine, and listed under [Measurements](#measurements).

## Animated GIF, written directly

[GIF89a](https://www.w3.org/Graphics/GIF/spec-gif89a.txt) stores indexed colour: a global or per-frame colour table of at most 256 entries, so a 64-colour palette plus one transparent index fits with room to spare. Pixels are indices, so colour is exact by construction.

- **Transparency** is 1 bit: the Graphic Control Extension's transparent flag names one index, and "the corresponding pixel of the display device is not modified". That is enough for pixel art and for delta frames (unchanged pixel = transparent index, disposal 1 "leave the graphic in place").
- **Delay** is in hundredths of a second. The looping extension is not in the 89a spec; it is an Application Extension (label `0xFF`), which `gif`'s `Encoder::set_repeat` writes.
- **Size** is LZW with a 12-bit code cap, so large flat areas compress worse than in PNG's DEFLATE.
- **Crate:** [`gif` 0.14.2](https://crates.io/crates/gif), `MIT OR Apache-2.0`, pushed 2026-10-29. `Encoder::new(w, width, height, global_palette)` takes an explicit palette and `Frame` takes a `transparent: Option<u8>` and a disposal method, so nothing is quantized unless you call `Frame::from_rgba`. Width and height are `u16`.
- **Already in the repo:** the social-image renderer uses gifenc 1.0.3 (MIT, 172 KB unpacked, last release 2021) with a per-frame quantizer; see [timelapse-gif-size.md](../timelapse-gif-size.md). That path quantizes RGBA per frame; I did not test whether it preserves an exact palette.

## APNG, written directly

APNG is part of the [PNG Third Edition](https://www.w3.org/TR/png-3/), a W3C Recommendation since 24 June 2025. Frames carry an `fcTL` chunk with their own size and offset, a `delay_num`/`delay_den` in seconds, a `dispose_op` (none, background, previous) and a `blend_op` (source, over). A frame smaller than the canvas is allowed, so a delta frame can be cropped to its changed bounding box.

- **Exactness and transparency:** indexed colour with a `PLTE` palette and a `tRNS` chunk gives per-entry alpha. Pixels stay indices; there is no colour conversion.
- **Crate:** [`png` 0.18.1](https://crates.io/crates/png), `MIT OR Apache-2.0`, pushed 2026-12-10, fuzzed on OSS-Fuzz, pure Rust with no `unsafe`. The encoder has `set_animated`, `set_frame_delay`, `set_blend_op`, `set_dispose_op`, `set_frame_dimension`, `set_frame_position`, `set_palette`, `set_trns` and `set_compression` with `Fastest`/`Fast`/`Balanced`/`High`. `Fast` uses [fdeflate](https://crates.io/crates/fdeflate), whose README claims "dramatically faster" than libpng's fastest mode with a better ratio.
- **Support:** [caniuse](https://caniuse.com/apng): Chrome 59, Edge 79, Firefox 3, Safari 8, iOS Safari 8; 97.36% global usage. Browsers without it show only the first frame.

## WebCodecs video (WebM / MP4)

WebCodecs is a [W3C Working Draft](https://www.w3.org/TR/webcodecs/) (19 November 2026), not a Recommendation. [Caniuse](https://caniuse.com/webcodecs): Chrome 94, Edge 94, Firefox 130 (desktop only), Safari 26.0 for full support (partial from 16.4); 91.89% full plus 3.97% partial.

**Transparency.** `VideoEncoderConfig.alpha` defaults to `"discard"`; `"keep"` asks for the alpha as `alphaSideData` on each output chunk. Chromium rejects it: [`video_encoder.cc:310`](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/webcodecs/video_encoder.cc) returns "Alpha encoding is not currently supported." with a TODO for crbug.com/1195433. Reports on [w3c/webcodecs#672](https://github.com/w3c/webcodecs/issues/672) and [#207](https://github.com/w3c/webcodecs/issues/207) say the workaround is two encoders and a manual alpha mux. I did not test Firefox or Safari. Transparent video is therefore not available through WebCodecs in Chrome today.

**Lossless and 4:4:4 in Chromium's encoders** (read from source at `main`, 2026-12-11):

- VP9 profiles 1 and 3 require 4:4:4 and profiles 0 and 2 require 4:2:0 ([`vpx_video_encoder.cc:361-376`](https://github.com/chromium/chromium/blob/main/media/video/vpx_video_encoder.cc)). Quantizer mode runs libvpx in CBR with `rc_min_quantizer = 0` and sets `VP9E_SET_QUANTIZER_ONE_PASS` per frame (lines 130-142, 690-705).
- AV1 "High" profile requires 4:4:4 ([`av1_video_encoder.cc:150`](https://github.com/chromium/chromium/blob/main/media/video/av1_video_encoder.cc)). A per-frame quantizer index that maps to 0 enables libaom's `AV1E_SET_LOSSLESS` (lines 863-910). This is the one explicit lossless path in either file.
- The AV1 encoder forwards the frame's matrix coefficients with `AV1E_SET_MATRIX_COEFFICIENTS` (line 1094). WebCodecs lists `"rgb"` among `VideoMatrixCoefficients`, so an identity-matrix 4:4:4 stream is expressible. **Unverified:** whether Chrome keeps RGB samples unconverted when you build a `VideoFrame` from RGBA, whether `isConfigSupported` accepts `av01.0.*H*` with `bitrateMode: "quantizer"`, and whether a lossless frame decodes back to the same bytes.
- The [AV1](https://www.w3.org/TR/webcodecs-av1-codec-registration/), [VP9](https://www.w3.org/TR/webcodecs-vp9-codec-registration/) and [AVC](https://www.w3.org/TR/webcodecs-avc-codec-registration/) registrations say nothing on profiles, chroma, lossless or alpha. They only add a per-frame `quantizer` (0 to 255 for AV1 and VP9, 0 to 51 for H.264) and call AVC non-normative. H.264 4:4:4 is not evidenced anywhere I read.
- Without lossless, 8-bit RGB to YUV and back is not guaranteed identity, so a 4:2:0 or lossy export blurs hard pixel edges.

**Files.** WebCodecs yields encoded chunks, so a muxer is needed: [mediabunny](https://mediabunny.dev/guide/introduction) (MPL-2.0, 1.66.7, 12 MB unpacked, tree-shakable, MP4 and WebM, no GIF). **Playback of lossless AV1 4:4:4** in common viewers, and on social sites that re-encode, was not checked.

**Verdict.** Video is the wrong default: no transparency in Chrome, an unverified exactness path, and unknown playback. It may still earn a place as a lossy "share" format later, with the colour caveat.

## Wasm encoders

**gifski.** [AGPL-3.0-or-later](https://github.com/ImageOptim/gifski) with commercial licensing on request; its `imagequant` dependency is GPL-3.0-or-later. It has a `wasm` feature built with `wasm-pack` (it depends on `wasm-bindgen-rayon`). The README describes pngquant-based "cross-frame palettes and temporal dithering" and "thousands of colors per frame". That is lossy by design, and I found no documented way to bypass it with a fixed palette. It fails the "no dithering, exact colours" requirement and the licence.

**ffmpeg.wasm.** The wrapper is MIT, but [`@ffmpeg/core` is "following the same licenses as FFmpeg"](https://ffmpegwasm.netlify.app/docs/faq): npm lists `@ffmpeg/core` 0.12.10 as GPL-2.0-or-later, 64.7 MB unpacked, published 2025-01-07. The FAQ concedes it is "a lot slower than native" and the multithread build is about 2x at "a lot more memory". Far more than needed for writing indexed frames.

## Measurements

Synthetic, to compare strategies and to size the problem; not a replica of Wplace content.

**Method.** Linux, 24 cores, single-threaded encoders, Rust 1.97, `png` 0.18.1, `gif` 0.14.2, Node 24.19 for wasm. Base canvas: random flat rectangles (2 to 31 px) in a 64-colour palette. Each later frame recolours N scattered 16×16 stamps. **Delta** frames hold only changed pixels with the transparent index elsewhere (full canvas size); **full** frames repeat the whole canvas. Output goes to a byte counter. Native times cover encoding only. Wasm times include generating the frames (4 MB allocated per frame), so they overstate encoding. Palette is 64 colours plus transparent index 64. Source in the [appendix](#appendix-benchmark-source).

300 frames, 2000×2000:

| Strategy | 0.26% px/frame: size | time | 2.56% px/frame: size | time |
| --- | ---: | ---: | ---: | ---: |
| GIF full frames | 153.5 MiB | 8.1 s | 211.4 MiB | 8.2 s |
| GIF delta | 2.4 MiB | 4.4 s | 8.9 MiB | 4.6 s |
| APNG delta, Fastest | 8.5 MiB | 0.12 s | 12.9 MiB | 0.13 s |
| APNG delta, Fast | 7.1 MiB | 0.16 s | 8.1 MiB | 0.25 s |
| APNG delta, Balanced | 2.6 MiB | 1.9 s | 3.8 MiB | 2.1 s |
| APNG delta, High | 2.6 MiB | 2.6 s | 3.9 MiB | 3.3 s |
| APNG full frames, Fast | 45.4 MiB | 0.62 s | 76.2 MiB | 0.77 s |

At 1000×1000, 1.02% px/frame: GIF delta 1.2 MiB in 1.1 s; APNG Balanced 1.0 MiB in 0.6 s; APNG Fast 2.2 MiB in 0.04 s.

Wasm (`wasm32-unknown-unknown`, LTO, `panic=abort`, no `wasm-opt`), 2000×2000, 300 frames, 0.26% px/frame, Node, including frame generation: GIF delta 2.41 MiB in 8.2 s; APNG Fast 7.09 MiB in 1.4 s; APNG Balanced 2.55 MiB in 3.2 s. The module with both encoders and the generator is 127,054 bytes (58,104 gzipped).

**Reading.** Delta frames matter far more than the container: full GIF frames cost 64 to 24 times the size of delta frames. APNG at `Fast` encodes about 30 times faster than GIF in native code and `Balanced` matches GIF's size at 2x the speed. Transparent-index deltas over the full canvas waste time compressing empty pixels, so cropping each frame to its changed bounding box (allowed by both `fcTL` and GIF image descriptors) should speed up both; I did not measure it. An integer upscale multiplies pixels by k², so encode time scales the same way unless the player encodes before upscaling and the file stays at native size (GIF and APNG have no display-scale field).

Not measured: real Wplace data, real browsers, threaded wasm, any WebCodecs encode, gifski, ffmpeg.wasm.

## Recommendation

1. **Compile the `png` and `gif` crates into the player wasm and encode from palette-index buffers**, not from rendered RGBA readback. The renderer's output may be filtered or blended; indices are exact and 4 MB per 2000² frame. Stream frames to the encoder; 300 RGBA frames at 2000² would be 4.8 GB.
2. **Ship APNG as the primary export.** Exact, partial-alpha transparency, 97% support, 2.6 to 3.8 MiB at `Balanced` in these tests. Default to `Balanced`, and fall back to `Fast` (about 3x larger, 10 to 30x faster) above a pixel budget.
3. **Ship GIF as the compatibility export** with delta frames, a single global 64-colour-plus-transparent palette, disposal 1, the infinite-loop extension, and delay rounded to hundredths of a second.
4. **Skip gifski and ffmpeg.wasm.** Licences (AGPL, GPL) and fidelity (gifski) rule them out.
5. **Do not ship video until a one-day spike answers three questions in Chromium** via the debug CDP port: does `isConfigSupported` accept `av01.0.*H*` or `vp09.01.*` with `bitrateMode: "quantizer"`; does quantizer 0 decode to identical RGB with `matrix: "rgb"`; and how long does a 300-frame 2000² encode take. If yes, add a lossless AV1 WebM via mediabunny as an opaque-only option.
6. **Crop delta frames to their bounding box** and measure again before tuning compression levels.

## Appendix: benchmark source

<details>
<summary>Cargo.toml and src/main.rs</summary>

```toml
[package]
name = "bench"
version = "0.0.0"
edition = "2021"

[dependencies]
png = "0.18.1"
gif = "0.14.2"

[profile.release]
opt-level = 3
```

```rust
use std::io::Write;
use std::time::Instant;

struct Count(u64);
impl Write for Count {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> { self.0 += b.len() as u64; Ok(b.len()) }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; self.0 }
}

const T: u8 = 64; // transparent index

/// Pixel-art-like base: random flat rectangles drawn from a 64-colour palette.
fn base(n: usize, rng: &mut Rng) -> Vec<u8> {
    let mut c = vec![0u8; n * n];
    for _ in 0..(n * n / 400) {
        let (w, h) = (2 + rng.next() as usize % 30, 2 + rng.next() as usize % 30);
        let (x, y) = (rng.next() as usize % n, rng.next() as usize % n);
        let col = (rng.next() % 64) as u8;
        for yy in y..(y + h).min(n) { for xx in x..(x + w).min(n) { c[yy * n + xx] = col; } }
    }
    c
}

/// One frame of edits: `stamps` 16x16 recolours scattered over the canvas.
fn edit(c: &mut [u8], n: usize, stamps: usize, rng: &mut Rng) -> Vec<u8> {
    let mut delta = vec![T; n * n];
    for _ in 0..stamps {
        let (x, y) = (rng.next() as usize % (n - 16), rng.next() as usize % (n - 16));
        let col = (rng.next() % 64) as u8;
        for yy in y..y + 16 { for xx in x..x + 16 { c[yy * n + xx] = col; delta[yy * n + xx] = col; } }
    }
    delta
}

fn palette() -> Vec<u8> {
    let mut p = Vec::new();
    for i in 0..64u32 { p.extend_from_slice(&[(i * 37 % 256) as u8, (i * 91 % 256) as u8, (i * 53 % 256) as u8]); }
    p.extend_from_slice(&[0, 0, 0]); // index 64 = transparent
    p
}

fn apng(frames: &[Vec<u8>], n: usize, comp: png::Compression) -> (u64, f64) {
    let t = Instant::now();
    let mut out = Count(0);
    let mut e = png::Encoder::new(&mut out, n as u32, n as u32);
    e.set_color(png::ColorType::Indexed);
    e.set_depth(png::BitDepth::Eight);
    e.set_palette(palette());
    let mut trns = vec![255u8; 65]; trns[64] = 0;
    e.set_trns(trns);
    e.set_compression(comp);
    e.set_animated(frames.len() as u32, 0).unwrap();
    e.set_frame_delay(1, 10).unwrap();
    e.set_blend_op(png::BlendOp::Over).unwrap();
    e.set_dispose_op(png::DisposeOp::None).unwrap();
    let mut w = e.write_header().unwrap();
    for f in frames { w.write_image_data(f).unwrap(); }
    w.finish().unwrap();
    (out.0, t.elapsed().as_secs_f64())
}

fn gifenc(frames: &[Vec<u8>], n: usize, transparent: bool) -> (u64, f64) {
    let t = Instant::now();
    let mut out = Count(0);
    let mut e = gif::Encoder::new(&mut out, n as u16, n as u16, &palette()).unwrap();
    e.set_repeat(gif::Repeat::Infinite).unwrap();
    for f in frames {
        let fr = gif::Frame {
            width: n as u16, height: n as u16, delay: 10,
            dispose: gif::DisposalMethod::Keep,
            transparent: if transparent { Some(T) } else { None },
            buffer: std::borrow::Cow::Borrowed(f), ..Default::default()
        };
        e.write_frame(&fr).unwrap();
    }
    drop(e);
    (out.0, t.elapsed().as_secs_f64())
}

fn main() {
    let args: Vec<usize> = std::env::args().skip(1).map(|a| a.parse().unwrap()).collect();
    let (n, nframes, stamps) = (args[0], args[1], args[2]);
    let mut rng = Rng(0x9E3779B97F4A7C15);
    let mut canvas = base(n, &mut rng);
    let mut full = vec![canvas.clone()];
    let mut delta = vec![canvas.clone()];
    for _ in 1..nframes {
        let d = edit(&mut canvas, n, stamps, &mut rng);
        full.push(canvas.clone());
        delta.push(d);
    }
    println!("{n}x{n}, {nframes} frames, {stamps} stamps/frame");
    let r = |name: &str, (b, s): (u64, f64)| println!("{name:34} {:>10.2} MiB  {:>7.2} s", b as f64 / 1048576.0, s);
    r("GIF full frames", gifenc(&full, n, false));
    r("GIF delta (transparent index)", gifenc(&delta, n, true));
    r("APNG delta, Fastest", apng(&delta, n, png::Compression::Fastest));
    r("APNG delta, Fast", apng(&delta, n, png::Compression::Fast));
    r("APNG delta, Balanced", apng(&delta, n, png::Compression::Balanced));
    r("APNG delta, High", apng(&delta, n, png::Compression::High));
    r("APNG full, Fast", apng(&full, n, png::Compression::Fast));
}
```

Run: `cargo run --release -- 2000 300 40` (size, frames, stamps per frame).

</details>
