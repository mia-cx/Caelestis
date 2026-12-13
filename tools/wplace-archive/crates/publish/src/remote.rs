//! Reading a format-4 destination ([`wpa_codec::pack`]): its manifest, then chunks and
//! segments by byte range of a pack. Never lists the bucket.

use std::collections::{BTreeMap, HashMap};

use anyhow::{Context, ensure};
use bytes::Bytes;
use object_store::path::Path as Key;
use object_store::{ObjectStore, ObjectStoreExt};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use wpa_codec::manifest::{MANIFEST, index_path, segment_path};
use wpa_codec::pack::{
    self, Chunk, ChunkId, Location, PackedManifest, PackedSegment, TrendChunk, decode_chunk,
    pack_key,
};
use wpa_codec::trends::INDEX;
use wpa_pyramid::PageId;

/// One destination of a bucket: the keys under `prefix`, which is empty or ends in `/`.
pub struct Remote<'a> {
    client: &'a dyn ObjectStore,
    prefix: String,
}

/// Just a manifest's format, to tell a format-4 manifest from an older one.
#[derive(Deserialize)]
struct Format {
    #[serde(default)]
    format: u8,
}

impl<'a> Remote<'a> {
    pub fn new(client: &'a dyn ObjectStore, prefix: &str) -> Self {
        Self {
            client,
            prefix: prefix.to_owned(),
        }
    }

    /// The bucket's client.
    pub(crate) fn client(&self) -> &'a dyn ObjectStore {
        self.client
    }

    /// The bucket key of the destination's `key`.
    pub fn key(&self, key: &str) -> Key {
        Key::from(format!("{}{key}", self.prefix))
    }

    /// The object at the destination's `key`; `None` if there is none.
    pub async fn get(&self, key: &str) -> anyhow::Result<Option<Bytes>> {
        let location = self.key(key);
        let result = match self.client.get(&location).await {
            Ok(result) => result,
            Err(object_store::Error::NotFound { .. }) => return Ok(None),
            Err(error) => return Err(error).with_context(|| format!("downloading {location}")),
        };
        Ok(Some(
            result
                .bytes()
                .await
                .with_context(|| format!("downloading {location}"))?,
        ))
    }

    /// The destination's manifest; `None` if it has none yet. A manifest of another format is
    /// an error.
    pub async fn manifest(&self) -> anyhow::Result<Option<PackedManifest>> {
        let Some(bytes) = self.get(MANIFEST).await? else {
            return Ok(None);
        };
        let key = self.key(MANIFEST);
        let Format { format } =
            serde_json::from_slice(&bytes).with_context(|| format!("reading {key}"))?;
        ensure!(
            format == pack::FORMAT,
            "{key} is format {format}, not {}",
            pack::FORMAT
        );
        Ok(Some(
            serde_json::from_slice(&bytes).with_context(|| format!("reading {key}"))?,
        ))
    }

    /// The bytes at `at`.
    pub async fn read(&self, at: Location) -> anyhow::Result<Bytes> {
        let key = self.key(&pack_key(at.pack));
        if at.len == 0 {
            return Ok(Bytes::new());
        }
        let bytes = self
            .client
            .get_range(&key, at.range())
            .await
            .with_context(|| format!("downloading {key}"))?;
        ensure!(
            bytes.len() as u64 == at.len,
            "{key} ends before {}",
            at.range().end
        );
        Ok(bytes)
    }

    /// A segment's bytes: each of its parts, joined.
    pub async fn segment(&self, segment: &PackedSegment) -> anyhow::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        for at in segment.parts() {
            bytes.extend(self.read(at).await?);
        }
        Ok(bytes)
    }

    /// The chunk at `at`.
    pub async fn chunk<T: DeserializeOwned>(&self, at: Location) -> anyhow::Result<T> {
        let bytes = self.read(at).await?;
        decode_chunk(&bytes)
            .with_context(|| format!("reading the chunk at {:?} of {}", at, self.prefix))
    }
}

/// Every page and trend file `manifest` names in its destination, as the timelapse directory
/// it was uploaded from holds them: `pages/<level>/<y>/<x>/index.json` and `<n>.seg` (a
/// segment published in parts joined into one frame), and `trends/…`, by path. Downloads each
/// pack the manifest reads whole, once, and holds them all in memory; for tests and checks.
pub async fn unpack(
    remote: &Remote<'_>,
    manifest: &PackedManifest,
) -> anyhow::Result<BTreeMap<String, Vec<u8>>> {
    let mut packs = HashMap::new();
    for pack in &manifest.packs {
        let bytes = remote
            .get(&pack_key(pack.pack))
            .await?
            .with_context(|| format!("pack {} is missing", pack.pack))?;
        packs.insert(pack.pack, bytes);
    }
    let read = |at: Location| -> anyhow::Result<Vec<u8>> {
        let pack = packs
            .get(&at.pack)
            .with_context(|| format!("{at:?} is in a pack the manifest doesn't read"))?;
        let range = usize::try_from(at.offset)?..usize::try_from(at.offset + at.len)?;
        Ok(pack
            .get(range)
            .with_context(|| format!("pack {} ends before {at:?}", at.pack))?
            .to_vec())
    };
    let mut files = BTreeMap::new();
    for (key, &at) in &manifest.chunks {
        let id = ChunkId::parse(key).with_context(|| format!("a chunk key {key:?}"))?;
        let chunk: Chunk = decode_chunk(&read(at)?)?;
        for page in chunk.pages {
            let id = PageId::new(id.level, page.x, page.y);
            files.insert(index_path(id), serde_json::to_vec(&page.index())?);
            for (n, segment) in page.segments.iter().enumerate() {
                let parts = segment.parts().map(read);
                let bytes = parts.collect::<anyhow::Result<Vec<_>>>()?.concat();
                let bytes = wpa_codec::Split::new(&bytes)?.in_one_frame()?;
                files.insert(segment_path(id, n), bytes);
            }
        }
    }
    for (period, &at) in &manifest.trends {
        let chunk: TrendChunk = decode_chunk(&read(at)?)?;
        for (file, at) in chunk.files {
            files.insert(format!("trends/{period}/{file}"), read(at)?);
        }
    }
    if let Some(at) = manifest.trend_index {
        files.insert(INDEX.to_owned(), read(at)?);
    }
    Ok(files)
}
