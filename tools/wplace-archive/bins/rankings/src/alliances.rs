//! Every alliance's history: read from the records, and written as a pack per month.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::hash::Hash;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::Context;
use bytes::Bytes;
use pulldown_cmark::{Event, Parser, TagEnd};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use wpa_contracts::CANVAS_TILES;
use wpa_leaderboards::alliance_log::{ALLIANCES_DIR, Line, image_path};
use wpa_leaderboards::clock::rfc3339;
use wpa_leaderboards::frames::read_frames;

use crate::pack::{Manifest, Pack, Part};
use crate::{records, skip};

/// Chunks a month's alliances are split into, by id modulo this.
const BUCKETS: u32 = 128;
const TILE_PIXELS: f64 = 1000.0;

/// The fields read of a headquarters on the map. **What isn't in these types stays private.**
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pin {
    alliance_id: u32,
    #[serde(default)]
    alliance_name: String,
    #[serde(default)]
    avatar_seed: String,
    picture_version_id: Option<u64>,
    latitude: f64,
    longitude: f64,
}

/// The fields read of a profile, which also holds a Discord invite.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    description_mode: String,
    #[serde(default)]
    pixels_painted: u64,
    #[serde(default)]
    members: u32,
    created_at: String,
    #[serde(default)]
    avatar_seed: String,
    headquarters: Option<Anchor>,
}

#[derive(Deserialize)]
struct Anchor {
    latitude: f64,
    longitude: f64,
}

/// Nothing is read of a headquarters' state.
#[derive(Deserialize)]
struct Canvas {}

/// What seldom changes about an alliance.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Profile {
    name: String,
    description: String,
    created: u64,
    seed: String,
    at: Option<[u32; 2]>,
    picture: String,
    banner: String,
    /// The headquarters' canvas; none while nothing is painted on it.
    canvas: String,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct Headquarters {
    name: String,
    at: [u32; 2],
    picture: u64,
    seed: String,
}

/// One record of an alliance; without a profile, it had ended.
#[derive(Clone, Copy)]
struct Record {
    at: u64,
    profile: Option<u32>,
    pixels: u64,
    members: u32,
}

struct Sweep {
    at: u64,
    all: bool,
    found: Vec<(u32, u32)>,
    gone: Vec<u32>,
}

/// Distinct values, numbered as they come.
struct Table<T> {
    values: Vec<T>,
    numbers: HashMap<T, u32>,
}

impl<T: Clone + Eq + Hash> Table<T> {
    fn new() -> Self {
        Self { values: Vec::new(), numbers: HashMap::new() }
    }

    fn number(&mut self, value: T) -> u32 {
        *self.numbers.entry(value).or_insert_with_key(|value| {
            self.values.push(value.clone());
            u32::try_from(self.values.len() - 1).expect("under 4 billion values")
        })
    }
}

/// All records of alliances, as far as they were read.
pub struct Alliances {
    dir: PathBuf,
    /// How much of each file is in here.
    pub read: BTreeMap<String, u64>,
    /// The newest record's time.
    pub end: u64,
    records: BTreeMap<u32, Vec<Record>>,
    profiles: Table<Profile>,
    sweeps: Vec<Sweep>,
    pins: Table<Headquarters>,
    /// Each alliance's pictures by version.
    pictures: HashMap<u32, BTreeMap<u64, String>>,
    /// Images named by records, and whether each is there.
    images: HashMap<String, bool>,
    /// Images to upload, and the earliest time of a record that isn't published.
    pub new_images: BTreeSet<String>,
    /// Images left out: those the manifest says, and canvases found blank since.
    pub blank: BTreeSet<String>,
    pub changed_from: Option<u64>,
    /// The first version of each alliance's picture that turned up since the last publish.
    pub new_pictures: HashMap<u32, u64>,
}

impl Alliances {
    pub fn new(dir: &Path) -> Self {
        Self {
            dir: dir.to_owned(),
            read: BTreeMap::new(),
            end: 0,
            records: BTreeMap::new(),
            profiles: Table::new(),
            sweeps: Vec::new(),
            pins: Table::new(),
            pictures: HashMap::new(),
            images: HashMap::new(),
            new_images: BTreeSet::new(),
            blank: BTreeSet::new(),
            changed_from: None,
            new_pictures: HashMap::new(),
        }
    }

