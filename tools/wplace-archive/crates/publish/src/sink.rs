//! Writing packs as they are built, each at most [`MAX_PACK`], and reading the packs a
//! compaction merges, streaming consecutive reads.

use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{Context, ensure};
use bytes::Bytes;
use futures::StreamExt;
use futures::stream::BoxStream;
use object_store::path::Path as Key;
use object_store::{
    Attribute, Attributes, GetOptions, GetRange, ObjectStore, PutOptions, PutPayload, PutPayloadMut,
};
use tokio::task::JoinHandle;
use wpa_codec::pack::{Location, Pack, pack_key};

use crate::remote::Remote;

/// The most bytes a pack holds: 32 MiB. Readers reach the bucket through Cloudflare's CDN, and
/// a Range read into a pack it hasn't cached waits while Cloudflare fills the pack from R2 up
/// to that offset. A read 460 MB into a 500 MB pack took 7–8 s, one near its
/// start 0.2 s. Smaller packs cost a PUT
/// each, about 150 for a 5 GB upload, which R2 bills at a few dollars per million.
pub const MAX_PACK: u64 = 32 << 20;
/// A pack's bytes never change, so a reader may cache them for good.
const IMMUTABLE: &str = "public, max-age=31536000, immutable";
/// The buffer a pack fills grows by blocks of this size, never copying what it holds.
const BLOCK: usize = 4 << 20;
/// Times a compaction source reconnects at its position before giving up.
const RECONNECTS: usize = 3;

/// Writes consecutive packs, numbered up from the first, each one PUT of at most its size
/// limit. A pack fills in memory and goes up when the next thing appended wouldn't fit, while
/// the next fills: two packs in memory at most.
pub(crate) struct PackWriter {
    client: Arc<dyn ObjectStore>,
    /// The destination's folder.
    prefix: String,
    max: u64,
    /// Content types and caching; a directory standing in for a bucket takes none.
    attributes: Attributes,
    /// The open pack's number and bytes.
    pack: u64,
    buf: PutPayloadMut,
    /// Space left between the compressed indexes and the data.
    padding: u64,
    /// The packs sent, oldest first.
    sent: Vec<Pack>,
    in_flight: Option<JoinHandle<anyhow::Result<()>>>,
}

impl PackWriter {
    /// Packs of at most `max` bytes in the destination at `prefix`, numbered from `first`.
    pub fn new(
        client: Arc<dyn ObjectStore>,
        prefix: &str,
        first: u64,
        max: u64,
        local: bool,
    ) -> Self {
        let attributes = match local {
            true => Attributes::new(),
            false => Attributes::from_iter([
                (Attribute::ContentType, "application/octet-stream"),
                (Attribute::CacheControl, IMMUTABLE),
            ]),
        };
        Self {
            client,
            prefix: prefix.to_owned(),
            max,
            attributes,
            pack: first,
            buf: PutPayloadMut::new().with_block_size(BLOCK),
            padding: 0,
            sent: Vec::new(),
            in_flight: None,
        }
    }

    /// Bytes appended so far, to every pack.
    pub fn len(&self) -> u64 {
        self.sent.iter().map(|pack| pack.size).sum::<u64>() + self.buf.content_length() as u64
    }

    /// Whether `len` more bytes fit in the open pack.
    pub fn fits(&self, len: u64) -> bool {
        self.buf.content_length() as u64 + len <= self.max
    }

    /// The only pack whose data can still move to make room for index chunks.
    pub fn current(&self) -> u64 {
        self.pack
    }

    /// Set aside the open pack's data while writing its index prefix.
    pub fn take_data(&mut self) -> PutPayload {
        std::mem::replace(&mut self.buf, PutPayloadMut::new().with_block_size(BLOCK)).freeze()
    }

    /// Restore the data at the offset the chunks name, without copying it. Compression
    /// may have saved a few bytes when the offsets changed.
    pub fn restore_data(&mut self, data: PutPayload, offset: u64) {
        self.padding = offset - self.buf.content_length() as u64;
        if self.padding > 0 {
            self.buf.extend_from_slice(&vec![0; self.padding as usize]);
        }
        for block in data {
            self.buf.push(block);
        }
    }

    /// Append `bytes`, starting the next pack first if they don't fit in this one, and return
    /// where they are. Nothing larger than a pack fits anywhere.
    pub async fn append(&mut self, bytes: &[u8]) -> anyhow::Result<Location> {
        let len = bytes.len() as u64;
        ensure!(
            len <= self.max,
            "{len} bytes don't fit in a pack of at most {}",
            self.max
        );
        if !self.fits(len) {
            self.cut().await?;
        }
        let at = Location {
            pack: self.pack,
            offset: self.buf.content_length() as u64,
            len,
        };
        self.buf.extend_from_slice(bytes);
        Ok(at)
    }

    /// Send the open pack, unless it is empty, and start the next. Returns the pack sent.
    pub async fn cut(&mut self) -> anyhow::Result<Option<Pack>> {
        if self.buf.is_empty() {
            return Ok(None);
        }
        self.flush().await?;
        let buf = self.take_data();
        let size = buf.content_length() as u64;
        let key = Key::from(format!("{}{}", self.prefix, pack_key(self.pack)));
        let (client, options) = (
            self.client.clone(),
            PutOptions {
                attributes: self.attributes.clone(),
                ..PutOptions::default()
            },
        );
        self.in_flight = Some(tokio::spawn(async move {
            client
                .put_opts(&key, buf, options)
                .await
                .with_context(|| format!("uploading {key}"))?;
            Ok(())
        }));
        let pack = Pack {
            pack: self.pack,
            size,
            live: size - std::mem::take(&mut self.padding),
        };
        self.sent.push(pack);
        self.pack += 1;
        Ok(Some(pack))
    }

