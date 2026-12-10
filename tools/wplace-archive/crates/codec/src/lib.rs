//! **wpa-codec**: the timelapse format for one page of the pyramid.
//!
//! A page's history is a series of *segments*. A segment is a keyframe (the page's
//! [`PAGE_SAMPLES`] samples at its start time) followed by timestamped change events, each a
//! list of runs of new samples. A sample is 1 byte (a palette index) or 4 (RGBA), as
//! [`wpa_pyramid::sample_bytes`] says for the page's level; the segment records which. An
//! event exists only where samples changed, so the frame rate follows the activity: still
//! pages and coarse levels carry almost nothing. A segment counts as full once its events
//! outweigh its keyframe, which bounds how much a seek replays.
//!
//! On disk a segment is `WPTS`, a version byte, the sample size in bytes, then a zstd frame
//! (pure Rust, so the decoder runs in wasm) holding: start time, keyframe, event count,
//! events. Times are Unix milliseconds; numbers are LEB128 varints. An event is its time
//! since the previous one, its run count, then per run the samples skipped since the
//! previous run, the run length in samples, and that many samples.
//!
//! [`SegmentWriter`] builds a segment from a page's successive states, and can resume a
//! written one to append to it. [`Decoder`] plays one back in either direction.

pub mod manifest;
pub mod trends;

use std::io::Read;
use std::ops::Range;

use anyhow::{Context, bail, ensure};
use ruzstd::encoding::{CompressionLevel, compress_to_vec};

pub use wpa_pyramid::PAGE_SAMPLES;

const MAGIC: &[u8; 4] = b"WPTS";
const VERSION: u8 = 2;
/// Bytes before the zstd frame: magic, version, sample size.
const HEADER: usize = MAGIC.len() + 2;
/// The sample sizes a page may have, in bytes.
const SAMPLE_SIZES: [usize; 2] = [1, 4];
/// Changes this many samples apart or closer share one run: a run header costs about as
/// much as carrying a few unchanged samples.
const MERGE_GAP: usize = 4;
/// Bytes compared at a time when looking for changes; a multiple of every sample size.
const BLOCK: usize = 64;

/// Builds one segment from a page's successive states.
pub struct SegmentWriter {
    start_ms: u64,
    end_ms: u64,
    sample: usize,
    keyframe: Box<[u8]>,
    state: Box<[u8]>,
    count: u64,
    events: Vec<u8>,
}

impl SegmentWriter {
    /// A segment whose keyframe is `state` at `start_ms`. `state` is [`PAGE_SAMPLES`]
    /// samples of 1 or 4 bytes, and every later state has the same size.
    pub fn new(start_ms: u64, state: &[u8]) -> Self {
        let sample = state.len() / PAGE_SAMPLES;
        assert!(
            state.len() == sample * PAGE_SAMPLES && SAMPLE_SIZES.contains(&sample),
            "a page state is PAGE_SAMPLES samples of 1 or 4 bytes"
        );
        Self {
            start_ms,
            end_ms: start_ms,
            sample,
            keyframe: state.into(),
            state: state.into(),
            count: 0,
            events: Vec::new(),
        }
    }

    /// Continue a segment written earlier, to append more events to it.
    pub fn resume(bytes: &[u8]) -> anyhow::Result<Self> {
        let segment = Segment::parse(bytes)?;
        let mut state = segment.keyframe.clone();
        for event in &segment.events {
            for run in &event.runs {
                state[run.range()].copy_from_slice(&run.new);
            }
        }
        Ok(Self {
            start_ms: segment.start_ms,
            end_ms: segment.events.last().map_or(segment.start_ms, |e| e.at_ms),
            sample: segment.sample,
            keyframe: segment.keyframe,
            state,
            count: segment.events.len() as u64,
            events: segment.event_bytes,
        })
    }

