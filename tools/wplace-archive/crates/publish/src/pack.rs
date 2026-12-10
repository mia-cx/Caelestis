//! Packing: a publish's captures, moved off the hot volume into one `.tar` on long-term
//! storage.
//!
//! A pack is `<first seen_ms>-<last seen_ms>.tar`, holding `revisions.jsonl`, exactly the
//! journal lines it packs, then `objects/<hash>.webp` for each distinct object they name, in
//! the order they first name it. It is written through a temp file, synced and renamed before
//! the store records the offset packed up to, so nothing is deleted that no durable pack holds.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufWriter, Read, Seek, SeekFrom};
use std::path::Path;

use anyhow::{Context, ensure};
use wpa_store::BlobStore;

/// A pack's copy of the journal lines it holds.
const REVISIONS: &str = "revisions.jsonl";
/// Read and write for the owner, read for everyone else.
const MODE: u32 = 0o644;

/// What one [`pack`] wrote.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Packed {
    pub revisions: usize,
    pub objects: usize,
    /// The pack's size.
    pub bytes: u64,
}

/// Pack the journal lines from the store's packed offset up to `to`, which must end a line,
/// with the objects they name, into a new `.tar` in `dir`, then record `to` as packed. `None`
/// when no line is left to pack.
pub fn pack(store: &BlobStore, dir: &Path, to: u64) -> anyhow::Result<Option<Packed>> {
    let from = store.packed()?;
    if to <= from {
        return Ok(None);
    }
    let (mut revisions, mut span, mut seen, mut hashes) = (0, None, HashSet::new(), Vec::new());
    let read = store.revisions(from, to, |revision| {
        revisions += 1;
        let (first, _) = *span.get_or_insert((revision.seen_ms, revision.seen_ms));
        span = Some((first, revision.seen_ms));
        if let Some(hash) = revision.hash
            && seen.insert(hash.clone())
        {
            hashes.push(hash);
        }
        Ok(())
    })?;
    ensure!(read == to, "journal offset {to} doesn't end a line");
    let (first, last) = span.expect("a line was read");

    fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    let path = dir.join(format!("{first}-{last}.tar"));
    let temp = path.with_extension("tar.tmp");
    let mut tar = tar::Builder::new(BufWriter::new(
        File::create(&temp).with_context(|| format!("creating {}", temp.display()))?,
    ));
    let mut journal = File::open(store.journal_path())?;
    journal.seek(SeekFrom::Start(from))?;
    let mtime = last / 1000;
    append(&mut tar, REVISIONS, to - from, mtime, journal.take(to - from))?;
    for hash in &hashes {
        let webp = store.webp_object(hash)?;
        append(&mut tar, &format!("objects/{hash}.webp"), webp.len() as u64, mtime, &webp[..])?;
    }
    let file = tar.into_inner()?.into_inner().map_err(io::IntoInnerError::into_error)?;
    file.sync_all()?;
    let bytes = file.metadata()?.len();
    fs::rename(&temp, &path).with_context(|| format!("writing {}", path.display()))?;
    // The pack's name, and on the first pack its directory's, must survive a crash.
    for dir in [dir].into_iter().chain(dir.parent()) {
        File::open(dir).and_then(|dir| dir.sync_all()).with_context(|| format!("syncing {}", dir.display()))?;
    }
    store.set_packed(to)?;
    Ok(Some(Packed { revisions, objects: hashes.len(), bytes }))
}