    /// Wait for the packs sent to be up.
    pub async fn flush(&mut self) -> anyhow::Result<()> {
        match self.in_flight.take() {
            Some(put) => put.await?,
            None => Ok(()),
        }
    }

    /// Send the open pack and wait for every pack to be up. Returns the packs written, oldest
    /// first: none if nothing was appended.
    pub async fn finish(mut self) -> anyhow::Result<Vec<Pack>> {
        self.cut().await?;
        self.flush().await?;
        Ok(self.sent)
    }
}

/// The packs a compaction merges. Stream each pack once in page order, skipping garbage.
/// Older packs have the levels in reverse order, so reopen those at each level boundary.
pub(crate) struct Sources {
    client: Arc<dyn ObjectStore>,
    prefix: String,
    packs: HashMap<u64, Source>,
}

#[derive(Default)]
struct Source {
    /// The offset of `buf`'s first byte.
    pos: u64,
    buf: Bytes,
    stream: Option<BoxStream<'static, object_store::Result<Bytes>>>,
}

impl Source {
    /// Take the pack's next bytes into `buf`, opening its stream at `pos` if it has none. A
    /// stream that fails reopens there, `reconnects` counting how often, up to
    /// [`RECONNECTS`]. The pack `key` must run past `end`.
    async fn refill(
        &mut self,
        client: &dyn ObjectStore,
        key: &Key,
        end: u64,
        reconnects: &mut usize,
    ) -> anyhow::Result<()> {
        loop {
            let Some(stream) = &mut self.stream else {
                let options = GetOptions {
                    range: (self.pos > 0).then_some(GetRange::Offset(self.pos)),
                    ..Default::default()
                };
                let result = client.get_opts(key, options).await;
                let result = result.with_context(|| format!("downloading {key}"))?;
                self.stream = Some(result.into_stream());
                continue;
            };
            match stream.next().await {
                Some(Ok(bytes)) => {
                    self.buf = bytes;
                    return Ok(());
                }
                None => anyhow::bail!("{key} ends at {}, before {end}", self.pos),
                Some(Err(error)) if *reconnects < RECONNECTS => {
                    *reconnects += 1;
                    eprintln!(
                        "wpa-publish: reconnecting to {key} at {}: {error}",
                        self.pos
                    );
                    self.stream = None;
                }
                Some(Err(error)) => {
                    return Err(error).with_context(|| format!("downloading {key}"));
                }
            }
        }
    }
}

impl Sources {
    pub fn new(
        client: Arc<dyn ObjectStore>,
        prefix: &str,
        packs: impl IntoIterator<Item = u64>,
    ) -> Self {
        let packs = packs
            .into_iter()
            .map(|pack| (pack, Source::default()))
            .collect();
        Self {
            client,
            prefix: prefix.to_owned(),
            packs,
        }
    }

    /// Whether `pack` is one of those merged.
    pub fn contains(&self, pack: u64) -> bool {
        self.packs.contains_key(&pack)
    }

    /// Stream merged packs. For an isolated part of a fragmented segment in a pack
    /// we otherwise keep, fetch just that range.
    pub async fn read(&mut self, at: Location) -> anyhow::Result<Vec<u8>> {
        let Some(source) = self.packs.get_mut(&at.pack) else {
            let remote = Remote::new(&*self.client, &self.prefix);
            return Ok(remote.read(at).await?.to_vec());
        };
        let key = Key::from(format!("{}{}", self.prefix, pack_key(at.pack)));
        if source.stream.is_none() || at.offset < source.pos {
            *source = Source {
                pos: at.offset,
                ..Source::default()
            };
        }
        let mut out = Vec::with_capacity(at.len as usize);
        let mut reconnects = 0;
        while (out.len() as u64) < at.len {
            if source.buf.is_empty() {
                let end = at.range().end;
                source
                    .refill(&*self.client, &key, end, &mut reconnects)
                    .await?;
                continue;
            }
            let skip = at
                .offset
                .saturating_sub(source.pos)
                .min(source.buf.len() as u64) as usize;
            let take = (at.len - out.len() as u64).min((source.buf.len() - skip) as u64) as usize;
            let consumed = source.buf.split_to(skip + take);
            out.extend_from_slice(&consumed[skip..]);
            source.pos += (skip + take) as u64;
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use object_store::local::LocalFileSystem;

    #[tokio::test]
    async fn compaction_reads_an_older_fine_first_pack_in_coarse_first_order() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("packs")).unwrap();
        std::fs::write(dir.path().join(pack_key(1)), b"fine..coarse..trends").unwrap();
        let bucket = LocalFileSystem::new_with_prefix(dir.path()).unwrap();
        let mut sources = Sources::new(Arc::new(bucket), "", [1]);
        for (offset, expected) in [(6, "coarse"), (0, "fine"), (14, "trends")] {
            let at = Location::from([1, offset, expected.len() as u64]);
            assert_eq!(sources.read(at).await.unwrap(), expected.as_bytes());
        }
    }
}
