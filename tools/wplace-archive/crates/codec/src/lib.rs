//! **wpa-codec**: the timelapse format for one page of the pyramid.
//!
//! A page's history is a series of *segments*. A segment is a keyframe (the page's
//! [`PAGE_SAMPLES`] samples at its start time) followed by timestamped change events, each a
//! list of runs of new samples. A sample is 1 byte (a palette index) or 4 (RGBA), as
//! [`wpa_pyramid::sample_bytes`] says for the page's level; the segment records which. An
//! event exists only where samples changed, so the frame rate follows the activity: still
//! pages and coarse levels carry almost nothing.
//!
//! On disk a segment (format 3) is:
//!
//! 1. `WPTS`, the version byte `3`, and the sample size in bytes.
//! 2. The keyframe's length as a little-endian `u32`, then the keyframe as a WebP image (see
//!    [`keyframe`]): level 0 lossless, as real palette colours; levels above as their RGBA
//!    bytes, lossless in the writer's copy of a page's last segment, which it resumes, and
//!    lossy once the segment is closed or published, where that is smaller
//!    ([`with_lossy_keyframe`]).
//! 3. A zstd frame holding the start time, the event count, then the events. Times are Unix
//!    milliseconds; numbers are LEB128 varints. An event is its time since the previous one,
//!    its run count, then per run the samples skipped since the previous run, the run length
//!    in samples, and that many samples.
//! 4. Any number of further zstd frames, each holding an event count, then that many more
//!    events, encoded the same way. A segment reads as if one frame held all its events: the
//!    first event of a later frame counts its time from the last event before it.
//!
//! The encoder writes one frame. A publisher appends a frame per upload instead of sending
//! the segment again ([`Split`]), so a published segment's bytes may lie in several places
//! (`docs/format-4.md`); joined in order, they are a segment.
//!
//! A segment is full once its events, compressed, weigh as much as its keyframe as stored,
//! which bounds a seek to about twice the keyframe's bytes and one keyframe decode.
//!
//! [`SegmentWriter`] (feature `write`: libwebp and C zstd) builds a segment from a page's
//! successive states, and can resume a written one to append to it. [`Decoder`] (pure Rust:
//! `image-webp` and `ruzstd`, so it runs in wasm) plays one back in either direction. Both
//! take the manifest's palette, which level 0's keyframes are stored in. Opening a decoder
//! splits in two: [`Parts::decode`] does the costly decoding, on any thread, and
//! [`Decoder::from_parts`] the rest.

mod keyframe;
pub mod manifest;
pub mod pack;
pub mod trends;
mod vp8l;

/// Level 0's two keyframe decoders, for the fuzz target: `fast` must give `None` or what
/// `general` gives.
#[doc(hidden)]
pub mod fuzz {
    pub use crate::vp8l::decode_indices as fast;

    /// A level-0 keyframe, a WebP file, through image-webp.
    pub fn general(webp: &[u8], palette: &[[u8; 4]]) -> anyhow::Result<Box<[u8]>> {
        crate::keyframe::decode_general(webp, 1, palette)
    }
}

use std::io::Read;
use std::ops::Range;

use anyhow::{Context, bail, ensure};

pub use wpa_pyramid::PAGE_SAMPLES;

const MAGIC: &[u8; 4] = b"WPTS";
const VERSION: u8 = 3;
/// Bytes before the keyframe: magic, version, sample size, keyframe length.
const HEADER: usize = MAGIC.len() + 2 + 4;
/// The sample sizes a page may have, in bytes.
const SAMPLE_SIZES: [usize; 2] = [1, 4];
/// Changes this many samples apart or closer share one run: a run header costs about as
/// much as carrying a few unchanged samples.
#[cfg(feature = "write")]
const MERGE_GAP: usize = 4;
/// Bytes compared at a time when looking for changes; a multiple of every sample size.
#[cfg(feature = "write")]
const BLOCK: usize = 64;
/// A segment's events never decompress past this many pages' worth of bytes: the writer
/// counts a segment full there whatever they compress to, so a reader's memory stays bounded
/// and anything larger is corrupt.
const MAX_EVENT_PAGES: usize = 16;
/// The zstd level events are written at. On a busy area's 3,991 revisions, levels 1, 3, 6
/// and 9 gave 1.288, 1.232, 1.209 and 1.204 GB in all, with zstd taking 12, 22, 56 and 84 s
/// of CPU against libwebp's ~1,000 s: 6 is the last level that pays for itself.
#[cfg(feature = "write")]
const EVENT_LEVEL: i32 = 6;

/// Builds one segment from a page's successive states.
#[cfg(feature = "write")]
pub struct SegmentWriter {
    start_ms: u64,
    end_ms: u64,
    sample: usize,
    /// The keyframe as stored: lossless WebP.
    keyframe: Vec<u8>,
    state: Box<[u8]>,
    count: u64,
    events: Vec<u8>,
    /// The raw size of the events at which their compressed size is measured next.
    check_at: usize,
    full: bool,
}

#[cfg(feature = "write")]
impl SegmentWriter {
    /// A segment whose keyframe is `state` at `start_ms`. `state` is [`PAGE_SAMPLES`]
    /// samples of 1 or 4 bytes, and every later state has the same size; 1-byte samples are
    /// indices into `palette`.
    pub fn new(start_ms: u64, state: &[u8], palette: &[[u8; 4]]) -> anyhow::Result<Self> {
        let sample = state.len() / PAGE_SAMPLES;
        assert!(
            state.len() == sample * PAGE_SAMPLES && SAMPLE_SIZES.contains(&sample),
            "a page state is PAGE_SAMPLES samples of 1 or 4 bytes"
        );
        let keyframe = keyframe::encode(state, sample, palette)?;
        Ok(Self {
            start_ms,
            end_ms: start_ms,
            sample,
            check_at: keyframe.len(),
            keyframe,
            state: state.into(),
            count: 0,
            events: Vec::new(),
            full: false,
        })
    }

    /// Continue a segment written earlier, to append more events to it. It counts as full
    /// exactly when the writer that wrote it last counted it full.
    pub fn resume(bytes: &[u8], palette: &[[u8; 4]]) -> anyhow::Result<Self> {
        let segment = Segment::parse(bytes, palette)?;
        let mut writer = Self {
            start_ms: segment.start_ms,
            end_ms: segment.end_ms,
            sample: segment.sample,
            check_at: segment.stored.keyframe.len(),
            keyframe: segment.stored.keyframe.to_vec(),
            state: segment.state,
            count: 0,
            events: Vec::new(),
            full: false,
        };
        // Measure where the writer measured: at the last threshold the events crossed.
        let Stored { events, ends, .. } = segment.stored;
        let raw = events.len();
        while writer.check_at * 2 <= raw {
            writer.check_at *= 2;
        }
        if writer.check_at <= raw {
            let end = ends.partition_point(|&end| end < writer.check_at);
            writer.events = events[..ends[end]].to_vec();
            writer.count = end as u64 + 1;
            writer.measure()?;
        }
        writer.count = ends.len() as u64;
        writer.events = events;
        writer.full |= writer.events.len() >= MAX_EVENT_PAGES * writer.state.len();
        Ok(writer)
    }

