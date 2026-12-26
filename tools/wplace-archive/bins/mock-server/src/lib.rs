//! A local fixture for tile downloads, conditional GETs and HEADs.
//!
//! Each tile is read from disk on its first request and served from memory after, so the fixture
//! can outrun the client it benchmarks. The tile tree is treated as fixed while the server runs.
//! A HEAD gets the GET's status and headers without the body, as on Wplace: a painted tile's
//! validators, or 404. Every path under `/leaderboard/` answers a one-row board named after
//! it, for the leaderboard recorder, and a [`World`] answers for alliances. An optional [`Limit`] rate limits each client like a real edge would.

use std::{
    collections::HashMap,
    fs, io,
    path::{Path as FsPath, PathBuf},
    sync::{Arc, RwLock},
    time::{Duration, UNIX_EPOCH},
};

use axum::{
    Router,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use rand::seq::IndexedRandom;
use tokio::sync::OnceCell;

mod alliances;
mod limit;
pub use alliances::{Alliance, World};
pub use limit::Limit;

/// One tile's bytes and validators, ready to serve.
struct Tile {
    body: Bytes,
    etag: HeaderValue,
    last_modified: HeaderValue,
}

/// A tile lookup: `None` when there is no file for those coordinates.
type Lookup = Option<Arc<Tile>>;

struct Fixture {
    root: PathBuf,
    sample_dir: Option<PathBuf>,
    latency: Option<Duration>,
    /// Every lookup so far, misses included.
    tiles: RwLock<HashMap<(u32, u32), Lookup>>,
    samples: OnceCell<Vec<Arc<Tile>>>,
}

/// Build the fixture router. A sample directory enables fallback for missing tiles.
///
/// With a `limit`, each client is rate limited by its address, so the router must be served
/// with `into_make_service_with_connect_info::<SocketAddr>()`.
pub fn router(
    root: PathBuf,
    sample_dir: Option<PathBuf>,
    latency: Option<Duration>,
    limit: Option<Limit>,
) -> Router {
    let router = Router::new()
        .route("/files/s0/tiles/{x}/{file}", get(get_tile))
        .route("/leaderboard/{*board}", get(get_leaderboard))
        .with_state(Arc::new(Fixture {
            root,
            sample_dir,
            latency,
            tiles: RwLock::default(),
            samples: OnceCell::new(),
        }));
    match limit {
        Some(limit) => router.layer(axum::middleware::from_fn_with_state(
            Arc::new(limit::Limiter::new(limit)),
            limit::enforce,
        )),
        None => router,
    }
}

async fn get_leaderboard(Path(board): Path<String>) -> Response {
    let row = format!(r#"[{{"id":1,"name":"{board}","pixelsPainted":7,"picture":"data:image/png;base64,iVBORw0KGgo=","discord":"private","discordId":"private","allianceId":1,"allianceName":"Alliance 1"}}]"#);
    ([(header::CONTENT_TYPE, "application/json")], row).into_response()
}

async fn get_tile(
    State(fixture): State<Arc<Fixture>>,
    Path((x, file)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if let Some(latency) = fixture.latency {
        tokio::time::sleep(latency).await;
    }
    let Some(coords) = coords(&x, &file) else {
        return not_found();
    };
    match serve(&fixture, coords, headers.get(header::IF_NONE_MATCH)).await {
        Ok(response) => response,
        Err(error) => {
            eprintln!("wpa-mock: {x}/{file}: {error}");
            (StatusCode::INTERNAL_SERVER_ERROR, "could not read tile").into_response()
        }
    }
}

/// Coordinates are decimal path components, never filesystem fragments.
fn coords(x: &str, file: &str) -> Option<(u32, u32)> {
    let decimal = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
    let y = file.strip_suffix(".png").filter(|y| decimal(y))?;
    if !decimal(x) {
        return None;
    }
    Some((x.parse().ok()?, y.parse().ok()?))
}

fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "not found").into_response()
}

async fn serve(
    fixture: &Fixture,
    coords: (u32, u32),
    if_none_match: Option<&HeaderValue>,
) -> io::Result<Response> {
    if let Some(tile) = fixture.tile(coords).await? {
        return Ok(respond(&tile, if_none_match));
    }
    let Some(dir) = &fixture.sample_dir else {
        return Ok(not_found());
    };
    let dir = dir.clone();
    let samples = fixture
        .samples
        .get_or_try_init(|| blocking(move || load_samples(&dir)))
        .await?;
    // A random substitute is not the cached representation of this tile.
    Ok(samples
        .choose(&mut rand::rng())
        .map_or_else(not_found, |sample| respond(sample, None)))
}

impl Fixture {
    async fn tile(&self, (x, y): (u32, u32)) -> io::Result<Lookup> {
        if let Some(hit) = self.tiles.read().expect("tile cache poisoned").get(&(x, y)) {
            return Ok(hit.clone());
        }
        let path = self.root.join(x.to_string()).join(format!("{y}.png"));
        let tile = blocking(move || read_tile(&path)).await?;
        self.tiles.write().expect("tile cache poisoned").insert((x, y), tile.clone());
        Ok(tile)
    }
}

fn respond(tile: &Tile, if_none_match: Option<&HeaderValue>) -> Response {
    let validators = [
        (header::ETAG, tile.etag.clone()),
        (header::LAST_MODIFIED, tile.last_modified.clone()),
    ];
    if if_none_match == Some(&tile.etag) {
        return (StatusCode::NOT_MODIFIED, validators).into_response();
    }
    let content_type = [(header::CONTENT_TYPE, "image/png")];
    (validators, content_type, tile.body.clone()).into_response()
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    tokio::task::spawn_blocking(work).await.map_err(io::Error::other)?
}

fn load_samples(dir: &FsPath) -> io::Result<Vec<Arc<Tile>>> {
    let mut samples = Vec::new();
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path.extension().is_some_and(|ext| ext == "png") {
            samples.extend(read_tile(&path)?);
        }
    }
    Ok(samples)
}

/// Read a tile file with nginx-style validators.
fn read_tile(path: &FsPath) -> io::Result<Lookup> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => metadata,
        Ok(_) => return Ok(None),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let modified = metadata.modified()?;
    let seconds = modified.duration_since(UNIX_EPOCH).map_err(io::Error::other)?;
    let header = |value: String| HeaderValue::try_from(value).map_err(io::Error::other);
    Ok(Some(Arc::new(Tile {
        body: fs::read(path)?.into(),
        etag: header(nginx_etag(seconds.as_secs(), metadata.len()))?,
        last_modified: header(httpdate::fmt_http_date(modified))?,
    })))
}

fn nginx_etag(mtime_secs: u64, size: u64) -> String {
    format!("\"{mtime_secs:x}-{size:x}\"")
}
