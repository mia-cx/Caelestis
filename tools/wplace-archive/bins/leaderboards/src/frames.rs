//! Append-only, compressed JSON lines that survive a crash mid-write.
//!
//! Lines collect in memory and go out as one zstd frame with a checksum, synced before anything
//! counts on it. Frames simply follow each other, which every zstd reader takes as one stream.
//! A crash can only tear the last frame of a file; [`recover`] moves such a tail into a `.torn`
//! file beside it, so appends always follow a whole frame and nothing is deleted.

use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::Path;

use anyhow::{Context, ensure};
use serde::Serialize;
use zstd::bulk::Compressor;
use zstd::stream::read::Decoder;
use zstd::zstd_safe::CParameter;

const LEVEL: i32 = 12;
/// Lines waiting for their frame go out once they reach this, or when a sweep ends.
pub const FRAME_BYTES: usize = 4 * 1024 * 1024;

pub fn push(lines: &mut Vec<u8>, line: &impl Serialize) -> anyhow::Result<()> {
    serde_json::to_writer(&mut *lines, line)?;
    lines.push(b'\n');
    Ok(())
}

/// Append `lines` to the file at `path` as one frame, sync it, and empty `lines`.
pub fn append_frame(path: &Path, lines: &mut Vec<u8>) -> anyhow::Result<()> {
    if lines.is_empty() {
        return Ok(());
    }
    let mut compressor = Compressor::new(LEVEL)?;
    compressor.set_parameter(CParameter::ChecksumFlag(true))?;
    let frame = compressor.compress(lines)?;
    let new = !path.exists();
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .with_context(|| format!("opening {}", path.display()))?;
    file.write_all(&frame).and_then(|()| file.sync_data()).with_context(|| format!("appending to {}", path.display()))?;
    if new {
        File::open(path.parent().expect("the file is in a directory"))?.sync_all()?;
    }
    lines.clear();
    Ok(())
}

/// Pass each line from the byte `from` on, where a frame starts, to `each`, and return where the
/// last whole frame ends: the `from` that reads on from there. What follows is a frame still being
/// written, or one a crash tore. Starts no frame at or past `until`, nor after one for which
/// `each` returned `false`.
pub fn read_frames(path: &Path, from: u64, until: u64, mut each: impl FnMut(&[u8]) -> anyhow::Result<bool>) -> anyhow::Result<u64> {
    let context = || format!("reading {}", path.display());
    let mut reader = BufReader::new(File::open(path).with_context(context)?);
    reader.seek(SeekFrom::Start(from))?;
    let mut frame = Vec::new();
    let mut whole = from;
    let mut more = true;
    while more && whole < until && !reader.fill_buf()?.is_empty() {
        frame.clear();
        let decoded = Decoder::with_buffer(&mut reader)?.single_frame().read_to_end(&mut frame);
        if decoded.is_err() || frame.last() != Some(&b'\n') {
            break;
        }
        for line in frame.split(|byte| *byte == b'\n').filter(|line| !line.is_empty()) {
            more &= each(line).with_context(context)?;
        }
        whole = reader.stream_position()?;
    }
    Ok(whole)
}

/// Pass each line of the file at `path` to `each`, and move whatever follows the last whole
/// frame to `<path>.torn`. A missing file has no lines.
pub fn recover(path: &Path, mut each: impl FnMut(&[u8]) -> anyhow::Result<()>) -> anyhow::Result<()> {
    let mut file = match OpenOptions::new().read(true).write(true).open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error).with_context(|| format!("opening {}", path.display())),
    };
    let whole = read_frames(path, 0, u64::MAX, |line| each(line).map(|()| true))?;
    let len = file.metadata()?.len();
    ensure!(whole <= len, "{} shrank while it was read", path.display());
    if whole == len {
        return Ok(());
    }
    let mut torn_path = path.as_os_str().to_owned();
    torn_path.push(".torn");
    eprintln!("{}: setting aside {} bytes a crash tore", path.display(), len - whole);
    file.seek(SeekFrom::Start(whole))?;
    let mut torn = OpenOptions::new().create(true).append(true).open(&torn_path)?;
    std::io::copy(&mut file, &mut torn)?;
    torn.sync_all()?;
    file.set_len(whole)?;
    file.sync_all()?;
    Ok(())
}