    /// Record that the page became `state` at `at_ms`. Returns whether anything changed; an
    /// unchanged state adds nothing. A time before the last event is taken as the last
    /// event's time, so events stay in order.
    pub fn push(&mut self, at_ms: u64, state: &[u8]) -> anyhow::Result<bool> {
        assert_eq!(
            state.len(),
            self.state.len(),
            "a page keeps its sample size"
        );
        let runs = changed_runs(&self.state, state, self.sample);
        if runs.is_empty() {
            return Ok(false);
        }
        let at_ms = at_ms.max(self.end_ms);
        write_varint(&mut self.events, at_ms - self.end_ms);
        write_varint(&mut self.events, runs.len() as u64);
        let mut end = 0;
        for run in runs {
            write_varint(&mut self.events, ((run.start - end) / self.sample) as u64);
            write_varint(&mut self.events, (run.len() / self.sample) as u64);
            self.events.extend_from_slice(&state[run.clone()]);
            self.state[run.clone()].copy_from_slice(&state[run.clone()]);
            end = run.end;
        }
        self.end_ms = at_ms;
        self.count += 1;
        if self.events.len() >= self.check_at {
            self.measure()?;
        }
        self.full |= self.events.len() >= MAX_EVENT_PAGES * self.state.len();
        Ok(true)
    }

    /// Compress the events to see whether they outweigh the keyframe, and set the next
    /// raw size to measure at: the next doubling of the keyframe's size past them.
    fn measure(&mut self) -> anyhow::Result<()> {
        self.full = self.compress_events()?.len() >= self.keyframe.len();
        while self.check_at <= self.events.len() {
            self.check_at *= 2;
        }
        Ok(())
    }

    /// Whether this segment has enough events that the next change should start a new one:
    /// once they weigh, compressed, as much as the keyframe as stored. The compressed size
    /// is measured when the raw events first reach the keyframe's size and then at doubling
    /// raw sizes, rather than on every push.
    pub fn is_full(&self) -> bool {
        self.full
    }

    /// The keyframe's time.
    pub fn start_ms(&self) -> u64 {
        self.start_ms
    }

    /// The last event's time, or the keyframe's when there are none.
    pub fn end_ms(&self) -> u64 {
        self.end_ms
    }

    /// Events recorded after the keyframe.
    pub fn events(&self) -> usize {
        self.count as usize
    }

    /// The page as of the last event.
    pub fn state(&self) -> &[u8] {
        &self.state
    }

    /// The segment's bytes on disk.
    pub fn encode(&self) -> anyhow::Result<Vec<u8>> {
        encode_segment(self.sample, &self.keyframe, self.compress_events()?)
    }

    /// The zstd frame of the start time, event count and events.
    fn compress_events(&self) -> anyhow::Result<Vec<u8>> {
        compress_frame(Some(self.start_ms), self.count, &self.events)
    }
}

#[cfg(feature = "write")]
fn encode_segment(sample: usize, keyframe: &[u8], events: Vec<u8>) -> anyhow::Result<Vec<u8>> {
    let mut bytes = Vec::with_capacity(HEADER + keyframe.len() + events.len());
    bytes.extend(MAGIC);
    bytes.extend([VERSION, sample as u8]);
    bytes.extend(u32::try_from(keyframe.len())?.to_le_bytes());
    bytes.extend(keyframe);
    bytes.extend(events);
    Ok(bytes)
}

/// A zstd frame of events: the start time for a segment's first frame (`None` for a later
/// one), the event count, then the encoded events.
#[cfg(feature = "write")]
fn compress_frame(start_ms: Option<u64>, count: u64, events: &[u8]) -> anyhow::Result<Vec<u8>> {
    use std::io::Write;
    let mut head = Vec::new();
    if let Some(start_ms) = start_ms {
        write_varint(&mut head, start_ms);
    }
    write_varint(&mut head, count);
    let mut encoder = zstd::Encoder::new(Vec::new(), EVENT_LEVEL)?;
    encoder.set_pledged_src_size(Some((head.len() + events.len()) as u64))?;
    encoder.write_all(&head)?;
    encoder.write_all(events)?;
    Ok(encoder.finish()?)
}

/// Plays one segment back: [`Decoder::seek`] moves the page to any time, forward or
/// backward, and says which bytes changed.
pub struct Decoder {
    start_ms: u64,
    sample: usize,
    events: Vec<Event>,
    runs: Vec<Run>,
    /// Each run's new bytes XORed with what they overwrote, run after run: one XOR applies
    /// a run and the same XOR undoes it, so this is all a seek either way needs, half the
    /// bytes of keeping both the new and the old.
    delta: Vec<u8>,
    state: Box<[u8]>,
    /// How many events `state` includes.
    applied: usize,
}

impl Decoder {
    /// Open a segment's bytes, positioned at its keyframe. `palette` is the manifest's,
    /// which level 0's keyframes are stored in.
    pub fn new(bytes: &[u8], palette: &[[u8; 4]]) -> anyhow::Result<Self> {
        let mut decoder = Self::from_parts(Parts::decode(bytes, palette)?)?;
        decoder.seek_events(0);
        Ok(decoder)
    }

    /// Open a segment from its decoded [`Parts`], positioned after its last event: the cheap
    /// half of opening one, for parts decoded on another thread. Reading a segment plays its
    /// events to learn what each overwrites, so it ends there; a player opening the newest
    /// moment then needs no further seek.
    pub fn from_parts(parts: Parts) -> anyhow::Result<Self> {
        let Parts {
            sample,
            keyframe,
            events: payload,
        } = parts;
        ensure!(
            SAMPLE_SIZES.contains(&sample),
            "segment samples are {sample} bytes, not 1 or 4"
        );
        ensure!(
            keyframe.len() == PAGE_SAMPLES * sample,
            "the keyframe isn't one page"
        );
        let mut state = keyframe.into_boxed_slice();
        // Record what each run changes in a single pass while parsing, avoiding both a
        // separate zero-filled allocation and storing offsets back into the event payload.
        let mut delta = Vec::with_capacity(payload.len());
        let Events {
            start_ms,
            list,
            runs,
            ..
        } = parse_events(&payload, sample, |start, new| {
            let old = &mut state[start..start + new.len()];
            delta.extend(old.iter_mut().zip(new).map(|(o, &n)| {
                let d = *o ^ n;
                *o = n;
                d
            }));
        })?;
        delta.shrink_to_fit();
        let applied = list.len();
        Ok(Self {
            start_ms,
            sample,
            events: list,
            runs,
            delta,
            state,
            applied,
        })
    }

    /// Break a ready decoder into flat buffers that can be transferred across a worker
    /// boundary without re-parsing events or replaying XORs on the receiving thread.
    pub fn into_raw_parts(self) -> RawDecoder {
        let mut event_meta = Vec::with_capacity(self.events.len() * 3);
        for event in &self.events {
            event_meta.push(event.at_ms as u32);
            event_meta.push((event.at_ms >> 32) as u32);
            event_meta.push(event.runs_end as u32);
        }
        let mut runs = Vec::with_capacity(self.runs.len() * 3);
        for run in &self.runs {
            runs.push(run.start);
            runs.push(run.len);
            runs.push(run.delta);
        }
        RawDecoder {
            start_ms: self.start_ms,
            sample: self.sample,
            applied: self.applied,
            state: self.state.into_vec(),
            delta: self.delta,
            event_meta,
            runs,
        }
    }