    /// Record that the page became `state` at `at_ms`. Returns whether anything changed; an
    /// unchanged state adds nothing. A time before the last event is taken as the last
    /// event's time, so events stay in order.
    pub fn push(&mut self, at_ms: u64, state: &[u8]) -> bool {
        assert_eq!(state.len(), self.state.len(), "a page keeps its sample size");
        let runs = changed_runs(&self.state, state, self.sample);
        if runs.is_empty() {
            return false;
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
        true
    }

    /// Whether this segment has enough events that the next change should start a new one:
    /// once they take as many bytes as the keyframe.
    pub fn is_full(&self) -> bool {
        self.events.len() >= self.keyframe.len()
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
    pub fn encode(&self) -> Vec<u8> {
        let mut payload = Vec::with_capacity(self.keyframe.len() + self.events.len() + 32);
        write_varint(&mut payload, self.start_ms);
        payload.extend_from_slice(&self.keyframe);
        write_varint(&mut payload, self.count);
        payload.extend_from_slice(&self.events);
        let mut bytes = MAGIC.to_vec();
        bytes.extend([VERSION, self.sample as u8]);
        bytes.extend(compress_to_vec(payload.as_slice(), CompressionLevel::Fastest));
        bytes
    }
}

/// Plays one segment back: [`Decoder::seek`] moves the page to any time, forward or
/// backward, and says which bytes changed.
pub struct Decoder {
    start_ms: u64,
    sample: usize,
    events: Vec<Event>,
    state: Box<[u8]>,
    /// How many events `state` includes.
    applied: usize,
}

impl Decoder {
    /// Open a segment's bytes, positioned at its keyframe.
    pub fn new(bytes: &[u8]) -> anyhow::Result<Self> {
        let Segment { start_ms, sample, keyframe, mut events, .. } = Segment::parse(bytes)?;
        // Record what each run overwrites, so seeking backward is a replay in reverse
        // rather than a decode from the keyframe.
        let mut scratch = keyframe.clone();
        for event in &mut events {
            for run in &mut event.runs {
                let range = run.range();
                run.old = scratch[range.clone()].into();
                scratch[range].copy_from_slice(&run.new);
            }
        }
        Ok(Self { start_ms, sample, events, state: keyframe, applied: 0 })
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

    /// Move the page to how it was after its first `count` events (0 is the keyframe), which
    /// tells apart events that share a time. Returns the changed ranges as [`Decoder::seek`]
    /// does.
    pub fn seek_events(&mut self, count: usize) -> Vec<Range<u32>> {
        let target = count.min(self.events.len());
        let mut dirty = Vec::new();
        while self.applied < target {
            for run in &self.events[self.applied].runs {
                self.state[run.range()].copy_from_slice(&run.new);
                dirty.push(run.start..run.start + run.new.len() as u32);
            }
            self.applied += 1;
        }
        while self.applied > target {
            self.applied -= 1;
            for run in self.events[self.applied].runs.iter().rev() {
                self.state[run.range()].copy_from_slice(&run.old);
                dirty.push(run.start..run.start + run.new.len() as u32);
            }
        }
        merge(dirty)
    }
}

/// A decoded segment.
struct Segment {
    start_ms: u64,
    sample: usize,
    keyframe: Box<[u8]>,
    events: Vec<Event>,
    /// The events as encoded, for resuming a writer.
    event_bytes: Vec<u8>,
}

struct Event {
    at_ms: u64,
    runs: Vec<Run>,
}

/// New bytes for part of a page.
struct Run {
    /// Byte offset in the page.
    start: u32,
    new: Box<[u8]>,
    /// What the run overwrote; filled in by the decoder.
    old: Box<[u8]>,
}

impl Run {
    fn range(&self) -> Range<usize> {
        self.start as usize..self.start as usize + self.new.len()
    }
}

impl Segment {
    fn parse(bytes: &[u8]) -> anyhow::Result<Self> {
        ensure!(bytes.len() > HEADER && bytes.starts_with(MAGIC), "not a timelapse segment");
        let version = bytes[MAGIC.len()];
        ensure!(
            version == VERSION,
            "segment format {version} is not {VERSION}; re-encode the timelapse"
        );
        let sample = usize::from(bytes[MAGIC.len() + 1]);
        ensure!(SAMPLE_SIZES.contains(&sample), "segment samples are {sample} bytes, not 1 or 4");
        let page_bytes = PAGE_SAMPLES * sample;
        // A keyframe, a full budget of events, and one last event that may rewrite the
        // whole page with headers. Anything larger is corrupt.
        let max_payload = 4 * page_bytes as u64;
        let mut payload = Vec::new();
        ruzstd::decoding::StreamingDecoder::new(&bytes[HEADER..])
            .context("opening the segment's zstd frame")?
            .take(max_payload + 1)
            .read_to_end(&mut payload)
            .context("decompressing the segment")?;
        ensure!(payload.len() as u64 <= max_payload, "segment decompresses past its limit");

        let mut reader = Reader { bytes: &payload, at: 0 };
        let start_ms = reader.varint()?;
        let keyframe: Box<[u8]> = reader.take(page_bytes)?.into();
        let count = reader.varint()?;
        let events_at = reader.at;
        let mut events = Vec::new();
        let mut at_ms = start_ms;
        for _ in 0..count {
            at_ms = at_ms.checked_add(reader.varint()?).context("event time overflows")?;
            let runs = reader.varint()?;
            let mut end = 0usize;
            let mut event = Event { at_ms, runs: Vec::new() };
            for _ in 0..runs {
                let start = end.checked_add(reader.varint()? as usize).context("run overflows")?;
                let len = reader.varint()? as usize;
                end = start.checked_add(len).context("run overflows")?;
                ensure!(len > 0 && end <= PAGE_SAMPLES, "run {start}..{end} is outside the page");
                let new = reader.take(len * sample)?.into();
                let start = (start * sample) as u32;
                event.runs.push(Run { start, new, old: Box::default() });
            }
            events.push(event);
        }
        if reader.at != payload.len() {
            bail!("{} trailing bytes after the last event", payload.len() - reader.at);
        }
        let event_bytes = payload[events_at..].to_vec();
        Ok(Self { start_ms, sample, keyframe, events, event_bytes })
    }
}

/// The byte ranges, in whole samples, where `new` differs from `old`, joining changes up to
/// [`MERGE_GAP`] samples apart.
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
            let byte = *self.bytes.get(self.at).context("segment ends inside a number")?;
            self.at += 1;
            value |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Ok(value);
            }
        }
        bail!("number too long")
    }

    fn take(&mut self, len: usize) -> anyhow::Result<&'a [u8]> {
        let end = self.at.checked_add(len).filter(|&end| end <= self.bytes.len());
        let end = end.context("segment ends inside a run")?;
        let slice = &self.bytes[self.at..end];
        self.at = end;
        Ok(slice)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A deterministic sequence of page states with `sample`-byte samples: sparse strokes, a
    /// few big fills, some repeats, and two states sharing a timestamp.
    fn history(seed: u64, len: usize, sample: usize) -> Vec<(u64, Vec<u8>)> {
        let mut rng = seed;
        let mut next = move || {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            rng
        };
        let mut state = vec![0u8; PAGE_SAMPLES * sample];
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

    fn write(states: &[(u64, Vec<u8>)]) -> Vec<u8> {
        let mut writer = SegmentWriter::new(states[0].0, &states[0].1);
        for (at, state) in &states[1..] {
            writer.push(*at, state);
        }
        writer.encode()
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
            let mut decoder = Decoder::new(&write(&states)).unwrap();
            assert_eq!(decoder.sample_bytes(), sample);
            // What a renderer holds: only ever updated at the ranges seek reports.
            let mut mirror = decoder.state().to_vec();
            let (first, last) = (states[0].0, states.last().unwrap().0);
            let mut rng = 99u64;
            for step in 0..300 {
                rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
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
                assert!(decoder.state() == expected(&states, at), "{sample}-byte state at {at}");
                assert!(mirror == decoder.state(), "the reported ranges missed a change at {at}");
            }
        }
    }

    #[test]
    fn resuming_a_written_segment_then_appending_matches_writing_it_in_one_go() {
        for sample in SAMPLE_SIZES {
            let states = history(3, 30, sample);
            let mut resumed = SegmentWriter::resume(&write(&states[..12])).unwrap();
            assert_eq!(resumed.state(), &states[11].1[..]);
            for (at, state) in &states[12..] {
                resumed.push(*at, state);
            }
            assert_eq!(resumed.encode(), write(&states));
        }
    }

    #[test]
    fn an_unchanged_state_adds_no_event() {
        let states = history(5, 4, 1);
        let mut writer = SegmentWriter::new(states[0].0, &states[0].1);
        assert!(!writer.push(states[0].0 + 1000, &states[0].1));
        assert_eq!(writer.end_ms(), states[0].0);
        assert_eq!(Decoder::new(&writer.encode()).unwrap().end_ms(), states[0].0);
    }

    #[test]
    fn a_segment_fills_once_its_changes_outweigh_its_keyframe() {
        for sample in SAMPLE_SIZES {
            let page = PAGE_SAMPLES * sample;
            let mut state = vec![0; page];
            let mut writer = SegmentWriter::new(0, &state);
            state[..page / 2].fill(1);
            writer.push(1, &state);
            assert!(!writer.is_full(), "half a page of {sample}-byte samples");
            state[page / 2..].fill(1);
            writer.push(2, &state);
            assert!(writer.is_full(), "a whole page of {sample}-byte samples");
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
        assert!(Decoder::new(b"nope").is_err());
        assert!(Decoder::new(&bytes[..bytes.len() / 2]).is_err());
        let mut outdated = bytes.clone();
        outdated[MAGIC.len()] = 1;
        let error = Decoder::new(&outdated).err().unwrap();
        assert!(error.to_string().contains("re-encode"), "{error}");
        let mut odd_samples = bytes.clone();
        odd_samples[MAGIC.len() + 1] = 3;
        assert!(Decoder::new(&odd_samples).is_err());

        // A well-formed frame whose run points past the end of the page.
        let mut payload = Vec::new();
        write_varint(&mut payload, 0);
        payload.extend(vec![0; PAGE_SAMPLES]);
        for value in [1, 0, 1, PAGE_SAMPLES as u64, 1] {
            write_varint(&mut payload, value);
        }
        payload.push(9);
        let mut bad = MAGIC.to_vec();
        bad.extend([VERSION, 1]);
        bad.extend(compress_to_vec(payload.as_slice(), CompressionLevel::Fastest));
        assert!(Decoder::new(&bad).is_err());
    }
}
