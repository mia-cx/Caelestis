//! The loader reading one timelapse in both layouts: the encoder's format-3 directory, and the
//! format-4 destination the publisher packs it into (in a `file://` bucket, or served over
//! HTTP).

mod common;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use common::{Server, wait_until};
use wpa_codec::manifest::{
    Activity, FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_codec::pack::{
    Chunk, Location, PACKS, Pack, PackedManifest, TrendChunk, decode_chunk, encode_chunk, pack_key,
};
use wpa_codec::trends::{Grain, INDEX, Measure, TrendIndex, block_path, encode_rows};
use wpa_codec::{PAGE_SAMPLES, SegmentWriter};
use wpa_player::loader::{Fetched, Loader, RETRY};
use wpa_publish::{Bucket, Uploader};
use wpa_pyramid::PageId;

const PALETTE: [[u8; 4]; 4] = [
    [0, 0, 0, 0],
    [255, 0, 0, 255],
    [0, 255, 0, 255],
    [0, 0, 255, 255],
];

/// A level-0 page's samples: stripes that shift with `seed`.
fn state(seed: usize) -> Vec<u8> {
    (0..PAGE_SAMPLES)
        .map(|i| ((i / 1000 / 50 + seed) % 4) as u8)
        .collect()
}

/// A format-3 directory of a 4×4 block of level-0 pages, each with two segments.
fn directory(dir: &Path, pages: &[PageId]) {
    for (i, &page) in pages.iter().enumerate() {
        let mut segments = Vec::new();
        for n in 0..2 {
            let start = 1_000 * (n as u64 + 1);
            let mut writer = SegmentWriter::new(start, &state(i + n), &PALETTE).unwrap();
            writer.push(start + 500, &state(i + n + 1)).unwrap();
            let path = dir.join(segment_path(page, n));
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, writer.encode().unwrap()).unwrap();
            segments.push([start, start + 500]);
        }
        fs::write(
            dir.join(index_path(page)),
            serde_json::to_vec(&PageIndex { segments }).unwrap(),
        )
        .unwrap();
    }
    let manifest = Manifest {
        format: FORMAT,
        palette: PALETTE.to_vec(),
        start_ms: 1_000,
        end_ms: 2_500,
        tiles: TileBounds {
            x: [0, 2047],
            y: [0, 2047],
        },
        activity: Activity {
            bucket_ms: 60_000,
            counts: Vec::new(),
        },
        unwatched: Vec::new(),
        journal_offset: 1,
        source: None,
    };
    fs::write(dir.join(MANIFEST), serde_json::to_vec(&manifest).unwrap()).unwrap();
}