    /// Read what the records gained since the last call. Those past what `manifest` published
    /// count as new.
    pub fn update(&mut self, manifest: &Manifest) -> anyhow::Result<()> {
        self.blank.extend(manifest.unusable.iter().cloned());
        for (name, path, len) in records(&self.dir, ALLIANCES_DIR)? {
            let from = self.read.get(&name).copied().unwrap_or(0);
            let published = manifest.read.get(&name).copied().unwrap_or(0);
            if from == len {
                continue;
            }
            // Up to what is published, then beyond it.
            let mut read = from;
            for new in [false, true] {
                if !new && read >= published {
                    continue;
                }
                read = read_frames(&path, read, if new { len } else { published }, |line| {
                    if self.line(line, new).is_err() {
                        skip(&path);
                    }
                    Ok(true)
                })?;
            }
            self.read.insert(name, read);
        }
        self.records.values_mut().for_each(|records| records.sort_by_key(|record| record.at));
        Ok(())
    }

    fn line(&mut self, line: &[u8], new: bool) -> anyhow::Result<()> {
        let at = match serde_json::from_slice(line)? {
            Line::<Pin, Answer, Canvas>::Sweep { headquarters, all, gone, at, .. } => {
                let found = headquarters.into_iter().map(|pin| {
                    let place = Headquarters {
                        name: pin.alliance_name,
                        at: pixel(pin.latitude, pin.longitude),
                        picture: pin.picture_version_id.unwrap_or(0),
                        seed: pin.avatar_seed,
                    };
                    (pin.alliance_id, self.pins.number(place))
                }).collect();
                self.sweeps.push(Sweep { at, all, found, gone });
                at
            }
            Line::Profile { alliance, at, profile, images, .. } => {
                if let Some(picture) = &images.picture
                    && self.stored(&picture.hash, new)
                {
                    let before = self.pictures.entry(alliance).or_default().insert(picture.v, picture.hash.clone());
                    if new && before.is_none() {
                        let first = self.new_pictures.entry(alliance).or_insert(picture.v);
                        *first = picture.v.min(*first);
                    }
                }
                let mut hash = |image: Option<wpa_leaderboards::alliance_log::Image>| {
                    image.map(|image| image.hash).filter(|hash| self.stored(hash, new)).unwrap_or_default()
                };
                let (picture, banner) = (hash(images.picture), hash(images.banner));
                let canvas = images.canvas.filter(|canvas| !self.is_blank(&canvas.hash, new)).map(|canvas| canvas.hash);
                let canvas = canvas.filter(|canvas| self.stored(canvas, new)).unwrap_or_default();
                let created = milliseconds(&profile.created_at)?;
                let (pixels, members) = (profile.pixels_painted, profile.members);
                let profile = self.profiles.number(Profile {
                    description: plain(&profile.description, profile.description_mode == "markdown"),
                    name: profile.name,
                    created,
                    seed: profile.avatar_seed,
                    at: profile.headquarters.map(|at| pixel(at.latitude, at.longitude)),
                    picture,
                    banner,
                    canvas,
                });
                self.records.entry(alliance).or_default().push(Record { at, profile: Some(profile), pixels, members });
                at
            }
            Line::Gone { alliance, at, .. } => {
                self.records.entry(alliance).or_default().push(Record { at, profile: None, pixels: 0, members: 0 });
                at
            }
            Line::Gap { .. } => return Ok(()),
        };
        self.end = self.end.max(at);
        if new {
            self.changed_from = Some(self.changed_from.map_or(at, |from| from.min(at)));
        }
        Ok(())
    }

    /// When the headquarters were first swept.
    pub fn start(&self) -> Option<u64> {
        self.sweeps.iter().map(|sweep| sweep.at).min()
    }

    /// Whether nothing is painted on the canvas `hash`. Each is only looked at once, while new;
    /// the manifest remembers the blank ones, which are the same few images again and again.
    fn is_blank(&mut self, hash: &str, new: bool) -> bool {
        let unseen = new && !self.blank.contains(hash) && !self.images.contains_key(hash);
        if unseen && fs::read(image_path(&self.dir, hash)).is_ok_and(|png| !is_painted(&png)) {
            self.blank.insert(hash.to_owned());
        }
        self.blank.contains(hash)
    }

    /// Whether the image `hash` is among the records, so it can be published. It is uploaded when
    /// first named by a line that isn't published: most name the same image as the day before.
    fn stored(&mut self, hash: &str, new: bool) -> bool {
        if let Some(there) = self.images.get(hash) {
            return *there;
        }
        let there = image_path(&self.dir, hash).exists();
        self.images.insert(hash.to_owned(), there);
        if !there {
            eprintln!("image {hash} is missing from the records; publishing without it");
        } else if new {
            self.new_images.insert(hash.to_owned());
        }
        there
    }

    pub fn image(&self, hash: &str) -> anyhow::Result<Bytes> {
        let path = image_path(&self.dir, hash);
        Ok(fs::read(&path).with_context(|| format!("reading {}", path.display()))?.into())
    }