    /// Reconstruct a decoder from flat buffers produced by [`Decoder::into_raw_parts`].
    pub fn from_raw_parts(raw: RawDecoder) -> anyhow::Result<Self> {
        let RawDecoder { start_ms, sample, applied, state, delta, event_meta, runs: raw_runs } = raw;
        ensure!(SAMPLE_SIZES.contains(&sample), "segment samples are {sample} bytes, not 1 or 4");
        ensure!(state.len() == PAGE_SAMPLES * sample, "the state isn't one page");
        ensure!(event_meta.len().is_multiple_of(3) && raw_runs.len().is_multiple_of(3), "corrupt raw decoder tables");
        let run_count = raw_runs.len() / 3;
        let mut events = Vec::with_capacity(event_meta.len() / 3);
        for chunk in event_meta.chunks_exact(3) {
            let at_ms = u64::from(chunk[0]) | (u64::from(chunk[1]) << 32);
            let runs_end = chunk[2] as usize;
            ensure!(runs_end <= run_count, "event runs_end out of range");
            events.push(Event { at_ms, runs_end });
        }
        ensure!(applied <= events.len(), "applied event count out of range");
        let mut runs = Vec::with_capacity(run_count);
        for chunk in raw_runs.chunks_exact(3) {
            let (start, len, d_off) = (chunk[0], chunk[1], chunk[2]);
            ensure!(
                (start as usize).saturating_add(len as usize) <= state.len()
                    && (d_off as usize).saturating_add(len as usize) <= delta.len(),
                "raw decoder run out of range"
            );
            runs.push(Run { start, len, delta: d_off });
        }
        Ok(Self {
            start_ms,
            sample,
            events,
            runs,
            delta,
            state: state.into_boxed_slice(),
            applied,
        })
    }

    /// The keyframe's time.
    pub fn start_ms(&self) -> u64 {
        self.start_ms
    }

    /// The last event's time, or the keyframe's when there are none.
    pub fn end_ms(&self) -> u64 {
        self.events.last().map_or(self.start_ms, |e| e.at_ms)
    }

    /// Bytes per sample: 1 for palette indices, 4 for RGBA.
    pub fn sample_bytes(&self) -> usize {
        self.sample
    }

    /// The page at the time of the last seek: [`PAGE_SAMPLES`] samples of
    /// [`Decoder::sample_bytes`] each, row-major.
    pub fn state(&self) -> &[u8] {
        &self.state
    }

    /// How many events the page includes since the last seek: [`Decoder::seek_events`] with
    /// it puts the page back.
    pub fn applied(&self) -> usize {
        self.applied
    }

    /// The memory it holds, in bytes.
    pub fn memory(&self) -> usize {
        self.state.len()
            + self.delta.capacity()
            + self.events.capacity() * size_of::<Event>()
            + self.runs.capacity() * size_of::<Run>()
    }

    /// Move the page to how it was at `at_ms`: every event up to and including `at_ms`
    /// applied, and none after. Before the keyframe that is the keyframe. Returns the byte
    /// ranges of [`Decoder::state`] that may have changed: sorted, disjoint, and whole
    /// samples.
    pub fn seek(&mut self, at_ms: u64) -> Vec<Range<u32>> {
        self.seek_events(self.events.partition_point(|e| e.at_ms <= at_ms))
    }

    /// Each event's time, oldest first.
    pub fn event_times(&self) -> impl ExactSizeIterator<Item = u64> + '_ {
        self.events.iter().map(|e| e.at_ms)
    }

    /// Each event's time and the samples it changed, oldest first: sample indices whose
    /// bytes differ from what they held before, whatever the decoder's position.
    pub fn changes(&self) -> impl Iterator<Item = (u64, impl Iterator<Item = u32> + '_)> + '_ {
        (0..self.events.len()).map(|n| (self.events[n].at_ms, self.changed_in(n)))
    }

    /// The samples event `n` changed.
    fn changed_in(&self, n: usize) -> impl Iterator<Item = u32> + '_ {
        let sample = self.sample;
        self.runs[self.span(n)].iter().flat_map(move |run| {
            let deltas = self.delta[run.delta_bytes()].chunks_exact(sample);
            let first = run.start / sample as u32;
            (first..)
                .zip(deltas)
                .filter(|(_, delta)| delta.iter().any(|&byte| byte != 0))
                .map(|(i, _)| i)
        })
    }

    /// The samples [`Decoder::seek`] to `at_ms` would write to, sorted: every one an event in
    /// between changes, though a later one may change it back.
    pub fn pending(&self, at_ms: u64) -> Vec<u32> {
        let target = self.events.partition_point(|e| e.at_ms <= at_ms);
        let events = self.applied.min(target)..self.applied.max(target);
        let mut samples: Vec<u32> = events.flat_map(|n| self.changed_in(n)).collect();
        samples.sort_unstable();
        samples.dedup();
        samples
    }

    /// Move the page to how it was after its first `count` events (0 is the keyframe), which
    /// tells apart events that share a time. Returns the changed ranges as [`Decoder::seek`]
    /// does.
    pub fn seek_events(&mut self, count: usize) -> Vec<Range<u32>> {
        let target = count.min(self.events.len());
        let mut dirty = Vec::new();
        while self.applied < target {
            for run in &self.runs[self.span(self.applied)] {
                xor(&mut self.state[run.range()], &self.delta[run.delta_bytes()]);
                dirty.push(run.start..run.start + run.len);
            }
            self.applied += 1;
        }
        while self.applied > target {
            self.applied -= 1;
            for run in self.runs[self.span(self.applied)].iter().rev() {
                xor(&mut self.state[run.range()], &self.delta[run.delta_bytes()]);
                dirty.push(run.start..run.start + run.len);
            }
        }
        merge(dirty)
    }

    /// Event `n`'s runs, in [`Decoder::runs`].
    fn span(&self, n: usize) -> Range<usize> {
        let start = n
            .checked_sub(1)
            .map_or(0, |prev| self.events[prev].runs_end);
        start..self.events[n].runs_end
    }
}

/// XOR `delta` into `bytes`, which are as long.
fn xor(bytes: &mut [u8], delta: &[u8]) {
    let (b_chunks, b_rem) = bytes.as_chunks_mut::<8>();
    let (d_chunks, d_rem) = delta.as_chunks::<8>();
    for (b, d) in b_chunks.iter_mut().zip(d_chunks) {
        *b = (u64::from_ne_bytes(*b) ^ u64::from_ne_bytes(*d)).to_ne_bytes();
    }
    for (b, d) in b_rem.iter_mut().zip(d_rem) {
        *b ^= d;
    }
}

/// Flat typed-array representation of a ready [`Decoder`].
pub struct RawDecoder {
    pub start_ms: u64,
    pub sample: usize,
    pub applied: usize,
    pub state: Vec<u8>,
    pub delta: Vec<u8>,
    /// Three `u32`s per event: `[at_ms_lo, at_ms_hi, runs_end]`.
    pub event_meta: Vec<u32>,
    /// Three `u32`s per run: `[start, len, delta]`.
    pub runs: Vec<u32>,
}

/// A decoded segment, for resuming a writer.
#[cfg(feature = "write")]
struct Segment<'a> {
    start_ms: u64,
    sample: usize,
    /// The page after the last event.
    state: Box<[u8]>,
    end_ms: u64,
    stored: Stored<'a>,
}

/// A segment as written, for resuming a writer.
#[cfg(feature = "write")]
struct Stored<'a> {
    keyframe: &'a [u8],
    events: Vec<u8>,
    /// Where each event ends in `events`.
    ends: Vec<usize>,
}