/// Drain `loader` until `done` says so.
fn drain_until(loader: &mut Loader, mut take: impl FnMut(Fetched), done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        for fetched in loader.drain() {
            take(fetched);
        }
        if done() && !loader.busy() {
            return;
        }
        assert!(Instant::now() < deadline, "the loader never finished");
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// Each page's index, and each segment's samples at its end, as `base` loads them asking for
/// `pages` and then every segment they have, as the player does in one frame; and the
/// requests that took.
type Loaded = (
    BTreeMap<PageId, PageIndex>,
    BTreeMap<(PageId, usize), Vec<u8>>,
    usize,
);

fn load(base: &Path, pages: &[PageId]) -> Loaded {
    let mut loader = Loader::new(base.to_str().unwrap(), || {});
    loader.manifest();
    let manifest = std::cell::Cell::new(false);
    drain_until(
        &mut loader,
        |fetched| manifest.set(matches!(fetched, Fetched::Manifest(Ok(Some(_)))) || manifest.get()),
        || manifest.get(),
    );

    let mut indexes = BTreeMap::new();
    for &page in pages {
        loader.index(page);
    }
    let found = std::cell::RefCell::new(BTreeMap::new());
    drain_until(
        &mut loader,
        |fetched| {
            let Fetched::Index(page, index) = fetched else {
                panic!("only indexes asked for")
            };
            found.borrow_mut().insert(page, index.unwrap());
        },
        || found.borrow().len() == pages.len(),
    );
    for (page, index) in found.into_inner() {
        let index = index.expect("every page has history");
        for n in 0..index.segments.len() {
            loader.segment(page, n);
        }
        indexes.insert(page, index);
    }
    let wanted: usize = indexes.values().map(|index| index.segments.len()).sum();
    let samples = std::cell::RefCell::new(BTreeMap::new());
    drain_until(
        &mut loader,
        |fetched| {
            let Fetched::Segment(page, n, decoder) = fetched else {
                panic!("only segments asked for")
            };
            let mut decoder = decoder.unwrap().unwrap();
            decoder.seek(u64::MAX);
            samples
                .borrow_mut()
                .insert((page, n), decoder.state().to_vec());
        },
        || samples.borrow().len() == wanted,
    );
    (indexes, samples.into_inner(), loader.requests())
}

/// Criterion: a viewport of neighbouring pages in one pack takes three requests, the
/// manifest, its chunk and one run of segments, where the directory takes one per file, and
/// decodes the same.
#[test]
fn a_viewport_of_packed_pages_takes_three_requests_and_decodes_as_the_directory() {
    let block: Vec<PageId> = (0..16)
        .map(|i| PageId::new(0, 10 + i % 4, 20 + i / 4))
        .collect();
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    directory(encoded.path(), &block);
    let destination = Bucket {
        endpoint: format!("file://{}", bucket.path().display()),
        name: "timelapse".to_owned(),
        access_key_id: String::new(),
        secret_access_key: String::new(),
    };
    Uploader::new(encoded.path().to_owned(), destination)
        .unwrap()
        .upload()
        .unwrap();

    // Three columns and two rows of the block: two runs of Morton order, with a page not in
    // view between them.
    let viewport: Vec<PageId> = block
        .iter()
        .copied()
        .filter(|page| page.x < 13 && page.y < 22)
        .collect();
    assert_eq!(viewport.len(), 6);
    let (packed_indexes, packed, packed_requests) =
        load(&bucket.path().join("timelapse"), &viewport);
    let (indexes, samples, requests) = load(encoded.path(), &viewport);
    assert_eq!(packed_indexes, indexes);
    assert!(packed == samples, "the layouts decode differently");
    assert_eq!(packed.len(), 12);
    assert_eq!(requests, 1 + 6 + 12, "a file each");
    assert_eq!(
        packed_requests, 3,
        "the manifest, the chunk and one run of segments"
    );
}

/// A `file://` bucket at `root` for the uploader.
fn bucket_at(root: &Path) -> Bucket {
    Bucket {
        endpoint: format!("file://{}", root.display()),
        name: "timelapse".to_owned(),
        access_key_id: String::new(),
        secret_access_key: String::new(),
    }
}

/// Every segment entry of every chunk the destination at `root` names, as JSON.
fn chunk_entries(root: &Path) -> Vec<Vec<u64>> {
    let manifest: PackedManifest =
        serde_json::from_slice(&fs::read(root.join(MANIFEST)).unwrap()).unwrap();
    let mut entries = Vec::new();
    for at in manifest.chunks.values() {
        let pack = fs::read(root.join(pack_key(at.pack))).unwrap();
        let chunk: serde_json::Value =
            decode_chunk(&pack[at.offset as usize..at.range().end as usize]).unwrap();
        for page in chunk["pages"].as_array().unwrap() {
            for segment in page["segments"].as_array().unwrap() {
                entries.push(serde_json::from_value(segment.clone()).unwrap());
            }
        }
    }
    entries
}

/// Criteria: a destination whose segments are each in one place, its chunks' entries five
/// numbers each, as every destination published before segments went up in parts, loads as
/// the directory. Once events added to the pages' segments go up as frames in a second pack,
/// each segment joined from its parts in both packs loads as the directory decodes it too, at
/// a request per run of each pack.
#[test]
fn segments_in_parts_across_packs_load_as_the_directory() {
    let block: Vec<PageId> = (0..16)
        .map(|i| PageId::new(0, 10 + i % 4, 20 + i / 4))
        .collect();
    let viewport: Vec<PageId> = block.iter().copied().filter(|p| p.x < 13 && p.y < 22).collect();
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let destination = bucket.path().join("timelapse");
    directory(encoded.path(), &block);
    let uploader = Uploader::new(encoded.path().to_owned(), bucket_at(bucket.path())).unwrap();
    uploader.upload().unwrap();
    assert!(chunk_entries(&destination).iter().all(|entry| entry.len() == 5));
    assert!(load(&destination, &viewport).1 == load(encoded.path(), &viewport).1);

    // The encoder appends an event to each page's last segment, then publishes to a later end.
    let end_ms = 3_000;
    for (i, &page) in block.iter().enumerate() {
        let path = encoded.path().join(segment_path(page, 1));
        let mut writer = SegmentWriter::resume(&fs::read(&path).unwrap(), &PALETTE).unwrap();
        writer.push(2_600 + i as u64, &state(i + 7)).unwrap();
        fs::write(&path, writer.encode().unwrap()).unwrap();
        let path = encoded.path().join(index_path(page));
        let mut index: PageIndex = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        index.segments[1][1] = writer.end_ms();
        fs::write(path, serde_json::to_vec(&index).unwrap()).unwrap();
    }
    let path = encoded.path().join(MANIFEST);
    let mut manifest: Manifest = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    manifest.end_ms = end_ms;
    fs::write(&path, serde_json::to_vec(&manifest).unwrap()).unwrap();
    uploader.upload().unwrap();
    let parts: Vec<usize> = chunk_entries(&destination).iter().map(|e| (e.len() - 2) / 3).collect();
    assert!(parts.contains(&2), "the last segments are in two parts: {parts:?}");

    let (packed_indexes, packed, packed_requests) = load(&destination, &viewport);
    let (indexes, samples, _) = load(encoded.path(), &viewport);
    assert_eq!(packed_indexes, indexes);
    assert!(packed == samples, "the layouts decode differently");
    assert_eq!(
        packed_requests, 4,
        "the manifest, the chunk, and a run of segments in each pack"
    );
}

/// The trend index and a block file of the trend dataset, as `base` loads them: the bytes,
/// and the requests that took.
fn load_trends(base: &Path, block: &str) -> (TrendIndex, Vec<u8>, usize) {
    let mut loader = Loader::new(base.to_str().unwrap(), || {});
    loader.manifest();
    loader.trend_index();
    loader.trend(block.to_owned());
    let (index, bytes) = (std::cell::RefCell::new(None), std::cell::RefCell::new(None));
    drain_until(
        &mut loader,
        |fetched| match fetched {
            Fetched::Manifest(manifest) => assert!(manifest.unwrap().is_some()),
            Fetched::TrendIndex(found) => *index.borrow_mut() = found.unwrap(),
            Fetched::Trend(path, found) => {
                assert_eq!(path, block);
                *bytes.borrow_mut() = found.unwrap();
            }
            _ => panic!("only the manifest and trends asked for"),
        },
        || index.borrow().is_some() && bytes.borrow().is_some(),
    );
    (index.into_inner().unwrap(), bytes.into_inner().unwrap(), loader.requests())
}

/// The heatmap reads the trend dataset alike from a directory and from the packs it is
/// published into: the index from where the manifest names it, a block file through its
/// period's trend chunk.
#[test]
fn trend_files_read_the_same_packed_as_in_a_directory() {
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    directory(encoded.path(), &[PageId::new(0, 10, 20)]);
    let index = TrendIndex { pixels_from_ms: Some(86_400_000), ..TrendIndex::default() };
    let block = block_path(Measure::Overpaints, Grain::Day, "1970-01-02", 3, 0, 0);
    let rows = encode_rows([(7, 42), (300, 9)]);
    for (path, bytes) in [(INDEX.to_owned(), serde_json::to_vec(&index).unwrap()), (block.clone(), rows.clone())] {
        let path = encoded.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
    let destination = Bucket {
        endpoint: format!("file://{}", bucket.path().display()),
        name: "timelapse".to_owned(),
        access_key_id: String::new(),
        secret_access_key: String::new(),
    };
    Uploader::new(encoded.path().to_owned(), destination).unwrap().upload().unwrap();

    let (packed_index, packed_rows, packed_requests) = load_trends(&bucket.path().join("timelapse"), &block);
    let (dir_index, dir_rows, _) = load_trends(encoded.path(), &block);
    assert_eq!((&packed_index, &packed_rows), (&index, &rows));
    assert_eq!((dir_index, dir_rows), (index, rows));
    assert_eq!(packed_requests, 4, "the manifest, the index, the period's chunk and the block");
}

/// Republish the destination at `root` so that every pack it read from is retired: each
/// moves to a new number, which the manifest and its chunks name, and the old ones are gone.
fn retire(root: &Path) {
    let path = root.join(MANIFEST);
    let mut manifest: PackedManifest = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let by = manifest.upload + 1;
    let moved = |at: Location| Location { pack: at.pack + by, ..at };
    let read = |at: Location| {
        let pack = fs::read(root.join(pack_key(at.pack))).unwrap();
        pack[at.offset as usize..at.range().end as usize].to_vec()
    };
    // The chunks, naming the moved packs, go in a pack of their own.
    let chunks = 2 * by;
    let mut pack = Vec::new();
    let mut append = |bytes: Vec<u8>| {
        let at = Location { pack: chunks, offset: pack.len() as u64, len: bytes.len() as u64 };
        pack.extend(bytes);
        at
    };
    for at in manifest.chunks.values_mut() {
        let mut chunk: Chunk = decode_chunk(&read(*at)).unwrap();
        for segment in chunk.pages.iter_mut().flat_map(|page| &mut page.segments) {
            segment.at = moved(segment.at);
            segment.frames.iter_mut().for_each(|frame| *frame = moved(*frame));
        }
        *at = append(encode_chunk(&chunk).unwrap());
    }
    for at in manifest.trends.values_mut() {
        let mut chunk: TrendChunk = decode_chunk(&read(*at)).unwrap();
        chunk.files.values_mut().for_each(|file| *file = moved(*file));
        *at = append(encode_chunk(&chunk).unwrap());
    }
    manifest.trend_index = manifest.trend_index.map(moved);
    for old in &mut manifest.packs {
        let new = old.pack + by;
        fs::rename(root.join(pack_key(old.pack)), root.join(pack_key(new))).unwrap();
        old.pack = new;
    }
    manifest.packs.push(Pack { pack: chunks, size: pack.len() as u64, live: pack.len() as u64 });
    fs::write(root.join(pack_key(chunks)), pack).unwrap();
    manifest.upload = chunks;
    fs::write(path, serde_json::to_vec(&manifest).unwrap()).unwrap();
}

/// Drain `loader` until `count` fetches land, and return them.
fn fetch(loader: &mut Loader, count: usize) -> Vec<Fetched> {
    let landed = std::cell::RefCell::new(Vec::new());
    drain_until(loader, |fetched| landed.borrow_mut().push(fetched), || landed.borrow().len() == count);
    landed.into_inner()
}

/// Two pages and a trend block (its path, and its rows) published to the bucket at `bucket`, in
/// packs of about a segment each, so each page's segments come in a request of their own; and
/// a loader of it that has read the manifest, the trend index and both page indexes.
fn published(encoded: &Path, bucket: &Path) -> ([PageId; 2], String, Vec<u8>, Loader) {
    let pages = [PageId::new(0, 10, 20), PageId::new(0, 11, 20)];
    directory(encoded, &pages);
    let block = block_path(Measure::Overpaints, Grain::Day, "1970-01-02", 3, 0, 0);
    let rows = encode_rows([(7, 42)]);
    for (path, bytes) in [(INDEX.to_owned(), serde_json::to_vec(&TrendIndex::default()).unwrap()), (block.clone(), rows.clone())] {
        let path = encoded.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
    Uploader::new(encoded.to_owned(), bucket_at(bucket)).unwrap().pack_size(600).upload().unwrap();

    let mut loader = Loader::new(bucket.join("timelapse").to_str().unwrap(), || {});
    loader.manifest();
    loader.trend_index();
    pages.iter().for_each(|&page| loader.index(page));
    assert!(fetch(&mut loader, 4).iter().all(|fetched| match fetched {
        Fetched::Manifest(Ok(Some(_))) | Fetched::TrendIndex(Ok(Some(_))) => true,
        Fetched::Index(_, Ok(Some(index))) => index.segments.len() == 2,
        _ => false,
    }));
    (pages, block, rows, loader)
}

/// Criterion: a reader holding a manifest whose packs a republish retired reads on through the
/// new manifest, for every request that was in flight against the old one, for trend files as
/// for segments, and again after a second republish. A pack the manifest names that is gone
/// for good fails the request rather than retrying it forever.
#[test]
fn a_reader_reads_on_through_republishes_that_retire_its_packs() {
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (pages, block, rows, mut loader) = published(encoded.path(), bucket.path());
    let destination = bucket.path().join("timelapse");

    for n in 0..2 {
        retire(&destination);
        pages.iter().for_each(|&page| loader.segment(page, n));
        loader.trend(block.clone());
        for fetched in fetch(&mut loader, 3) {
            match fetched {
                Fetched::Segment(page, _, decoder) => {
                    assert!(decoder.unwrap().is_some(), "{page:?} segment {n} after republish {n}")
                }
                Fetched::Trend(_, bytes) => assert_eq!(bytes.unwrap(), Some(rows.clone())),
                _ => panic!("only segments and a trend file asked for"),
            }
        }
    }

    for pack in fs::read_dir(destination.join(PACKS)).unwrap() {
        fs::remove_file(pack.unwrap().path()).unwrap();
    }
    loader.segment(pages[0], 0);
    let [Fetched::Segment(_, _, result)] = &fetch(&mut loader, 1)[..] else { panic!("a segment asked for") };
    assert!(result.is_err(), "a pack gone for good fails its segment");
}

/// Criterion: a reader asking only for trend files, every page it shows already in, reads on
/// through a republish that retires their packs.
#[test]
fn a_trend_only_reader_reads_on_through_a_republish() {
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (_, block, rows, mut loader) = published(encoded.path(), bucket.path());
    retire(&bucket.path().join("timelapse"));
    loader.trend(block);
    let [Fetched::Trend(_, bytes)] = &fetch(&mut loader, 1)[..] else { panic!("a trend file asked for") };
    assert_eq!(bytes.as_ref().unwrap(), &Some(rows));
}

/// Criterion: after a pack gone for good failed what needed it, a republish that retires the
/// reader's packs once the retry delay has passed is read through again.
#[test]
fn a_reader_reads_on_through_a_republish_after_a_pack_went_missing() {
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (pages, _, _, mut loader) = published(encoded.path(), bucket.path());
    let destination = bucket.path().join("timelapse");
    let (packs, aside) = (destination.join(PACKS), bucket.path().join("aside"));
    fs::rename(&packs, &aside).unwrap();
    fs::create_dir(&packs).unwrap();
    loader.segment(pages[0], 0);
    let [Fetched::Segment(_, _, result)] = &fetch(&mut loader, 1)[..] else { panic!("a segment asked for") };
    assert!(result.is_err(), "every pack is gone");

    fs::remove_dir(&packs).unwrap();
    fs::rename(&aside, &packs).unwrap();
    retire(&destination);
    std::thread::sleep(RETRY);
    loader.segment(pages[0], 0);
    let [Fetched::Segment(_, _, result)] = &fetch(&mut loader, 1)[..] else { panic!("a segment asked for") };
    assert!(result.as_ref().unwrap().is_some(), "the republished segment loads");
}

/// Criterion: when the manifest fetched again still names packs that are gone, every request
/// waiting on them fails, segments and page indexes in several chunks alike, after one fetch
/// of the manifest rather than one each.
#[test]
fn requests_for_packs_gone_for_good_fail_after_one_manifest_fetch() {
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    // Two pages in one chunk, and two more in a chunk each.
    let pages = [PageId::new(0, 10, 20), PageId::new(0, 11, 20), PageId::new(0, 70, 20), PageId::new(0, 140, 20)];
    directory(encoded.path(), &pages);
    Uploader::new(encoded.path().to_owned(), bucket_at(bucket.path())).unwrap().pack_size(600).upload().unwrap();
    let destination = bucket.path().join("timelapse");
    let mut loader = Loader::new(destination.to_str().unwrap(), || {});
    loader.manifest();
    loader.index(pages[0]);
    loader.index(pages[1]);
    assert_eq!(fetch(&mut loader, 3).len(), 3);

    let packs = destination.join(PACKS);
    fs::remove_dir_all(&packs).unwrap();
    fs::create_dir(&packs).unwrap();
    let before = loader.requests();
    loader.segment(pages[0], 0);
    loader.segment(pages[1], 0);
    loader.index(pages[2]);
    loader.index(pages[3]);
    for fetched in fetch(&mut loader, 4) {
        match fetched {
            Fetched::Segment(_, _, result) => assert!(result.is_err()),
            Fetched::Index(_, result) => assert!(result.is_err()),
            _ => panic!("only segments and indexes asked for"),
        }
    }
    // Two segments and two chunks; the manifest; then the three chunks again under it.
    assert_eq!(loader.requests() - before, 8);
}

/// Criterion: a page index whose chunk failed to load is fetched again when asked again, so a
/// passing failure never sticks for the session.
#[test]
fn a_failed_chunk_is_fetched_again_when_asked_again() {
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let page = PageId::new(0, 10, 20);
    directory(encoded.path(), &[page]);
    Uploader::new(encoded.path().to_owned(), bucket_at(bucket.path())).unwrap().upload().unwrap();
    let destination = bucket.path().join("timelapse");
    let mut loader = Loader::new(destination.to_str().unwrap(), || {});
    loader.manifest();
    assert!(matches!(&fetch(&mut loader, 1)[..], [Fetched::Manifest(Ok(Some(_)))]));

    // Every pack unreadable: a directory where each file was.
    let packs = destination.join(PACKS);
    let aside = bucket.path().join("aside");
    fs::rename(&packs, &aside).unwrap();
    fs::create_dir(&packs).unwrap();
    for pack in fs::read_dir(&aside).unwrap() {
        fs::create_dir(packs.join(pack.unwrap().file_name())).unwrap();
    }
    loader.index(page);
    assert!(matches!(&fetch(&mut loader, 1)[..], [Fetched::Index(_, Err(_))]));

    fs::remove_dir_all(&packs).unwrap();
    fs::rename(&aside, &packs).unwrap();
    loader.index(page);
    assert!(matches!(&fetch(&mut loader, 1)[..], [Fetched::Index(_, Ok(Some(_)))]));
}

/// A page published to the bucket at `bucket`, then republished with an event appended to its
/// last segment, which goes up in a second pack: segment 0 lies in the first pack, segment 1
/// in both. Returns the page, the destination, and the second pack.
fn in_two_packs(encoded: &Path, bucket: &Path) -> (PageId, PathBuf, u64) {
    let page = PageId::new(0, 10, 20);
    directory(encoded, &[page]);
    let uploader = Uploader::new(encoded.to_owned(), bucket_at(bucket)).unwrap();
    uploader.upload().unwrap();
    let path = encoded.join(segment_path(page, 1));
    let mut writer = SegmentWriter::resume(&fs::read(&path).unwrap(), &PALETTE).unwrap();
    writer.push(2_600, &state(7)).unwrap();
    fs::write(&path, writer.encode().unwrap()).unwrap();
    let index = PageIndex { segments: vec![[1_000, 1_500], [2_000, writer.end_ms()]] };
    fs::write(encoded.join(index_path(page)), serde_json::to_vec(&index).unwrap()).unwrap();
    let path = encoded.join(MANIFEST);
    let mut manifest: Manifest = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    manifest.end_ms = 3_000;
    fs::write(&path, serde_json::to_vec(&manifest).unwrap()).unwrap();
    uploader.upload().unwrap();
    let destination = bucket.join("timelapse");
    let entries = chunk_entries(&destination);
    let [.., later, _, _] = entries.iter().find(|entry| entry.len() == 8).unwrap()[..] else { unreachable!() };
    (page, destination, later)
}

/// Criterion: a segment whose bytes all came in decodes even when a request for another
/// segment's later part failed beside it.
#[test]
fn a_failed_range_fails_only_the_segments_with_parts_in_it() {
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (page, destination, later) = in_two_packs(encoded.path(), bucket.path());
    let pack = destination.join(pack_key(later));
    let bytes = fs::read(&pack).unwrap();
    // The pack holding segment 1's later part unreadable (a directory where it was), or gone.
    for gone in [false, true] {
        let mut loader = Loader::new(destination.to_str().unwrap(), || {});
        loader.manifest();
        loader.index(page);
        assert_eq!(fetch(&mut loader, 2).len(), 2);
        fs::remove_file(&pack).unwrap();
        if !gone {
            fs::create_dir(&pack).unwrap();
        }
        loader.segment(page, 0);
        loader.segment(page, 1);
        for fetched in fetch(&mut loader, 2) {
            match fetched {
                Fetched::Segment(_, 0, decoder) => assert!(decoder.unwrap().is_some(), "segment 0 is all in"),
                Fetched::Segment(_, 1, decoder) => assert!(decoder.is_err(), "segment 1's later part failed"),
                _ => panic!("only segments asked for"),
            }
        }
        let _ = fs::remove_dir(&pack);
        fs::write(&pack, &bytes).unwrap();
    }
}

/// Criterion: a segment whose bytes all came in decodes while a request for another
/// segment's later part is still in flight: one slow read holds back only the segments with
/// parts in it.
#[test]
fn a_slow_range_holds_back_only_the_segments_with_parts_in_it() {
    let (encoded, bucket) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (page, destination, later) = in_two_packs(encoded.path(), bucket.path());
    let slow = pack_key(later);
    let server = Server::new(destination, move |path| path == slow);
    let mut loader = Loader::new(&server.url, || {});
    loader.manifest();
    loader.index(page);
    assert_eq!(fetch(&mut loader, 2).len(), 2);

    server.holding(true);
    loader.segment(page, 0);
    loader.segment(page, 1);
    let mut landed = Vec::new();
    wait_until("a segment lands", || {
        landed.extend(loader.drain());
        !landed.is_empty()
    });
    let [Fetched::Segment(_, 0, decoder)] = &landed[..] else {
        panic!("segment 0 alone, while segment 1's later part is held")
    };
    assert!(decoder.as_ref().unwrap().is_some());
    assert_eq!(server.held(), [pack_key(later)]);
    server.holding(false);
    let [Fetched::Segment(_, 1, decoder)] = &fetch(&mut loader, 1)[..] else { panic!("segment 1") };
    assert!(decoder.as_ref().unwrap().is_some());
}
