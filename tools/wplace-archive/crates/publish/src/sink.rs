//! Writing one pack as it is built, and reading the packs a compaction merges, each as one
//! stream.

use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{Context, ensure};
use bytes::Bytes;
use futures::StreamExt;
use futures::stream::BoxStream;
use object_store::path::Path as Key;
use object_store::{
    Attribute, Attributes, GetOptions, GetRange, MultipartUpload, ObjectStore, PutMultipartOptions,
    PutOptions, PutPayload,
};
use tokio::task::JoinHandle;
use wpa_codec::pack::{Location, pack_key};

/// A pack's bytes never change, so a reader may cache them for good.
const IMMUTABLE: &str = "public, max-age=31536000, immutable";
/// Parts uploading while the next fills.
const PARTS_IN_FLIGHT: usize = 1;
/// Times a compaction source reconnects at its position before giving up.
const RECONNECTS: usize = 3;

/// Uploads one pack as it is appended to: in one PUT if it ends within a part, otherwise as a
/// multipart upload of equal parts (R2 requires that) sent as each fills, so a pack never sits
/// whole in memory or on disk.
pub(crate) struct PackSink {
    client: Arc<dyn ObjectStore>,
    key: Key,
    pack: u64,
    part: usize,
    /// Content types and caching; a directory standing in for a bucket takes none.
    attributes: Attributes,
    buf: Vec<u8>,
    len: u64,
    upload: Option<Box<dyn MultipartUpload>>,
    in_flight: Vec<JoinHandle<object_store::Result<()>>>,
}

impl PackSink {
    /// A sink for pack `pack` at `key`, cut into parts of `part` bytes.
    pub fn new(
        client: Arc<dyn ObjectStore>,
        key: Key,
        pack: u64,
        part: usize,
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
            key,
            pack,
            part,
            attributes,
            buf: Vec::new(),
            len: 0,
            upload: None,
            in_flight: Vec::new(),
        }
    }

    /// Bytes appended so far.
    pub fn len(&self) -> u64 {
        self.len
    }

    /// Append `bytes`, returning where they are.
    pub async fn append(&mut self, bytes: &[u8]) -> anyhow::Result<Location> {
        let at = Location {
            pack: self.pack,
            offset: self.len,
            len: bytes.len() as u64,
        };
        self.buf.extend_from_slice(bytes);
        self.len += at.len;
        while self.buf.len() >= self.part {
            self.send_part().await?;
        }
        Ok(at)
    }

    async fn send_part(&mut self) -> anyhow::Result<()> {
        if self.upload.is_none() {
            let options = PutMultipartOptions {
                attributes: self.attributes.clone(),
                ..Default::default()
            };
            let upload = self.client.put_multipart_opts(&self.key, options).await;
            self.upload = Some(upload.with_context(|| format!("starting {}", self.key))?);
        }
        let rest = self.buf.split_off(self.part.min(self.buf.len()));
        let part = std::mem::replace(&mut self.buf, rest);
        let upload = self.upload.as_mut().expect("started above");
        self.in_flight
            .push(tokio::spawn(upload.put_part(PutPayload::from(part))));
        while self.in_flight.len() > PARTS_IN_FLIGHT {
            self.in_flight
                .remove(0)
                .await?
                .with_context(|| format!("uploading {}", self.key))?;
        }
        Ok(())
    }

    /// Finish the upload and return the pack's size. A pack with nothing in it is never sent.
    /// A failure aborts a multipart upload, so no part lingers.
    pub async fn finish(mut self) -> anyhow::Result<u64> {
        let finished = self.try_finish().await;
        if finished.is_err() {
            self.abort().await;
        }
        finished.map(|()| self.len)
    }

    /// Give up the pack, dropping the parts sent.
    pub async fn abort(&mut self) {
        for part in std::mem::take(&mut self.in_flight) {
            let _ = part.await;
        }
        if let Some(mut upload) = self.upload.take() {
            let _ = upload.abort().await;
        }
    }

    async fn try_finish(&mut self) -> anyhow::Result<()> {
        if self.len == 0 {
            return Ok(());
        }
        if self.upload.is_none() {
            let options = PutOptions {
                attributes: self.attributes.clone(),
                ..Default::default()
            };
            let payload = PutPayload::from(std::mem::take(&mut self.buf));
            self.client
                .put_opts(&self.key, payload, options)
                .await
                .with_context(|| format!("uploading {}", self.key))?;
            return Ok(());
        }
        if !self.buf.is_empty() {
            self.send_part().await?;
        }
        for part in std::mem::take(&mut self.in_flight) {
            part.await?
                .with_context(|| format!("uploading {}", self.key))?;
        }
        let upload = self.upload.as_mut().expect("multipart");
        upload
            .complete()
            .await
            .with_context(|| format!("completing {}", self.key))?;
        Ok(())
    }
}

/// The packs a compaction merges, each read front to back in one whole-object GET. Reads must
/// come in increasing offset order per pack, as pack order guarantees; the bytes between them
/// are skipped.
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

    /// The bytes at `at`, in a merged pack.
    pub async fn read(&mut self, at: Location) -> anyhow::Result<Vec<u8>> {
        let key = Key::from(format!("{}{}", self.prefix, pack_key(at.pack)));
        let source = self
            .packs
            .get_mut(&at.pack)
            .context("reading a pack the compaction doesn't merge")?;
        ensure!(
            at.offset >= source.pos,
            "{key} read out of order: {} after {}",
            at.offset,
            source.pos
        );
        let mut out = Vec::with_capacity(at.len as usize);
        let mut reconnects = 0;
        while (out.len() as u64) < at.len {
            if source.buf.is_empty() {
                let next = match &mut source.stream {
                    Some(stream) => stream.next().await,
                    None => {
                        let options = GetOptions {
                            range: (source.pos > 0).then_some(GetRange::Offset(source.pos)),
                            ..Default::default()
                        };
                        let result = self.client.get_opts(&key, options).await;
                        source.stream = Some(
                            result
                                .with_context(|| format!("downloading {key}"))?
                                .into_stream(),
                        );
                        continue;
                    }
                };
                match next {
                    Some(Ok(bytes)) => source.buf = bytes,
                    None => {
                        anyhow::bail!("{key} ends at {}, before {}", source.pos, at.range().end)
                    }
                    Some(Err(error)) if reconnects < RECONNECTS => {
                        reconnects += 1;
                        eprintln!(
                            "wpa-publish: reconnecting to {key} at {}: {error}",
                            source.pos
                        );
                        source.stream = None;
                    }
                    Some(Err(error)) => {
                        return Err(error).with_context(|| format!("downloading {key}"));
                    }
                }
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
