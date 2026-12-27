//! What the bucket holds under [`PREFIX`]: a manifest, packs of chunks, and pictures.
//! `docs/rankings.md` describes them for readers.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Write;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Context;
use bytes::Bytes;
use flate2::Compression;
use flate2::write::GzEncoder;
use futures::TryStreamExt;
use object_store::path::Path as Key;
use object_store::{Attribute, Attributes, ObjectStore, ObjectStoreExt, PutOptions};
use serde::{Deserialize, Serialize};

/// Everything published is under this folder of the bucket.
pub const PREFIX: &str = "rankings";
/// A manifest of another format counts as none, so everything is published again.
pub const FORMAT: u32 = 1;
/// How long a pack outlives the last manifest naming it, for readers still holding that one.
pub const KEEP: Duration = Duration::from_secs(60 * 60);
const IMMUTABLE: &str = "public, max-age=31536000, immutable";
/// Matches the CDN's cache rule for `.json`.
const MANIFEST_CACHING: &str = "public, max-age=60";

/// Names everything published. It goes up last, so all it names is there.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Manifest {
    pub format: u32,
    pub start: Start,
    /// The newest record's time, in Unix milliseconds.
    pub end: u64,
    /// By UTC day, the boards' chunks.
    pub days: BTreeMap<String, Day>,
    /// By UTC month, the alliances' chunks: the headquarters, then each bucket of alliances.
    pub months: BTreeMap<String, Part>,
    /// How many bytes of each file of records are published. This and what follows is for the
    /// publisher alone.
    pub read: BTreeMap<String, u64>,
    /// Images left out, by hash: players' pictures that Wplace gave as a link or that are no PNG,
    /// and headquarters canvases with nothing painted on them.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub unusable: BTreeSet<String>,
}

/// The first moment of each kind with something to show, in Unix milliseconds: when every
/// worldwide board had been answered, and the first sweep of the headquarters. `None` until then.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Start {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boards: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alliances: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Day {
    /// A chunk per worldwide board, in the order of [`crate::boards::WORLD`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub world: Option<Part>,
    /// One chunk, which says where in the pack each block of regions is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub regions: Option<Part>,
    /// The alliances' pictures on the day's boards that weren't recorded yet, by alliance and
    /// version. When one is, the day is published again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lacks: Vec<(u32, u64)>,
}

/// Consecutive chunks of a pack: chunk `n` is its bytes `at[n]..at[n + 1]`.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Part {
    pub pack: String,
    pub at: Vec<u64>,
}

/// A pack being filled.
#[derive(Default)]
pub struct Pack(Vec<u8>);

impl Pack {
    /// Append `chunk` as gzipped JSON, and return where it ends.
    pub fn push(&mut self, chunk: &impl Serialize) -> anyhow::Result<u64> {
        // `mtime` stays 0, so the same records always make the same pack.
        let mut gzip = GzEncoder::new(&mut self.0, Compression::best());
        serde_json::to_writer(&mut gzip, chunk)?;
        gzip.flush()?;
        gzip.finish()?;
        Ok(self.len())
    }

    pub fn len(&self) -> u64 {
        self.0.len() as u64
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The pack's name, from its content, and its bytes.
    pub fn finish(self) -> (String, Bytes) {
        (blake3::hash(&self.0).to_hex()[..16].to_owned(), self.0.into())
    }
}

/// The published files' folder of a bucket.
pub struct Published {
    client: Arc<dyn ObjectStore>,
    /// A directory standing in for a bucket takes no content types or caching.
    local: bool,
    keep: Duration,
    /// When each pack the manifest doesn't name was first seen.
    unnamed: HashMap<Key, Instant>,
}

impl Published {
    pub fn new(client: Arc<dyn ObjectStore>, local: bool, keep: Duration) -> Self {
        Self { client, local, keep, unnamed: HashMap::new() }
    }

    pub async fn manifest(&self) -> anyhow::Result<Manifest> {
        let key = Key::from(format!("{PREFIX}/manifest.json"));
        let bytes = match self.client.get(&key).await {
            Ok(found) => found.bytes().await?,
            Err(object_store::Error::NotFound { .. }) => return Ok(Manifest { format: FORMAT, ..Manifest::default() }),
            Err(error) => return Err(error).with_context(|| format!("downloading {key}")),
        };
        #[derive(Deserialize)]
        struct Format {
            format: u32,
        }
        let Format { format } = serde_json::from_slice(&bytes).with_context(|| format!("reading {key}"))?;
        if format != FORMAT {
            return Ok(Manifest { format: FORMAT, ..Manifest::default() });
        }
        serde_json::from_slice(&bytes).with_context(|| format!("reading {key}"))
    }

    async fn put(&self, name: &str, body: Bytes, content_type: &'static str, caching: &'static str) -> anyhow::Result<()> {
        let key = Key::from(format!("{PREFIX}/{name}"));
        let attributes = match self.local {
            true => Attributes::new(),
            false => Attributes::from_iter([(Attribute::ContentType, content_type), (Attribute::CacheControl, caching)]),
        };
        let options = PutOptions { attributes, ..PutOptions::default() };
        self.client.put_opts(&key, body.into(), options).await.with_context(|| format!("uploading {key}"))?;
        Ok(())
    }

    pub async fn put_manifest(&self, manifest: &Manifest) -> anyhow::Result<()> {
        self.put("manifest.json", serde_json::to_vec(manifest)?.into(), "application/json", MANIFEST_CACHING).await
    }

    pub async fn put_pack(&self, name: &str, pack: Bytes) -> anyhow::Result<()> {
        self.put(&format!("packs/{name}.pack"), pack, "application/octet-stream", IMMUTABLE).await
    }

    pub async fn put_picture(&self, hash: &str, png: Bytes) -> anyhow::Result<()> {
        self.put(&format!("pictures/{hash}.png"), png, "image/png", IMMUTABLE).await
    }

    /// Delete each pack `manifest` hasn't named for [`KEEP`]: replaced ones, and those an upload
    /// that failed left behind.
    pub async fn clean(&mut self, manifest: &Manifest) -> anyhow::Result<()> {
        let parts = manifest.days.values().flat_map(|day| [&day.world, &day.regions]).flatten().chain(manifest.months.values());
        let named: std::collections::HashSet<_> = parts.map(|part| Key::from(format!("{PREFIX}/packs/{}.pack", part.pack))).collect();
        let packs = Key::from(format!("{PREFIX}/packs"));
        let there: Vec<_> = self.client.list(Some(&packs)).try_collect().await.context("listing packs")?;
        let mut unnamed = HashMap::new();
        for key in there.into_iter().map(|pack| pack.location).filter(|key| !named.contains(key)) {
            let since = self.unnamed.get(&key).copied().unwrap_or_else(Instant::now);
            if since.elapsed() >= self.keep {
                self.client.delete(&key).await.with_context(|| format!("deleting {key}"))?;
            } else {
                unnamed.insert(key, since);
            }
        }
        self.unnamed = unnamed;
        Ok(())
    }
}
