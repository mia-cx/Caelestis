//! Made-up alliances, which a test can move, rename or remove while the server runs.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use axum::extract::{Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

/// Wplace answers with at most this many headquarters.
const MAX_PINS: usize = 200;

#[derive(Clone, Debug)]
pub struct Alliance {
    pub name: String,
    pub pixels: u64,
    /// The version of its picture and of its headquarters' canvas; each has other bytes.
    pub picture: Option<u64>,
    pub painted: u64,
    /// Latitude and longitude.
    pub headquarters: Option<[f64; 2]>,
}

/// The alliances there are, by id.
#[derive(Clone, Default)]
pub struct World(pub Arc<Mutex<BTreeMap<u32, Alliance>>>);

impl World {
    /// `count` alliances numbered from 1, with headquarters all over the map.
    pub fn of(count: u32) -> Self {
        let alliance = |id: u32| Alliance {
            name: format!("Alliance {id}"),
            pixels: u64::from(id) * 1_000,
            picture: Some(1),
            painted: 1,
            headquarters: Some([f64::from(id * 37 % 160) - 80.0, f64::from(id * 101 % 360) - 180.0]),
        };
        Self(Arc::new(Mutex::new((1..=count).map(|id| (id, alliance(id))).collect())))
    }

    /// Change an alliance.
    pub fn change(&self, id: u32, change: impl FnOnce(&mut Alliance)) {
        change(self.0.lock().expect("world poisoned").get_mut(&id).expect("no such alliance"));
    }

    pub fn router(&self) -> Router {
        Router::new()
            .route("/alliances/headquarters/pins", get(pins))
            .route("/alliances/{id}", get(profile))
            .route("/alliances/{id}/headquarters", get(headquarters))
            .route("/alliances/{id}/assets/{asset}", get(asset))
            .route("/alliances/{id}/headquarters/images/{version}", get(canvas))
            .with_state(self.clone())
    }

    fn find(&self, id: u32) -> Option<Alliance> {
        self.0.lock().expect("world poisoned").get(&id).cloned()
    }
}

/// `answer`, or Wplace's 404.
fn found(answer: Option<Value>) -> Response {
    match answer {
        Some(answer) => Json(answer).into_response(),
        None => (StatusCode::NOT_FOUND, r#"{"error":"Not Found","status":404}"#).into_response(),
    }
}

async fn pins(State(world): State<World>, Query(area): Query<HashMap<String, f64>>) -> Response {
    let inside = |at: f64, min: &str, max: &str| (area[min]..=area[max]).contains(&at);
    let world = world.0.lock().expect("world poisoned");
    let pins = world.iter().filter_map(|(id, alliance)| {
        let [latitude, longitude] = alliance.headquarters?;
        let inside = inside(latitude, "minLat", "maxLat") && inside(longitude, "minLng", "maxLng");
        inside.then(|| json!({
            "allianceId": id, "allianceName": alliance.name, "avatarSeed": format!("seed-{id}"),
            "pictureVersionId": alliance.picture, "latitude": latitude, "longitude": longitude,
        }))
    });
    Json(pins.take(MAX_PINS).collect::<Vec<_>>()).into_response()
}

async fn profile(State(world): State<World>, Path(id): Path<u32>) -> Response {
    found(world.find(id).map(|alliance| {
        let headquarters = alliance.headquarters.map(|[latitude, longitude]| {
            json!({"id": id, "latitude": latitude, "longitude": longitude, "size": 250})
        });
        json!({
            "id": id, "name": alliance.name, "avatarSeed": format!("seed-{id}"),
            "description": "We *paint*.", "descriptionMode": "markdown", "descriptionPreview": "We paint.",
            "pixelsPainted": alliance.pixels, "members": 3, "createdAt": "2025-08-01T00:00:00.5Z",
            "pictureVersionId": alliance.picture, "headquarters": headquarters,
            "discordInvite": "private",
        })
    }))
}

async fn headquarters(State(world): State<World>, Path(id): Path<u32>) -> Response {
    found(world.find(id).and_then(|alliance| {
        let [latitude, longitude] = alliance.headquarters?;
        Some(json!({
            "allianceId": id, "allianceName": alliance.name, "eventHwm": alliance.painted,
            "anchor": {"latitude": latitude, "longitude": longitude}, "size": 250, "visibility": "public",
        }))
    }))
}

async fn asset(State(world): State<World>, Path((id, asset)): Path<(u32, String)>) -> Response {
    image(world.find(id).and_then(|alliance| alliance.picture).filter(|_| asset == "picture"), "picture", id)
}

async fn canvas(State(world): State<World>, Path((id, _version)): Path<(u32, String)>) -> Response {
    image(world.find(id).filter(|alliance| alliance.headquarters.is_some()).map(|alliance| alliance.painted), "canvas", id)
}

/// Bytes with a PNG's signature that are no other image's.
fn image(version: Option<u64>, kind: &str, id: u32) -> Response {
    let Some(version) = version else { return found(None) };
    let png = [b"\x89PNG\r\n\x1a\n".as_slice(), format!("{kind} {id} v{version}").as_bytes()].concat();
    ([(header::CONTENT_TYPE, "image/png")], png).into_response()
}