struct Event {
    at_ms: u64,
    /// Where its runs end in the list of all runs; they start where the last event's end.
    runs_end: usize,
}

/// New bytes for part of a page, as offsets: no run owns an allocation.
struct Run {
    /// Byte offset in the page.
    start: u32,
    /// Bytes long.
    len: u32,
    /// Where its bytes are in [`Decoder::delta`]: the runs' lengths summed before it.
    delta: u32,
}

impl Run {
    fn range(&self) -> Range<usize> {
        self.start as usize..(self.start + self.len) as usize
    }

    fn delta_bytes(&self) -> Range<usize> {
        self.delta as usize..(self.delta + self.len) as usize
    }
}

/// A segment's keyframe and events decoded: the costly half of opening one (WebP and zstd),
/// which a reader may run on another thread, or in a web worker, then hand to
/// [`Decoder::from_parts`].
pub struct Parts {
    /// Bytes per sample: 1 for palette indices, 4 for RGBA.
    pub sample: usize,
    /// The keyframe's samples.
    pub keyframe: Vec<u8>,
    /// The events, decompressed: the start time, the event count, then the events.
    pub events: Vec<u8>,
}

impl Parts {
    /// Decode a segment's keyframe and decompress its events. `palette` is the manifest's,
    /// which level 0's keyframes are stored in.
    pub fn decode(bytes: &[u8], palette: &[[u8; 4]]) -> anyhow::Result<Self> {
        Ok(Self::unpack(bytes, palette)?.0)
    }

    /// A segment's keyframe as stored, when it is lossy ([`with_lossy_keyframe`]): a WebP
    /// image another decoder, such as the browser's, may read for [`Parts::decode_lossy`].
    /// `None` for a lossless keyframe, which only [`Parts::decode`] reads exactly.
    pub fn lossy_keyframe(bytes: &[u8]) -> anyhow::Result<Option<&[u8]>> {
        let (sample, head) = header(bytes)?;
        let stored = &bytes[HEADER..head];
        Ok((sample == 4 && keyframe::is_lossy(stored)?).then_some(stored))
    }

    /// [`Parts::decode`] with the lossy keyframe ([`Parts::lossy_keyframe`]) already read by
    /// another decoder into `rgba`, `PAGE × PAGE` pixels with straight alpha.
    pub fn decode_lossy(bytes: &[u8], rgba: Vec<u8>) -> anyhow::Result<Self> {
        let (sample, head) = header(bytes)?;
        ensure!(sample == 4, "only RGBA keyframes are lossy");
        Ok(Self {
            sample,
            keyframe: keyframe::from_lossy_rgba(rgba)?.into_vec(),
            events: decompress_events(&bytes[head..], sample)?,
        })
    }

    /// The parts, and the keyframe as stored.
    fn unpack<'a>(bytes: &'a [u8], palette: &[[u8; 4]]) -> anyhow::Result<(Self, &'a [u8])> {
        let (sample, head) = header(bytes)?;
        let keyframe_bytes = &bytes[HEADER..head];
        let keyframe = keyframe::decode(keyframe_bytes, sample, palette)?;
        let events = decompress_events(&bytes[head..], sample)?;
        Ok((
            Self {
                sample,
                keyframe: keyframe.into_vec(),
                events,
            },
            keyframe_bytes,
        ))
    }
}

/// A segment's sample size and where its events begin (its header's and keyframe's bytes),
/// checking its header.
fn header(bytes: &[u8]) -> anyhow::Result<(usize, usize)> {
    ensure!(
        bytes.len() > HEADER && bytes.starts_with(MAGIC),
        "not a timelapse segment"
    );
    let version = bytes[MAGIC.len()];
    ensure!(
        version == VERSION,
        "segment format {version} is not {VERSION}; re-encode the timelapse"
    );
    let sample = usize::from(bytes[MAGIC.len() + 1]);
    ensure!(
        SAMPLE_SIZES.contains(&sample),
        "segment samples are {sample} bytes, not 1 or 4"
    );
    let length = u32::from_le_bytes(bytes[HEADER - 4..HEADER].try_into()?) as usize;
    let head = HEADER + length;
    ensure!(bytes.len() >= head, "segment ends inside its keyframe");
    Ok((sample, head))
}

/// The bytes of a segment's header and keyframe, which its events follow.
pub fn head_len(bytes: &[u8]) -> anyhow::Result<usize> {
    Ok(header(bytes)?.1)
}

/// Decompress a segment's event frames (`sample`-byte samples) into one payload: the start
/// time, the event count over every frame, then every frame's events in order, as one frame
/// holding them all would decompress to.
fn decompress_events(mut frames: &[u8], sample: usize) -> anyhow::Result<Vec<u8>> {
    // The writer's budget, one last event that may rewrite the whole page with headers, and
    // the start time and count. Anything larger is corrupt.
    let limit = ((MAX_EVENT_PAGES + 2) * PAGE_SAMPLES * sample + 20) as u64;
    let first = decompress_frame(&mut frames, limit)?;
    if frames.is_empty() {
        return Ok(first);
    }
    let mut reader = Reader {
        bytes: &first,
        at: 0,
    };
    let start_ms = reader.varint()?;
    let mut count = reader.varint()?;
    let mut events = first[reader.at..].to_vec();
    while !frames.is_empty() {
        let frame = decompress_frame(&mut frames, limit - events.len() as u64)?;
        let mut reader = Reader {
            bytes: &frame,
            at: 0,
        };
        count = count
            .checked_add(reader.varint()?)
            .context("the event count overflows")?;
        events.extend_from_slice(&frame[reader.at..]);
    }
    let mut payload = Vec::with_capacity(events.len() + 20);
    write_varint(&mut payload, start_ms);
    write_varint(&mut payload, count);
    payload.extend(events);
    Ok(payload)
}

/// Decompress the zstd frame at the start of `frames`, moving past it; more than `limit`
/// bytes is an error.
fn decompress_frame(frames: &mut &[u8], limit: u64) -> anyhow::Result<Vec<u8>> {
    let mut out = Vec::new();
    ruzstd::decoding::StreamingDecoder::new(&mut *frames)
        .context("opening the segment's zstd frame")?
        .take(limit + 1)
        .read_to_end(&mut out)
        .context("decompressing the segment's events")?;
    ensure!(
        out.len() as u64 <= limit,
        "segment decompresses past its limit"
    );
    Ok(out)
}

/// A segment's events, parsed.
struct Events {
    start_ms: u64,
    list: Vec<Event>,
    /// Every event's runs, in order.
    runs: Vec<Run>,
    /// Where the events begin in the decompressed bytes, and where each ends after that.
    #[cfg(feature = "write")]
    at: usize,
    #[cfg(feature = "write")]
    ends: Vec<usize>,
}