/// Append a regular file of `len` bytes read from `data` to `tar` as `path`.
fn append(
    tar: &mut tar::Builder<impl io::Write>,
    path: &str,
    len: u64,
    mtime: u64,
    data: impl Read,
) -> anyhow::Result<()> {
    let mut header = tar::Header::new_ustar();
    header.set_entry_type(tar::EntryType::Regular);
    header.set_size(len);
    header.set_mode(MODE);
    header.set_mtime(mtime);
    tar.append_data(&mut header, path, data).with_context(|| format!("packing {path}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use wpa_contracts::{ETag, TileId, TileStore};

    /// A one-pixel PNG of red level `red`.
    fn png(red: u8) -> Vec<u8> {
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, 1, 1);
        encoder.set_color(png::ColorType::Rgba);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[red, 0, 0, 255]).unwrap();
        writer.finish().unwrap();
        png
    }

    fn journal_len(store: &BlobStore) -> u64 {
        fs::metadata(store.journal_path()).unwrap().len()
    }

    /// Tile 0 goes A → B, tile 1 shows A and then goes to 404: four lines, two objects.
    async fn captured(store: &BlobStore) -> [Vec<u8>; 2] {
        let (a, b) = (png(1), png(2));
        let etag = || ETag("e".to_owned());
        store.put(TileId::new(0, 0), &a, etag(), None).await.unwrap();
        store.put(TileId::new(0, 0), &b, etag(), None).await.unwrap();
        store.put(TileId::new(1, 0), &a, etag(), None).await.unwrap();
        store.clear(TileId::new(1, 0)).await.unwrap();
        [a, b]
    }

    fn object(store: &BlobStore, png: &[u8]) -> PathBuf {
        let hex = blake3::hash(png).to_hex();
        store.root().join("objects").join(&hex[..2]).join(hex.as_str())
    }

    /// A pack holds exactly the journal lines since the last pack, then each object they
    /// name once, as stored; it is named for its first and last `seen_ms`, and the store
    /// records it as packed.
    #[tokio::test]
    async fn a_pack_holds_the_lines_since_the_last_pack_and_their_objects() {
        let (root, packs) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let store = BlobStore::open(root.path()).unwrap();
        let [a, b] = captured(&store).await;
        let len = journal_len(&store);

        let packed = pack(&store, packs.path(), len).unwrap().unwrap();

        assert_eq!(packed, Packed { revisions: 4, objects: 2, bytes: packed.bytes });
        assert_eq!(store.packed().unwrap(), len);
        let history: Vec<_> = (0..2).flat_map(|x| store.history(TileId::new(x, 0)).unwrap()).collect();
        let (first, last) = history.iter().fold((u64::MAX, 0), |(lo, hi), r| (lo.min(r.seen_ms), hi.max(r.seen_ms)));
        let names: Vec<_> =
            fs::read_dir(packs.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        assert_eq!(names, [format!("{first}-{last}.tar")]);
        let path = packs.path().join(&names[0]);
        assert_eq!(fs::metadata(&path).unwrap().len(), packed.bytes);

        let mut entries = Vec::new();
        for entry in tar::Archive::new(File::open(&path).unwrap()).entries().unwrap() {
            let mut entry = entry.unwrap();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            entries.push((entry.path().unwrap().to_string_lossy().into_owned(), bytes));
        }
        let webp = |png: &[u8]| {
            let name = format!("objects/{}.webp", blake3::hash(png).to_hex());
            (name, fs::read(object(&store, png)).unwrap())
        };
        let journal = (REVISIONS.to_owned(), fs::read(store.journal_path()).unwrap());
        assert_eq!(entries, [journal, webp(&a), webp(&b)]);

        assert_eq!(pack(&store, packs.path(), len).unwrap(), None, "nothing new to pack");
        store.put(TileId::new(2, 0), &png(3), ETag("e".to_owned()), None).await.unwrap();
        let next = pack(&store, packs.path(), journal_len(&store)).unwrap().unwrap();
        assert_eq!((next.revisions, next.objects), (1, 1));
    }

    /// A pack that fails records nothing, so a prune deletes nothing; the next pack holds
    /// every line the failed one would have, and only then can the prune free them.
    #[tokio::test]
    async fn a_failed_pack_is_retried_and_frees_nothing_until_it_succeeds() {
        let (root, packs) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let store = BlobStore::open(root.path()).unwrap();
        let [a, b] = captured(&store).await;
        let len = journal_len(&store);
        let blocked = packs.path().join("all");
        fs::write(&blocked, "not a directory").unwrap();

        assert!(pack(&store, &blocked, len).is_err());
        assert_eq!(store.packed().unwrap(), 0);
        assert_eq!(store.prune().unwrap(), 0);
        assert!(object(&store, &a).exists() && object(&store, &b).exists());

        fs::remove_file(&blocked).unwrap();
        let packed = pack(&store, &blocked, len).unwrap().unwrap();
        assert_eq!((packed.revisions, packed.objects), (4, 2));
        assert_eq!(store.prune().unwrap(), 2);
        assert!(!object(&store, &a).exists() && !object(&store, &b).exists());
    }
}
