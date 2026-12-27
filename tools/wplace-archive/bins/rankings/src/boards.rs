//! One day's leaderboards: read from the records, and written as chunks.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use wpa_leaderboards::frames::read_frames;

use crate::alliances::Alliances;
use crate::skip;
use crate::pack::{Day, Pack, Part};

/// The worldwide boards, in the order of their chunks.
pub const WORLD: [&str; 16] = [
    "player/today", "player/week", "player/month", "player/all-time",
    "alliance/today", "alliance/week", "alliance/month", "alliance/all-time",
    "country/today", "country/week", "country/month", "country/all-time",
    "region/today/0", "region/week/0", "region/month/0", "region/all-time/0",
];
/// Regions along each side of the canvas, and of a block, whose boards share a chunk.
const REGIONS: u32 = 512;
const BLOCK: u32 = 8;

/// What is read of a line; other lines have no `rows`.
#[derive(Deserialize)]
struct Line {
    at: u64,
    board: Option<String>,
    rows: Option<Vec<Row>>,
}

/// The fields published of a row. **A field missing here stays private**: rows also hold
/// `discord` and `discordId`, and whatever Wplace adds.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    id: u32,
    pixels_painted: u64,
    #[serde(default)]
    name: String,
    #[serde(default)]
    avatar_seed: String,
    #[serde(default)]
    picture: String,
    #[serde(default)]
    picture_version_id: u64,
    #[serde(default)]
    alliance_id: u32,
    #[serde(default)]
    alliance_name: String,
    #[serde(default)]
    equipped_flag: u32,
    #[serde(default)]
    country_id: u32,
    #[serde(default)]
    number: u32,
}

/// Who a row is about. A player who changes name or picture is another entrant.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Entrant {
    Player { id: u32, name: String, picture: String, seed: String, alliance: u32, alliance_name: String, country: u32 },
    Alliance { id: u32, name: String, picture: u64, seed: String },
    Country { id: u32 },
    Region { id: u32, name: String, country: u32 },
}

/// A board's answers: when, and each row's entrant and pixels in rank order.
type Answers = Vec<(u64, Vec<(u32, u64)>)>;

/// The boards of one day's file, as far as it was read.
#[derive(Default)]
pub struct Records {
    /// How much of the file is in here.
    pub read: u64,
    /// The newest answer's time.
    pub end: u64,
    boards: BTreeMap<String, Answers>,
    entrants: Vec<Entrant>,
    numbers: HashMap<Entrant, u32>,
}

impl Records {
    /// Read what the file at `path` gained since the last call, up to the byte `until`.
    pub fn update(&mut self, path: &Path, until: u64) -> anyhow::Result<()> {
        let from = self.read;
        self.read = read_frames(path, from, until, |line| {
            let Ok(line) = serde_json::from_slice::<Line>(line) else {
                skip(path);
                return Ok(true);
            };
            let Line { at, board: Some(board), rows: Some(rows) } = line else { return Ok(true) };
            let kind = kind(&board);
            let rows = rows.into_iter().map(|row| (self.number(entrant(kind, &row)), row.pixels_painted)).collect();
            self.boards.entry(board).or_default().push((at, rows));
            self.end = self.end.max(at);
            Ok(true)
        })?;
        Ok(())
    }

    /// From when on every worldwide board had an answer, if each has one.
    pub fn complete(&self) -> Option<u64> {
        let first = |board| self.boards.get(board)?.iter().map(|(at, _)| *at).min();
        WORLD.into_iter().map(first).collect::<Option<Vec<_>>>()?.into_iter().max()
    }

    fn number(&mut self, entrant: Entrant) -> u32 {
        *self.numbers.entry(entrant).or_insert_with_key(|entrant| {
            self.entrants.push(entrant.clone());
            u32::try_from(self.entrants.len() - 1).expect("a day has under 4 billion entrants")
        })
    }