/// Parse decompressed events (see [`Parts::events`]) of samples of `sample` bytes, calling
/// `on_run(byte_start, new_bytes)` for each run in order.
fn parse_events(payload: &[u8], sample: usize, mut on_run: impl FnMut(usize, &[u8])) -> anyhow::Result<Events> {
    let mut reader = Reader {
        bytes: payload,
        at: 0,
    };
    let start_ms = reader.varint()?;
    let count = reader.varint()?;
    #[cfg(feature = "write")]
    let events_at = reader.at;
    let cap = (count as usize).min(payload.len());
    let mut events = Vec::with_capacity(cap);
    let mut runs = Vec::new();
    #[cfg(feature = "write")]
    let mut event_ends = Vec::with_capacity(cap);
    let mut at_ms = start_ms;
    let mut delta = 0u32;
    for _ in 0..count {
        at_ms = at_ms
            .checked_add(reader.varint()?)
            .context("event time overflows")?;
        let count = reader.varint()?;
        let mut end = 0usize;
        for _ in 0..count {
            let start = end
                .checked_add(reader.varint()? as usize)
                .context("run overflows")?;
            let len = reader.varint()? as usize;
            end = start.checked_add(len).context("run overflows")?;
            ensure!(
                len > 0 && end <= PAGE_SAMPLES,
                "run {start}..{end} is outside the page"
            );
            let byte_start = start * sample;
            let bytes = reader.take(len * sample)?;
            on_run(byte_start, bytes);
            let len = bytes.len() as u32;
            runs.push(Run {
                start: byte_start as u32,
                len,
                delta,
            });
            delta = delta
                .checked_add(len)
                .context("the runs outgrow the segment")?;
        }
        events.push(Event {
            at_ms,
            runs_end: runs.len(),
        });
        #[cfg(feature = "write")]
        event_ends.push(reader.at - events_at);
    }
    if reader.at != payload.len() {
        bail!(
            "{} trailing bytes after the last event",
            payload.len() - reader.at
        );
    }
    Ok(Events {
        start_ms,
        list: events,
        runs,
        #[cfg(feature = "write")]
        at: events_at,
        #[cfg(feature = "write")]
        ends: event_ends,
    })
}

#[cfg(feature = "write")]
impl<'a> Segment<'a> {
    fn parse(bytes: &'a [u8], palette: &[[u8; 4]]) -> anyhow::Result<Self> {
        let (
            Parts {
                sample,
                keyframe,
                events: payload,
            },
            stored,
        ) = Parts::unpack(bytes, palette)?;
        let mut state = keyframe.into_boxed_slice();
        let Events {
            start_ms,
            list,
            at,
            ends,
            ..
        } = parse_events(&payload, sample, |start, new| {
            state[start..start + new.len()].copy_from_slice(new);
        })?;
        let end_ms = list.last().map_or(start_ms, |event| event.at_ms);
        let stored = Stored {
            keyframe: stored,
            events: payload[at..].to_vec(),
            ends,
        };
        Ok(Self {
            start_ms,
            sample,
            state,
            end_ms,
            stored,
        })
    }
}

/// The byte ranges, in whole samples, where `new` differs from `old`, joining changes up to
/// [`MERGE_GAP`] samples apart.
#[cfg(feature = "write")]
fn changed_runs(old: &[u8], new: &[u8], sample: usize) -> Vec<Range<usize>> {
    let gap = MERGE_GAP * sample;
    let mut runs: Vec<Range<usize>> = Vec::new();
    for (block, (a, b)) in old.chunks(BLOCK).zip(new.chunks(BLOCK)).enumerate() {
        if a == b {
            continue;
        }
        let samples = a.chunks(sample).zip(b.chunks(sample)).enumerate();
        for (i, _) in samples.filter(|(_, (x, y))| x != y) {
            let at = block * BLOCK + i * sample;
            match runs.last_mut() {
                Some(run) if at - run.end <= gap => run.end = at + sample,
                _ => runs.push(at..at + sample),
            }
        }
    }
    runs
}

/// Sort `ranges` and join any that overlap or touch.
fn merge(mut ranges: Vec<Range<u32>>) -> Vec<Range<u32>> {
    ranges.sort_unstable_by_key(|r| r.start);
    let mut merged: Vec<Range<u32>> = Vec::with_capacity(ranges.len());
    for range in ranges {
        match merged.last_mut() {
            Some(last) if range.start <= last.end => last.end = last.end.max(range.end),
            _ => merged.push(range),
        }
    }
    merged
}

/// A mip segment's bytes with its keyframe re-encoded lossy, when that is smaller; a keyframe
/// already lossy, or one lossless coding stores in fewer bytes (a sparse page: one painted
/// sample is 98 bytes lossless, 2,040 lossy), is kept as it is. The same bytes always give
/// the same result, so a writer and a publisher re-encoding one segment agree. Its events
/// stay as written, against the exact states, so a reader sees a lossy keyframe's samples
/// until an event rewrites them exactly. A writer resumes only from its own lossless copy:
/// resuming takes its state from the keyframe.
#[cfg(feature = "write")]
pub fn with_lossy_keyframe(bytes: &[u8]) -> anyhow::Result<Vec<u8>> {
    let (sample, head) = header(bytes)?;
    ensure!(sample == 4, "only RGBA keyframes are made lossy");
    let stored = &bytes[HEADER..head];
    if keyframe::is_lossy(stored)? {
        return Ok(bytes.to_vec());
    }
    let lossy = keyframe::encode_lossy(&keyframe::decode(stored, 4, &[])?)?;
    if lossy.len() >= stored.len() {
        return Ok(bytes.to_vec());
    }
    let mut out = Vec::with_capacity(bytes.len() - stored.len() + lossy.len());
    out.extend(&bytes[..HEADER - 4]);
    out.extend(u32::try_from(lossy.len())?.to_le_bytes());
    out.extend(&lossy);
    out.extend(&bytes[head..]);
    Ok(out)
}

/// A written segment split into its head (header and keyframe) and its events, to publish
/// it in parts: [`Split::whole`] for its first copy, then [`Split::frame`] for each run of
/// events added since, which a reader joins after what came before (see the module docs).
#[cfg(feature = "write")]
pub struct Split<'a> {
    bytes: &'a [u8],
    head: usize,
    start_ms: u64,
    /// The events as encoded, after the start time and count.
    events: Vec<u8>,
    /// Where each event ends in `events`.
    ends: Vec<usize>,
    /// Each event's time.
    times: Vec<u64>,
}

#[cfg(feature = "write")]
impl<'a> Split<'a> {
    pub fn new(bytes: &'a [u8]) -> anyhow::Result<Self> {
        let (sample, head) = header(bytes)?;
        let payload = decompress_events(&bytes[head..], sample)?;
        let Events {
            start_ms,
            list,
            at,
            ends,
            ..
        } = parse_events(&payload, sample, |_, _| {})?;
        Ok(Self {
            bytes,
            head,
            start_ms,
            events: payload[at..].to_vec(),
            ends,
            times: list.iter().map(|event| event.at_ms).collect(),
        })
    }

    /// The keyframe's time.
    pub fn start_ms(&self) -> u64 {
        self.start_ms
    }

    /// How many events it holds.
    pub fn len(&self) -> usize {
        self.times.len()
    }

    pub fn is_empty(&self) -> bool {
        self.times.is_empty()
    }

    /// How many of its events are at or before `until_ms`.
    pub fn until(&self, until_ms: u64) -> usize {
        self.times.partition_point(|&at| at <= until_ms)
    }

    /// The time of the last of its first `count` events, or the keyframe's for none.
    pub fn end_ms(&self, count: usize) -> u64 {
        count
            .checked_sub(1)
            .map_or(self.start_ms, |last| self.times[last])
    }

    /// Its first `count` events as encoded, which tell two versions of a segment apart: one
    /// whose events start with another's is the other with events added.
    pub fn raw(&self, count: usize) -> &[u8] {
        &self.events[..self.offset(count)]
    }

