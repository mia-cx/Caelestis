//! Reading Eralyon's weekly archive files, as `apps/backend/src/backfill/eralyon.ts` reads
//! the same data over HTTP.
//!
//! A week is one SQLite file with two tables:
//!
//! - `versions(date INTEGER PRIMARY KEY, original_file TEXT)`: its snapshot times, in hours
//!   since 2025-01-01T00:00Z.
//! - `tiles(z, x, y, data BLOB)`: at `z = 11`, Wplace's own tile grid, each tile's history
//!   that week. Lower `z` are Eralyon's own downsamples, which a timelapse rebuilds itself.
//!
//! A tile's history is a run of records: a `u32` snapshot hour, a `u32` length, then a zstd
//! frame of `u32` width, `u32` height (both 1000) and one byte per pixel. The first record
//! is the whole tile, in Wplace's palette order (0 transparent, as [`wpa_encode::PALETTE`]);
//! each later one changes only the pixels that aren't [`UNCHANGED`].

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use anyhow::{Context, bail, ensure};
use rusqlite::{Connection, OpenFlags};
use wpa_contracts::{CANVAS_TILES, TileId};
use wpa_pyramid::TILE;

/// Wplace's native zoom level, the one whose tiles are Wplace's.
const NATIVE_Z: u8 = 11;
/// A pixel a later record leaves as it was.
const UNCHANGED: u8 = 254;
/// Colours on Wplace's palette, transparent included.
const COLOURS: u8 = 64;
const PIXELS: usize = (TILE * TILE) as usize;
/// A decoded record: width, height, pixels.
const IMAGE_BYTES: usize = 8 + PIXELS;
/// 2025-01-01T00:00Z, which snapshot hours count from, in Unix milliseconds.
const EPOCH_MS: u64 = 1_735_689_600_000;
const HOUR_MS: u64 = 3_600_000;

/// A snapshot hour as Unix milliseconds.
pub fn hour_ms(hour: u32) -> u64 {
    EPOCH_MS + u64::from(hour) * HOUR_MS
}

/// One week's file, with connections for the threads reading it.
pub struct Week {
    pub path: PathBuf,
    /// Its snapshot hours, oldest first; never empty.
    pub versions: Vec<u32>,
    connections: Mutex<Vec<Connection>>,
}

impl Week {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let connection = connect(path)?;
        let versions = connection
            .prepare("SELECT date FROM versions ORDER BY date")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<Vec<u32>, _>>()
            .with_context(|| format!("reading the snapshots of {}", path.display()))?;
        ensure!(
            !versions.is_empty(),
            "{} holds no snapshots",
            path.display()
        );
        Ok(Self {
            path: path.to_owned(),
            versions,
            connections: Mutex::new(vec![connection]),
        })
    }

    pub fn first(&self) -> u32 {
        self.versions[0]
    }

    pub fn last(&self) -> u32 {
        *self.versions.last().expect("a week has snapshots")
    }

    /// The Wplace tiles the week has history for.
    pub fn tiles(&self) -> anyhow::Result<Vec<TileId>> {
        self.with_connection(|connection| {
            let mut query = connection.prepare("SELECT x, y FROM tiles WHERE z = ?1")?;
            let rows = query.query_map([NATIVE_Z], |row| {
                Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?))
            })?;
            rows.map(|row| {
                let (x, y) = row?;
                let side = u32::from(CANVAS_TILES);
                ensure!(x < side && y < side, "tile {x},{y} is outside the canvas");
                Ok(TileId::new(x as u16, y as u16))
            })
            .collect()
        })
        .with_context(|| format!("listing the tiles of {}", self.path.display()))
    }

    /// `tile`'s history this week, as stored.
    pub fn history(&self, tile: TileId) -> anyhow::Result<Vec<u8>> {
        self.with_connection(|connection| {
            let query = "SELECT data FROM tiles WHERE z = ?1 AND x = ?2 AND y = ?3";
            Ok(connection.query_row(query, (NATIVE_Z, tile.x, tile.y), |row| row.get(0))?)
        })
        .with_context(|| {
            format!(
                "reading tile {},{} of {}",
                tile.x,
                tile.y,
                self.path.display()
            )
        })
    }

    /// Run `read` on a connection of this thread's own, opening one if every open one is busy.
    fn with_connection<T>(
        &self,
        read: impl FnOnce(&Connection) -> anyhow::Result<T>,
    ) -> anyhow::Result<T> {
        let idle = self.connections.lock().expect("connections poisoned").pop();
        let connection = match idle {
            Some(connection) => connection,
            None => connect(&self.path)?,
        };
        let result = read(&connection);
        self.connections
            .lock()
            .expect("connections poisoned")
            .push(connection);
        result
    }
}