    /// An alliance's picture at `version`, or until that is recorded, the one before it.
    /// `None` for version 0, which is no picture.
    pub fn picture(&self, alliance: u32, version: u64) -> Option<&str> {
        let versions = self.pictures.get(&alliance).filter(|_| version > 0)?;
        versions.range(..=version).next_back().map(|(_, hash)| hash.as_str())
    }

    /// Whether the picture of `alliance` at exactly `version` is recorded.
    pub fn has(&self, alliance: u32, version: u64) -> bool {
        self.pictures.get(&alliance).is_some_and(|versions| versions.contains_key(&version))
    }

    /// Whether one of the new pictures is what [`picture`](Self::picture) now gives for `version`
    /// of `alliance`.
    pub fn turned_up(&self, alliance: u32, version: u64) -> bool {
        self.new_pictures.get(&alliance).is_some_and(|first| *first <= version)
    }

    /// The packs of each month with a record from `from` on, or with a headquarters whose
    /// alliance's picture turned up. A month starts with the last record
    /// before it of each alliance, so it answers for all of its days.
    pub fn encode(&self, from: u64) -> anyhow::Result<Vec<(String, Part, Bytes)>> {
        let stays = self.stays();
        let late = stays.iter().filter(|(_, _, id, pin)| self.turned_up(*id, self.pins.values[*pin as usize].picture));
        let from = late.map(|(from, ..)| *from).min().map_or(from, |late| late.min(from));
        let times = self.records.values().flatten().map(|record| record.at).chain(self.sweeps.iter().map(|sweep| sweep.at));
        let months: BTreeSet<_> = times.filter(|at| *at >= from).map(month).collect();
        let since = self.start();
        months.into_iter().map(|month| {
            let span = span(&month)?;
            let (mut pack, mut at) = (Pack::default(), vec![0]);
            at.push(match since {
                Some(since) => pack.push(&self.headquarters(&span, since, &stays))?,
                None => 0,
            });
            for bucket in 0..BUCKETS {
                let chunk: BTreeMap<_, _> = self.records.iter()
                    .filter(|(id, _)| **id % BUCKETS == bucket)
                    .filter_map(|(id, records)| Some((id, self.history(&span, records)?)))
                    .collect();
                at.push(if chunk.is_empty() { pack.len() } else { pack.push(&chunk)? });
            }
            let (name, bytes) = pack.finish();
            Ok((month, Part { pack: name, at }, bytes))
        }).collect()
    }

    /// An alliance's profiles during `span`, and its records as time, profile, pixels and
    /// members. -1 for a profile is an alliance that ended.
    fn history(&self, span: &Range<u64>, records: &[Record]) -> Option<Value> {
        let start = records.partition_point(|record| record.at < span.start);
        let end = records.partition_point(|record| record.at < span.end);
        let carried = start.checked_sub(1).filter(|before| records[*before].profile.is_some());
        let mut profiles = Table::new();
        let rows: Vec<_> = records[carried.unwrap_or(start)..end].iter().map(|record| {
            let profile = record.profile.map_or(-1, |profile| i64::from(profiles.number(profile)));
            json!([record.at, profile, record.pixels, record.members])
        }).collect();
        let profiles: Vec<_> = profiles.values.into_iter().map(|profile| {
            let Profile { name, description, created, seed, at, picture, banner, canvas } = &self.profiles.values[profile as usize];
            let seed = if picture.is_empty() { seed } else { "" };
            json!([name, description, created, seed, picture, banner, at, canvas])
        }).collect();
        (!rows.is_empty()).then(|| json!([profiles, rows]))
    }

    /// Each stretch of time a headquarters stayed the same, in the order they began: from, to,
    /// alliance and headquarters.
    fn stays(&self) -> Vec<(u64, u64, u32, u32)> {
        let mut sweeps: Vec<_> = self.sweeps.iter().collect();
        sweeps.sort_by_key(|sweep| sweep.at);
        let (mut stays, mut open) = (Vec::new(), BTreeMap::<u32, (u64, u32)>::new());
        for sweep in sweeps {
            let found: BTreeMap<_, _> = sweep.found.iter().copied().collect();
            let gone: Vec<_> = match sweep.all {
                true => open.keys().filter(|id| !found.contains_key(id)).copied().collect(),
                false => sweep.gone.clone(),
            };
            for id in gone {
                if let Some((from, pin)) = open.remove(&id) {
                    stays.push((from, sweep.at, id, pin));
                }
            }
            for (id, pin) in found {
                if open.get(&id).is_some_and(|(_, open)| *open == pin) {
                    continue;
                }
                if let Some((from, before)) = open.insert(id, (sweep.at, pin)) {
                    stays.push((from, sweep.at, id, before));
                }
            }
        }
        stays.extend(open.into_iter().map(|(id, (from, pin))| (from, u64::MAX, id, pin)));
        // Not by their end, which comes later: a page can then tell that nothing changed.
        stays.sort_unstable_by_key(|&(from, _, id, _)| (from, id));
        stays
    }