    /// The segment with only its first `count` events: its own bytes when that is all of them.
    /// A publisher cuts a page's open segment at the archive's end this way.
    pub fn whole(&self, count: usize) -> anyhow::Result<Vec<u8>> {
        if count == self.len() {
            return Ok(self.bytes.to_vec());
        }
        let mut out = self.bytes[..self.head].to_vec();
        out.extend(self.first_frame(count)?);
        Ok(out)
    }

    /// A standalone RGBA keyframe after exactly the first `count` events. A shard can
    /// have newer captures on disk than the rest of the published world.
    pub fn mip_snapshot(&self, count: usize) -> anyhow::Result<Vec<u8>> {
        let bytes = self.whole(count)?;
        let segment = Segment::parse(&bytes, &[])?;
        ensure!(segment.sample == 4, "only RGBA pages have mip snapshots");
        let image = keyframe::preview(&segment.state)?;
        encode_segment(4, &image, compress_frame(Some(segment.end_ms), 0, &[])?)
    }

    /// The frame of its first `count` events, as follows its head.
    pub fn first_frame(&self, count: usize) -> anyhow::Result<Vec<u8>> {
        compress_frame(Some(self.start_ms), count as u64, self.raw(count))
    }

    /// The frame of its events from number `from` up to `to`, which follows a copy holding
    /// its first `from`.
    pub fn frame(&self, from: usize, to: usize) -> anyhow::Result<Vec<u8>> {
        let events = &self.events[self.offset(from)..self.offset(to)];
        compress_frame(None, (to - from) as u64, events)
    }

    /// The segment with its events in one frame, as the encoder writes it: a segment
    /// published in parts, joined, reads back as the file it was published from.
    pub fn in_one_frame(&self) -> anyhow::Result<Vec<u8>> {
        let mut out = self.bytes[..self.head].to_vec();
        out.extend(self.first_frame(self.len())?);
        Ok(out)
    }

    /// Where the first `count` events end in [`Split::events`].
    fn offset(&self, count: usize) -> usize {
        count.checked_sub(1).map_or(0, |last| self.ends[last])
    }
}

