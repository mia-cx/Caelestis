//! **wpa-rankings** — publishes what `wpa-leaderboards` records, for Wplace Museum to read.
//!
//! It is a process of its own that only reads the records, so nothing here can delay or lose
//! one. Each [`tick`](Publisher::tick) reads what the records gained and uploads the pictures,
//! then the packs of the days and months that changed, then the manifest naming them. The
//! manifest also says how much of each file is published, so a run that stops anywhere leaves
//! the bucket whole, and the next one carries on from there.
//!
//! Only the fields named by the types in [`boards`] and [`alliances`] are published.

pub mod alliances;
pub mod boards;
pub mod pack;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use bytes::Bytes;
use futures::{StreamExt, TryStreamExt, stream};
use object_store::ObjectStore;
use wpa_leaderboards::frames::read_frames;
use wpa_leaderboards::log::{DAY_SUFFIX, DAYS_DIR, PICTURES_FILE, Picture};

use alliances::Alliances;
use boards::Records;
use pack::{Manifest, Published};

const DATA_URL: &str = "data:image/png;base64,";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
/// Pictures uploaded at once, and before the manifest notes how far they are.
const CONCURRENCY: usize = 16;
const BATCH: usize = 4_000;

pub struct Publisher {
    /// The recorder's directory.
    records: PathBuf,
    published: Published,
    /// The bucket's manifest; `None` until it is read.
    manifest: Option<Manifest>,
    /// The day still growing, as far as it was read, to not read it again.
    days: BTreeMap<String, Records>,
    alliances: Alliances,
}

/// What a tick uploaded.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Sent {
    pub pictures: usize,
    pub packs: usize,
    pub bytes: u64,
}

impl Publisher {
    /// Publish the records in `records` to `client`; `local` when that is a directory. A
    /// replaced pack is deleted after `keep` ([`pack::KEEP`]).
    pub fn new(records: &Path, client: Arc<dyn ObjectStore>, local: bool, keep: Duration) -> Self {
        Self {
            records: records.to_owned(),
            published: Published::new(client, local, keep),
            manifest: None,
            days: BTreeMap::new(),
            alliances: Alliances::new(records),
        }
    }

    /// Publish everything recorded since the last tick. After an error, the next tick does all
    /// of it again.
    pub async fn tick(&mut self) -> anyhow::Result<Sent> {
        let before = match self.manifest.take() {
            Some(manifest) => manifest,
            None => self.published.manifest().await?,
        };
        // After an error, the next tick reads the bucket's own again.
        let (manifest, sent) = self.publish(&before).await?;
        self.manifest = Some(manifest);
        Ok(sent)
    }

    async fn publish(&mut self, before: &Manifest) -> anyhow::Result<(Manifest, Sent)> {
        let (mut manifest, mut sent) = (before.clone(), Sent::default());
        self.alliances.update(before)?;
        // Sized before the pictures are read: the recorder writes pictures first, so every one a
        // day names up to its size here is among them.
        let days: Vec<_> = records(&self.records, DAYS_DIR)?
            .into_iter()
            .filter(|(name, _, len)| before.read.get(name) != Some(len) || self.is_late(before, name))
            .collect();
        self.publish_pictures(&mut manifest, &mut sent).await?;
        let images: Vec<_> = self.alliances.new_images.iter().cloned().collect();
        for images in images.chunks(CONCURRENCY) {
            let images = images.iter().map(|hash| Ok((hash.clone(), self.alliances.image(hash)?))).collect::<anyhow::Result<Vec<_>>>()?;
            self.put_pictures(images, &mut sent).await?;
        }

        if let Some(from) = self.alliances.changed_from {
            for (month, part, pack) in self.alliances.encode(from)? {
                if before.months.get(&month) != Some(&part) {
                    self.put_pack(&part.pack, pack, &mut sent).await?;
                    manifest.months.insert(month, part);
                }
            }
        }
        manifest.read.extend(self.alliances.read.clone());
        manifest.unusable.extend(self.alliances.blank.iter().cloned());
        for (name, path, len) in &days {
            let mut records = self.days.remove(name).unwrap_or_default();
            records.update(path, *len)?;
            // A frame still being written adds nothing yet.
            if manifest.read.get(name) == Some(&records.read) && !self.is_late(before, name) {
                self.days.insert(name.clone(), records);
                continue;
            }
            let (day, packs) = records.encode(&self.alliances, &manifest.unusable)?;
            let old = before.days.get(date(name)).cloned().unwrap_or_default();
            for (pack, bytes) in packs {
                if ![&old.world, &old.regions].into_iter().flatten().any(|old| old.pack == pack) {
                    self.put_pack(&pack, bytes, &mut sent).await?;
                }
            }
            manifest.days.insert(date(name).to_owned(), day);
            manifest.read.insert(name.clone(), records.read);
            manifest.start.boards = manifest.start.boards.into_iter().chain(records.complete()).min();
            manifest.end = manifest.end.max(records.end);
            // Only the newest day still grows, but for a few lines just after its end.
            self.days.retain(|other, _| other > name);
            self.days.insert(name.clone(), records);
        }
        manifest.start.alliances = self.alliances.start();
        manifest.end = manifest.end.max(self.alliances.end);
        if manifest != *before {
            self.published.put_manifest(&manifest).await?;
        }
        self.alliances.new_images.clear();
        self.alliances.changed_from = None;
        self.alliances.new_pictures.clear();
        self.published.clean(&manifest).await?;
        Ok((manifest, sent))
    }

