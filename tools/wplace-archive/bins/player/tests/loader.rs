//! The loader reading one timelapse in both layouts: the encoder's format-3 directory, and the
//! format-4 destination the publisher packs it into (in a `file://` bucket).

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use wpa_codec::manifest::{
    Activity, FORMAT, MANIFEST, Manifest, PageIndex, TileBounds, index_path, segment_path,
};
use wpa_codec::{PAGE_SAMPLES, SegmentWriter};
use wpa_player::loader::{Fetched, Loader};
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