/// A read-only connection. `immutable` skips locking, which network filesystems handle
/// badly; the archive's files never change.
fn connect(path: &Path) -> anyhow::Result<Connection> {
    let escaped: String = path
        .to_str()
        .with_context(|| format!("{} isn't UTF-8", path.display()))?
        .chars()
        .map(|c| match c {
            '%' => "%25".to_owned(),
            '?' => "%3f".to_owned(),
            '#' => "%23".to_owned(),
            c => c.to_string(),
        })
        .collect();
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
        | OpenFlags::SQLITE_OPEN_URI
        | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    Connection::open_with_flags(format!("file:{escaped}?immutable=1"), flags)
        .with_context(|| format!("opening {}", path.display()))
}

/// Replay a tile's week `history`: hand `snapshot` the tile's palette indices after each
/// record, oldest first, with its snapshot hour.
pub fn replay(
    history: &[u8],
    mut snapshot: impl FnMut(u32, &[u8]) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    let mut records = Vec::new();
    let mut rest = history;
    while !rest.is_empty() {
        ensure!(
            rest.len() >= 8,
            "a tile history ends part-way through a record header"
        );
        let hour = u32::from_le_bytes(rest[..4].try_into().expect("4 bytes"));
        let len = u32::from_le_bytes(rest[4..8].try_into().expect("4 bytes")) as usize;
        ensure!(
            len > 0 && rest.len() >= 8 + len,
            "a tile history record is cut short"
        );
        records.push((hour, &rest[8..8 + len]));
        rest = &rest[8 + len..];
    }
    records.sort_by_key(|&(hour, _)| hour);
    ensure!(
        records.windows(2).all(|pair| pair[0].0 != pair[1].0),
        "a tile history holds two records for one snapshot"
    );

    let mut decompressor = zstd::bulk::Decompressor::new()?;
    let mut image = vec![0; IMAGE_BYTES];
    let mut pixels = vec![0; PIXELS];
    for (n, &(hour, frame)) in records.iter().enumerate() {
        let read = decompressor
            .decompress_to_buffer(frame, image.as_mut_slice())
            .with_context(|| format!("decompressing the record of hour {hour}"))?;
        let size = |at: usize| u32::from_le_bytes(image[at..at + 4].try_into().expect("4 bytes"));
        ensure!(
            read == IMAGE_BYTES && size(0) == TILE && size(4) == TILE,
            "the record of hour {hour} isn't a {TILE}×{TILE} tile"
        );
        let data = &image[8..];
        if n == 0 {
            pixels.copy_from_slice(data);
        } else {
            for (pixel, &value) in pixels.iter_mut().zip(data) {
                *pixel = if value == UNCHANGED { *pixel } else { value };
            }
        }
        // Check the resulting indices in bulk so both loops vectorise. Only an invalid
        // record needs a second look to name its first bad colour.
        if pixels.iter().copied().max().is_some_and(|v| v >= COLOURS) {
            let value = pixels
                .iter()
                .find(|&&v| v >= COLOURS)
                .expect("a bad colour");
            bail!("the record of hour {hour} holds {value}, which isn't a colour");
        }
        snapshot(hour, &pixels)?;
    }
    Ok(())
}