    /// Whether a picture that the published day `name` lacks has turned up.
    fn is_late(&self, manifest: &Manifest, name: &str) -> bool {
        let lacks = manifest.days.get(date(name)).map_or(&[][..], |day| &day.lacks);
        lacks.iter().any(|&(alliance, version)| self.alliances.turned_up(alliance, version))
    }

    /// Upload the players' pictures recorded since `manifest`, noting in the bucket's after each
    /// batch how far they are.
    async fn publish_pictures(&self, manifest: &mut Manifest, sent: &mut Sent) -> anyhow::Result<()> {
        let path = self.records.join(PICTURES_FILE);
        if !path.exists() {
            return Ok(());
        }
        loop {
            let from = manifest.read.get(PICTURES_FILE).copied().unwrap_or(0);
            let (mut batch, mut unusable) = (Vec::new(), Vec::new());
            let read = read_frames(&path, from, u64::MAX, |line| {
                let Picture { hash, picture } = serde_json::from_slice(line)?;
                let png = picture.strip_prefix(DATA_URL).and_then(|data| BASE64_STANDARD.decode(data).ok());
                match png.filter(|png| png.starts_with(PNG)) {
                    Some(png) => batch.push((hash, Bytes::from(png))),
                    None => unusable.push(hash),
                }
                Ok(batch.len() < BATCH)
            })?;
            if read == from {
                return Ok(());
            }
            self.put_pictures(batch, sent).await?;
            manifest.read.insert(PICTURES_FILE.to_owned(), read);
            manifest.unusable.extend(unusable);
            if read < fs::metadata(&path)?.len() {
                self.published.put_manifest(manifest).await?;
            }
        }
    }

    async fn put_pictures(&self, pictures: Vec<(String, Bytes)>, sent: &mut Sent) -> anyhow::Result<()> {
        sent.pictures += pictures.len();
        sent.bytes += pictures.iter().map(|(_, png)| png.len() as u64).sum::<u64>();
        stream::iter(pictures)
            .map(|(hash, png)| async move { self.published.put_picture(&hash, png).await })
            .buffer_unordered(CONCURRENCY)
            .try_collect()
            .await
    }

    async fn put_pack(&self, name: &str, pack: Bytes, sent: &mut Sent) -> anyhow::Result<()> {
        sent.packs += 1;
        sent.bytes += pack.len() as u64;
        self.published.put_pack(name, pack).await
    }
}

/// The date in the name of a day's file.
fn date(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

/// Say that a line can't be used, without its content: it may hold private fields.
fn skip(path: &Path) {
    eprintln!("{}: skipping a line that can't be read", path.display());
}

/// The record files in the folder `kind` of `dir`, oldest first: each one's name in the
/// manifest (`days/2026-12-26`), path and size.
fn records(dir: &Path, kind: &str) -> anyhow::Result<Vec<(String, PathBuf, u64)>> {
    let folder = dir.join(kind);
    if !folder.exists() {
        return Ok(Vec::new());
    }
    let mut files = Vec::new();
    for entry in fs::read_dir(&folder).with_context(|| format!("listing {}", folder.display()))? {
        let entry = entry?;
        let name = entry.file_name();
        if let Some(day) = name.to_string_lossy().strip_suffix(DAY_SUFFIX) {
            files.push((format!("{kind}/{day}"), entry.path(), entry.metadata()?.len()));
        }
    }
    files.sort();
    Ok(files)
}