fn write_varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push(value as u8 | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn varint(&mut self) -> anyhow::Result<u64> {
        let mut value = 0u64;
        for shift in (0..64).step_by(7) {
            let byte = *self
                .bytes
                .get(self.at)
                .context("segment ends inside a number")?;
            self.at += 1;
            value |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Ok(value);
            }
        }
        bail!("number too long")
    }

    fn take(&mut self, len: usize) -> anyhow::Result<&'a [u8]> {
        let end = self
            .at
            .checked_add(len)
            .filter(|&end| end <= self.bytes.len());
        let end = end.context("segment ends inside a run")?;
        let slice = &self.bytes[self.at..end];
        self.at = end;
        Ok(slice)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A palette of 64 colours, as level 0's samples index; index 0's entry is ignored.
    fn palette() -> Vec<[u8; 4]> {
        (0..64u8)
            .map(|i| [i * 4, 255 - i * 4, i ^ 0x2a, 255])
            .collect()
    }

    /// A deterministic sequence of page states with `sample`-byte samples: a scribbled first
    /// state, then sparse strokes, a few big fills, some repeats, and two states sharing a
    /// timestamp.
    fn history(seed: u64, len: usize, sample: usize) -> Vec<(u64, Vec<u8>)> {
        let mut rng = seed;
        let mut next = move || {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            rng
        };
        let mut state = vec![0u8; PAGE_SAMPLES * sample];
        for _ in 0..2_000 {
            let at = (next() % PAGE_SAMPLES as u64) as usize * sample;
            state[at..at + sample].fill((next() % 64) as u8);
        }
        let mut at = 1_796_700_000_000u64;
        let mut out = vec![(at, state.clone())];
        for step in 0..len {
            at += if step == 3 { 0 } else { next() % 600_000 };
            match next() % 10 {
                0 => {} // the same bytes again
                1 => {
                    let start = (next() % PAGE_SAMPLES as u64) as usize;
                    let end = (start + 200_000).min(PAGE_SAMPLES);
                    state[start * sample..end * sample].fill((next() % 64) as u8);
                }
                _ => {
                    for _ in 0..next() % 400 {
                        let at = (next() % PAGE_SAMPLES as u64) as usize * sample;
                        // Change one byte of the sample, as a colour change often does.
                        state[at + (next() as usize % sample)] = (next() % 64) as u8;
                    }
                }
            }
            out.push((at, state.clone()));
        }
        out
    }

    fn writer(states: &[(u64, Vec<u8>)]) -> SegmentWriter {
        let mut writer = SegmentWriter::new(states[0].0, &states[0].1, &palette()).unwrap();
        for (at, state) in &states[1..] {
            writer.push(*at, state).unwrap();
        }
        writer
    }

    fn write(states: &[(u64, Vec<u8>)]) -> Vec<u8> {
        writer(states).encode().unwrap()
    }

    fn decode(bytes: &[u8]) -> anyhow::Result<Decoder> {
        Decoder::new(bytes, &palette())
    }

    /// The state the page should have at `at`: the last one pushed at or before it.
    fn expected(states: &[(u64, Vec<u8>)], at: u64) -> &[u8] {
        let i = states.partition_point(|(t, _)| *t <= at).max(1);
        &states[i - 1].1
    }

    #[test]
    fn seeking_anywhere_in_either_direction_gives_the_state_at_that_time() {
        for sample in SAMPLE_SIZES {
            let states = history(7, 40, sample);
            let mut decoder = decode(&write(&states)).unwrap();
            assert_eq!(decoder.sample_bytes(), sample);
            // What a renderer holds: only ever updated at the ranges seek reports.
            let mut mirror = decoder.state().to_vec();
            let (first, last) = (states[0].0, states.last().unwrap().0);
            let mut rng = 99u64;
            for step in 0..300 {
                rng = rng
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                let at = match step % 4 {
                    0 => first - 1,
                    1 => last + 1,
                    _ => first + (rng >> 11) % (last - first + 1),
                };
                for range in decoder.seek(at) {
                    let range = range.start as usize..range.end as usize;
                    // A GPU upload takes whole samples.
                    assert!(range.start % sample == 0 && range.end % sample == 0);
                    mirror[range.clone()].copy_from_slice(&decoder.state()[range]);
                }
                assert!(
                    decoder.state() == expected(&states, at),
                    "{sample}-byte state at {at}"
                );
                assert!(
                    mirror == decoder.state(),
                    "the reported ranges missed a change at {at}"
                );
            }
        }
    }

    /// A segment cut at a time plays exactly as the original up to it, and holds nothing
    /// after it: a publisher cuts an open segment at the archive's end.
    #[test]
    fn a_segment_cut_at_a_time_plays_as_the_original_up_to_it_and_no_further() {
        for sample in SAMPLE_SIZES {
            let states = history(11, 30, sample);
            let bytes = write(&states);
            let original = decode(&bytes).unwrap();
            let times: Vec<u64> = original.event_times().collect();
            let until = times[times.len() / 2];
            let split = Split::new(&bytes).unwrap();
            let kept = split.until(until);
            let mut decoder = decode(&split.whole(kept).unwrap()).unwrap();
            assert_eq!(split.end_ms(kept), until);
            assert_eq!(decoder.end_ms(), until);
            assert!(decoder.event_times().all(|at| at <= until));
            for at in [states[0].0, times[3], until, until + 1, u64::MAX] {
                decoder.seek(at);
                assert!(
                    decoder.state() == expected(&states, at.min(until)),
                    "at {at}"
                );
            }
            let all = split.until(u64::MAX);
            assert_eq!(split.whole(all).unwrap(), bytes);
            assert_eq!(split.end_ms(all), original.end_ms());
            let none = split.until(states[0].0 - 1);
            assert_eq!(split.end_ms(none), states[0].0);
            let bare = split.whole(none).unwrap();
            assert_eq!(decode(&bare).unwrap().event_times().len(), 0);
        }
    }

    /// Criterion: a segment published as a first copy and then a frame per run of events added
    /// since, joined, plays exactly as the segment the writer wrote, after every event, events
    /// sharing a time across a frame's edge and empty frames included. So does its head
    /// followed by every event in one frame, as a publisher refills a copy of many frames.
    #[test]
    fn a_segment_joined_from_frames_plays_as_the_one_written() {
        for sample in SAMPLE_SIZES {
            let states = history(11, 30, sample);
            let bytes = write(&states);
            let split = Split::new(&bytes).unwrap();
            // Between two events at one time, and twice at one place.
            let shared = (1..split.len())
                .find(|&n| split.end_ms(n) == split.end_ms(n + 1))
                .expect("the history has two events at one time");
            let mut cuts = [1, shared, shared, 11, 25, split.len()];
            cuts.sort();
            let mut joined = split.whole(cuts[0]).unwrap();
            for pair in cuts.windows(2) {
                joined.extend(split.frame(pair[0], pair[1]).unwrap());
            }
            let mut refilled = bytes[..head_len(&bytes).unwrap()].to_vec();
            refilled.extend(split.first_frame(split.len()).unwrap());

            let mut original = decode(&bytes).unwrap();
            for copy in [joined, refilled] {
                let mut decoder = decode(&copy).unwrap();
                assert!(decoder.event_times().eq(original.event_times()));
                for count in 0..=split.len() {
                    original.seek_events(count);
                    decoder.seek_events(count);
                    assert!(
                        decoder.state() == original.state(),
                        "{sample}-byte samples after {count} events"
                    );
                }
            }
        }
    }

    /// Each event's changes are exactly the samples that differ from the state before it,
    /// though runs may carry unchanged samples between changed ones.
    #[test]
    fn changes_name_exactly_the_samples_each_event_changed() {
        for sample in SAMPLE_SIZES {
            let states = history(5, 30, sample);
            let decoder = decode(&write(&states)).unwrap();
            let changes: Vec<(u64, Vec<u32>)> = decoder
                .changes()
                .map(|(at, samples)| (at, samples.collect()))
                .collect();
            let expected: Vec<(u64, Vec<u32>)> = states
                .windows(2)
                .filter_map(|pair| {
                    let [(_, old), (at, new)] = pair else {
                        unreachable!()
                    };
                    let differ = old.chunks(sample).zip(new.chunks(sample)).enumerate();
                    let samples: Vec<u32> = differ
                        .filter(|(_, (a, b))| a != b)
                        .map(|(i, _)| i as u32)
                        .collect();
                    (!samples.is_empty()).then_some((*at, samples))
                })
                .collect();
            assert_eq!(changes, expected, "{sample}-byte samples");
        }
    }

    /// A resumed writer is the writer that wrote the segment: same bytes after the same
    /// pushes, and full at the same push, wherever the segment was cut off.
    #[test]
    fn resuming_a_written_segment_then_appending_matches_writing_it_in_one_go() {
        for sample in SAMPLE_SIZES {
            let states = history(3, 30, sample);
            let whole = write(&states);
            let mut fills = 0;
            for cut in 1..states.len() {
                let mut resumed =
                    SegmentWriter::resume(&write(&states[..cut]), &palette()).unwrap();
                assert_eq!(resumed.state(), &states[cut - 1].1[..]);
                assert_eq!(
                    resumed.is_full(),
                    writer(&states[..cut]).is_full(),
                    "cut at {cut}"
                );
                fills += usize::from(resumed.is_full());
                for (at, state) in &states[cut..] {
                    resumed.push(*at, state).unwrap();
                }
                assert!(
                    resumed.encode().unwrap() == whole,
                    "{sample}-byte samples, cut at {cut}"
                );
            }
            assert!(fills > 0, "the history should fill a segment");
        }
    }

    #[test]
    fn an_unchanged_state_adds_no_event() {
        let states = history(5, 4, 1);
        let mut writer = writer(&states[..1]);
        assert!(!writer.push(states[0].0 + 1000, &states[0].1).unwrap());
        assert_eq!(writer.end_ms(), states[0].0);
        assert_eq!(
            decode(&writer.encode().unwrap()).unwrap().end_ms(),
            states[0].0
        );
    }

    /// Level 0's keyframe holds the palette's colours, with transparent as `[0, 0, 0, 0]`,
    /// and decodes back to the same indices; a colour off the palette is an error.
    #[test]
    fn level_0_keyframes_store_palette_colours_and_read_back_as_indices() {
        let states = history(13, 0, 1);
        let bytes = write(&states);
        let length = u32::from_le_bytes(bytes[HEADER - 4..HEADER].try_into().unwrap()) as usize;
        let image = &bytes[HEADER..HEADER + length];
        let mut webp = image_webp::WebPDecoder::new(std::io::Cursor::new(image)).unwrap();
        assert!(!webp.is_lossy());
        let mut rgba = vec![0; PAGE_SAMPLES * 4];
        webp.read_image(&mut rgba).unwrap();
        let palette = palette();
        for (&index, colour) in states[0].1.iter().zip(rgba.chunks_exact(4)) {
            let expected = if index == 0 {
                [0; 4]
            } else {
                palette[usize::from(index)]
            };
            assert_eq!(colour, expected);
        }
        assert_eq!(decode(&bytes).unwrap().state(), &states[0].1[..]);

        let error = Decoder::new(&bytes, &palette[..32]).err().unwrap();
        assert!(
            error.to_string().contains("isn't on the palette"),
            "{error}"
        );
    }

    /// A level-0 page painted over everywhere stores its keyframe without alpha, and still
    /// reads back as the same indices.
    #[test]
    fn an_opaque_level_0_keyframe_reads_back_as_indices() {
        let state: Vec<u8> = (0..PAGE_SAMPLES).map(|i| 1 + (i / 997 % 63) as u8).collect();
        let bytes = write(&[(1_000, state.clone())]);
        let length = u32::from_le_bytes(bytes[HEADER - 4..HEADER].try_into().unwrap()) as usize;
        let webp = image_webp::WebPDecoder::new(std::io::Cursor::new(&bytes[HEADER..HEADER + length]));
        assert!(!webp.unwrap().has_alpha());
        assert_eq!(decode(&bytes).unwrap().state(), &state[..]);
    }

    /// A closed mip segment with a lossy keyframe still plays its events exactly, and the
    /// keyframe's ringing around sharp edges never reads back as colour on transparent canvas.
    #[test]
    fn a_lossy_mip_keyframe_keeps_events_exact_and_transparent_canvas_clear() {
        let first = grainy_stripes();
        let mut later = first.clone();
        later[..40_000].fill(200);
        let mut writer = SegmentWriter::new(0, &first, &palette()).unwrap();
        writer.push(1_000, &later).unwrap();
        let lossy = with_lossy_keyframe(&writer.encode().unwrap()).unwrap();
        let head = head_len(&lossy).unwrap();
        assert!(keyframe::is_lossy(&lossy[HEADER..head]).unwrap());

        let mut decoder = decode(&lossy).unwrap();
        for (got, want) in decoder.state().chunks_exact(4).zip(first.chunks_exact(4)) {
            if want[3] == 0 {
                assert_eq!(got, [0; 4], "colour on a transparent sample");
            }
        }
        decoder.seek(1_000);
        assert!(
            decoder.state()[..40_000] == later[..40_000],
            "the event's samples"
        );
    }

    /// Stripes of grainy gradients beside transparent columns, as RGBA samples: the edges
    /// lossy coding smears, in an image lossy coding stores smaller, as it does a busy mip.
    fn grainy_stripes() -> Vec<u8> {
        let page = wpa_pyramid::PAGE as usize;
        (0..PAGE_SAMPLES)
            .flat_map(|i| match (i % page) / 3 % 4 {
                0 => [0, 0, 0, 0],
                _ => {
                    let grain = ((i as u32).wrapping_mul(2_654_435_761) >> 24) as usize % 17;
                    let (x, y) = (i % page * 200 / page, i / page * 200 / page);
                    [x + grain, y + grain, (x + y) / 2 + grain, 255].map(|c| c as u8)
                }
            })
            .collect()
    }

    /// A lossy keyframe another decoder read (the browser's, in the player) opens its segment
    /// as `Parts::decode` does from the same pixels; a lossless keyframe isn't offered to one.
    #[test]
    fn a_lossy_keyframe_read_elsewhere_opens_as_parts_decode_does() {
        let page = grainy_stripes();
        let mut later = page.clone();
        later[..40_000].fill(200);
        let lossless = write(&[(0, page), (1_000, later)]);
        assert!(Parts::lossy_keyframe(&lossless).unwrap().is_none());

        let lossy = with_lossy_keyframe(&lossless).unwrap();
        let webp = Parts::lossy_keyframe(&lossy).unwrap().expect("a lossy keyframe");
        let mut reader = image_webp::WebPDecoder::new(std::io::Cursor::new(webp)).unwrap();
        let mut rgba = vec![0; PAGE_SAMPLES * 4];
        reader.read_image(&mut rgba).unwrap();
        let elsewhere = Parts::decode_lossy(&lossy, rgba).unwrap();
        let here = Parts::decode(&lossy, &palette()).unwrap();
        assert_eq!(elsewhere.sample, here.sample);
        assert!(elsewhere.keyframe == here.keyframe, "the keyframe's samples");
        assert!(elsewhere.events == here.events, "the events");
    }

    /// A sparse mip page, which lossy coding stores larger than lossless, keeps its lossless
    /// keyframe, and re-encoding it again gives the same bytes, so a publisher sends it once.
    #[test]
    fn a_keyframe_lossy_coding_would_grow_stays_lossless() {
        let mut sparse = vec![0; PAGE_SAMPLES * 4];
        sparse[4 * 500_500..4 * 500_501].copy_from_slice(&[180, 40, 90, 255]);
        let bytes = write(&[(0, sparse.clone())]);
        let kept = with_lossy_keyframe(&bytes).unwrap();
        assert_eq!(kept, bytes, "the lossless keyframe is smaller");
        assert_eq!(with_lossy_keyframe(&kept).unwrap(), kept);
        assert_eq!(decode(&kept).unwrap().state(), &sparse[..]);
    }

    /// Format 2 cut on raw bytes; format 3 cuts once the events, compressed, outweigh the
    /// keyframe as stored.
    #[test]
    fn a_segment_fills_once_its_compressed_changes_outweigh_its_stored_keyframe() {
        let palette = palette();
        for sample in SAMPLE_SIZES {
            // A busy keyframe, then whole-page fills: many raw bytes that compress to little.
            let mut state = history(17, 0, sample).remove(0).1;
            let mut writer = SegmentWriter::new(0, &state, &palette).unwrap();
            for at in 1..=8 {
                state.fill(at as u8);
                writer.push(at, &state).unwrap();
            }
            assert!(
                !writer.is_full(),
                "{sample}-byte samples: compressible fills"
            );

            // A blank keyframe, then scattered changes: incompressible, so the first push
            // past the keyframe's size fills the segment.
            let mut state = vec![0; PAGE_SAMPLES * sample];
            let mut writer = SegmentWriter::new(0, &state, &palette).unwrap();
            let mut rng = 1u64;
            for at in 1.. {
                for _ in 0..20 {
                    rng = rng
                        .wrapping_mul(6364136223846793005)
                        .wrapping_add(1442695040888963407);
                    let i = (rng >> 33) as usize % PAGE_SAMPLES * sample;
                    state[i..i + sample].fill((rng >> 20) as u8 % 63 + 1);
                }
                writer.push(at, &state).unwrap();
                let compressed = writer.compress_events().unwrap().len();
                if writer.events.len() < writer.keyframe.len() {
                    assert!(
                        !writer.is_full(),
                        "measured before the events reached the keyframe"
                    );
                } else {
                    assert!(compressed >= writer.keyframe.len());
                    assert!(writer.is_full(), "{sample}-byte samples: scattered changes");
                    break;
                }
            }
        }
    }

    #[test]
    fn a_still_page_compresses_to_almost_nothing() {
        for sample in SAMPLE_SIZES {
            let bytes = write(&[(0, vec![0; PAGE_SAMPLES * sample])]);
            assert!(bytes.len() < 2_000, "{} bytes", bytes.len());
        }
    }

    #[test]
    fn damaged_or_outdated_segments_are_errors_not_panics() {
        let bytes = write(&history(11, 6, 4));
        assert!(decode(b"nope").is_err());
        assert!(decode(&bytes[..bytes.len() / 2]).is_err());
        assert!(decode(&bytes[..HEADER + 10]).is_err());
        let mut outdated = bytes.clone();
        outdated[MAGIC.len()] = 2;
        let error = decode(&outdated).err().unwrap();
        assert!(error.to_string().contains("re-encode"), "{error}");
        let mut odd_samples = bytes.clone();
        odd_samples[MAGIC.len() + 1] = 3;
        assert!(decode(&odd_samples).is_err());
        let mut long_keyframe = bytes.clone();
        long_keyframe[HEADER - 4..HEADER].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(decode(&long_keyframe).is_err());

        // A well-formed frame whose run points past the end of the page.
        let blank = write(&[(0, vec![0; PAGE_SAMPLES])]);
        let length = u32::from_le_bytes(blank[HEADER - 4..HEADER].try_into().unwrap()) as usize;
        let mut payload = Vec::new();
        for value in [0, 1, 1, 0, 1, PAGE_SAMPLES as u64, 1] {
            write_varint(&mut payload, value);
        }
        payload.push(9);
        let mut bad = blank[..HEADER + length].to_vec();
        bad.extend(zstd::bulk::compress(&payload, EVENT_LEVEL).unwrap());
        assert!(decode(&bad).is_err());
    }

    #[test]
    fn raw_decoder_parts_round_trip_and_seek_identically() {
        let frames = history(17, 6, 4);
        let bytes = write(&frames);
        let original = Decoder::from_parts(Parts::decode(&bytes, &palette()).unwrap()).unwrap();
        let mut restored = Decoder::from_raw_parts(original.into_raw_parts()).unwrap();
        for &(at, _) in frames.iter().rev().chain(frames.iter()) {
            restored.seek(at);
            assert!(restored.state() == expected(&frames, at), "mismatch at {at}");
        }
    }
}