    /// The headquarters there were during `span`.
    fn headquarters(&self, span: &Range<u64>, since: u64, stays: &[(u64, u64, u32, u32)]) -> Stays {
        let rows = stays.iter().filter(|(from, to, ..)| *from < span.end && *to > span.start).map(|&(from, to, id, pin)| {
            let Headquarters { name, at: [x, y], picture, seed } = &self.pins.values[pin as usize];
            let picture = self.picture(id, *picture).unwrap_or_default();
            // One that ends later is still open here, so a past month never changes.
            let ends = if to < span.end { to } else { 0 };
            let seed = if picture.is_empty() { seed } else { "" };
            let mut row = vec![json!(id), json!(name), json!(x), json!(y), json!(picture), json!(seed), json!(from), json!(ends)];
            row.extend(self.pixels(id, from.max(span.start), to.min(span.end)).into_iter().flatten().flatten().map(Value::from));
            row
        }).collect();
        Stays { since, headquarters: rows }
    }

    /// What an alliance had painted by `from`, once for all the time until `to`: enough to rank
    /// by, and small. Without a profile by then, what its first one says, and when that was.
    fn pixels(&self, alliance: u32, from: u64, to: u64) -> Option<[Option<u64>; 2]> {
        let mut records = self.records.get(&alliance)?.iter().filter(|record| record.profile.is_some());
        let before = records.clone().take_while(|record| record.at <= from).last();
        match before {
            Some(record) => Some([Some(record.pixels), None]),
            None => records.next().filter(|record| record.at < to).map(|record| [Some(record.pixels), Some(record.at)]),
        }
    }
}

#[derive(Serialize)]
struct Stays {
    /// When the first sweep ever was; nothing is known before.
    since: u64,
    headquarters: Vec<Vec<Value>>,
}

/// Whether any pixel of `png` isn't transparent. One that can't be read has none to show.
fn is_painted(png: &[u8]) -> bool {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
    decoder.set_transformations(png::Transformations::ALPHA | png::Transformations::STRIP_16);
    let Ok(mut reader) = decoder.read_info() else { return false };
    let pixel = reader.output_color_type().0.samples();
    while let Ok(Some(row)) = reader.next_row() {
        if row.data().chunks_exact(pixel).any(|pixel| pixel[pixel.len() - 1] != 0) {
            return true;
        }
    }
    false
}

/// `2026-12`.
fn month(at: u64) -> String {
    rfc3339(at)[..7].to_owned()
}

/// The times in `month`.
fn span(month: &str) -> anyhow::Result<Range<u64>> {
    let (year, number) = month.split_once('-').context("a month")?;
    let next = match number.parse::<u32>()? {
        12 => format!("{}-01", year.parse::<u32>()? + 1),
        number => format!("{year}-{:02}", number + 1),
    };
    let start = |month: &str| milliseconds(&format!("{month}-01T00:00:00Z"));
    Ok(start(month)?..start(&next)?)
}

/// An RFC 3339 time in Unix milliseconds.
fn milliseconds(time: &str) -> anyhow::Result<u64> {
    let time = humantime::parse_rfc3339(time).with_context(|| format!("reading the time {time:?}"))?;
    Ok(u64::try_from(time.duration_since(UNIX_EPOCH)?.as_millis())?)
}

/// The canvas pixel at a place: Web Mercator, as Wplace's tiles.
fn pixel(latitude: f64, longitude: f64) -> [u32; 2] {
    let side = f64::from(CANVAS_TILES) * TILE_PIXELS;
    let x = (longitude + 180.0) / 360.0;
    let y = (1.0 - latitude.to_radians().tan().asinh() / std::f64::consts::PI) / 2.0;
    // The cast stops at 0, and at the last pixel.
    [x, y].map(|part| ((part * side) as u32).min(side as u32 - 1))
}

/// A description as plain text: Markdown's text, a line per block.
fn plain(description: &str, markdown: bool) -> String {
    if !markdown {
        return description.trim().to_owned();
    }
    let mut text = String::new();
    for event in Parser::new(description) {
        match event {
            Event::Text(part) | Event::Code(part) | Event::Html(part) | Event::InlineHtml(part) => text.push_str(&part),
            Event::SoftBreak | Event::HardBreak | Event::Rule => text.push('\n'),
            Event::End(TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::Item | TagEnd::CodeBlock | TagEnd::HtmlBlock) if !text.ends_with('\n') => text.push('\n'),
            _ => {}
        }
    }
    text.trim().to_owned()
}