    /// The day's packs, with pictures of alliances from `alliances`, and none of `unusable`.
    pub fn encode(&self, alliances: &Alliances, unusable: &BTreeSet<String>) -> anyhow::Result<(Day, Vec<(String, bytes::Bytes)>)> {
        let lacks: BTreeSet<_> = self.entrants.iter().filter_map(|entrant| match entrant {
            Entrant::Alliance { id, picture: version @ 1.., .. } if !alliances.has(*id, *version) => Some((*id, *version)),
            _ => None,
        }).collect();
        let (mut day, mut packs) = (Day { lacks: lacks.into_iter().collect(), ..Day::default() }, Vec::new());
        let mut world = (Pack::default(), vec![0]);
        for board in WORLD {
            let end = match self.boards.get(board) {
                Some(answers) => world.0.push(&self.chunk([(board, answers)], alliances, unusable))?,
                None => world.0.len(),
            };
            world.1.push(end);
        }
        if !world.0.is_empty() {
            let (pack, bytes) = world.0.finish();
            day.world = Some(Part { pack: pack.clone(), at: world.1 });
            packs.push((pack, bytes));
        }

        let mut blocks: BTreeMap<u32, Vec<(&str, &Answers)>> = BTreeMap::new();
        for (board, answers) in &self.boards {
            // `region/players/4212/today` becomes `players/4212`.
            let name = board.strip_prefix("region/").and_then(|board| board.strip_suffix("/today"));
            let Some((_, id)) = name.and_then(|name| name.split_once('/')) else { continue };
            let Ok(id) = id.parse::<u32>() else { continue };
            let block = id / REGIONS / BLOCK * (REGIONS / BLOCK) + id % REGIONS / BLOCK;
            blocks.entry(block).or_default().push((name.unwrap_or_default(), answers));
        }
        if !blocks.is_empty() {
            let (mut pack, mut index) = (Pack::default(), BTreeMap::new());
            for (block, boards) in blocks {
                let start = pack.len();
                index.insert(block, [start, pack.push(&self.chunk(boards, alliances, unusable))?]);
            }
            let start = pack.len();
            let end = pack.push(&index)?;
            let (name, bytes) = pack.finish();
            day.regions = Some(Part { pack: name.clone(), at: vec![start, end] });
            packs.push((name, bytes));
        }
        Ok((day, packs))
    }

    /// `boards` and their entrants, numbered anew.
    fn chunk<'a>(
        &self,
        boards: impl IntoIterator<Item = (&'a str, &'a Answers)>,
        alliances: &Alliances,
        unusable: &BTreeSet<String>,
    ) -> Chunk {
        let (mut numbers, mut chunk) = (HashMap::new(), Chunk::default());
        for (name, answers) in boards {
            let mut answers: Vec<_> = answers.iter().collect();
            answers.sort_by_key(|(at, _)| *at);
            let mut board = (Vec::new(), Vec::new());
            let mut before = None;
            for (at, rows) in answers {
                board.0.push(*at);
                board.1.push(match before == Some(rows) {
                    true => Rows::Same(0),
                    false => Rows::New(rows.iter().flat_map(|&(entrant, pixels)| {
                        let number = *numbers.entry(entrant).or_insert_with(|| {
                            chunk.entrants.push(public(&self.entrants[entrant as usize], alliances, unusable));
                            chunk.entrants.len() as u64 - 1
                        });
                        [number, pixels]
                    }).collect()),
                });
                before = Some(rows);
            }
            chunk.boards.insert(name.to_owned(), board);
        }
        chunk
    }
}

/// Boards with their history over a day.
#[derive(Default, Serialize)]
struct Chunk {
    entrants: Vec<Value>,
    /// By name, when each answer was and what it said.
    boards: BTreeMap<String, (Vec<u64>, Vec<Rows>)>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Rows {
    /// Pairs of an entrant and its pixels, flattened, in rank order.
    New(Vec<u64>),
    /// 0: the same as the answer before.
    Same(u8),
}

/// What `board` ranks.
fn kind(board: &str) -> &str {
    match board.split_once('/') {
        Some(("region", rest)) if rest.starts_with("players/") => "player",
        Some(("region", rest)) if rest.starts_with("alliances/") => "alliance",
        Some((kind, _)) => kind,
        None => board,
    }
}

fn entrant(kind: &str, row: &Row) -> Entrant {
    let (id, name, seed) = (row.id, row.name.clone(), row.avatar_seed.clone());
    match kind {
        "player" => Entrant::Player {
            id, name, seed,
            picture: row.picture.clone(),
            alliance: row.alliance_id,
            alliance_name: row.alliance_name.clone(),
            country: row.equipped_flag,
        },
        "alliance" => Entrant::Alliance { id, name, seed, picture: row.picture_version_id },
        "country" => Entrant::Country { id },
        _ => Entrant::Region { id, name: format!("{name} #{}", row.number), country: row.country_id },
    }
}

/// An entrant as published. The seed only stands in for a missing picture.
fn public(entrant: &Entrant, alliances: &Alliances, unusable: &BTreeSet<String>) -> Value {
    match entrant {
        Entrant::Player { id, name, picture, seed, alliance, alliance_name, country } => {
            let picture = if unusable.contains(picture) { "" } else { picture };
            let seed = if picture.is_empty() { seed } else { "" };
            json!([id, name, picture, seed, alliance, alliance_name, country])
        }
        Entrant::Alliance { id, name, picture, seed } => {
            let picture = alliances.picture(*id, *picture).unwrap_or_default();
            json!([id, name, picture, if picture.is_empty() { seed } else { "" }])
        }
        Entrant::Country { id } => json!([id]),
        Entrant::Region { id, name, country } => json!([id, name, country]),
    }
}
