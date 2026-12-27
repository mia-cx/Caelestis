//! **wpa-fetch** — conditional GET hot path (ETag/304/200/404, keep-alive)
//!
//! Delegate model: opus-5.5
//!
//! One conditional GET, or one HEAD, per call, bound to the lane's source address, mapped to
//! an [`Outcome`] by the `classify` module. It follows no redirect, reads no body past
//! [`MAX_TILE_BYTES`], and archives only a body the encoder can read: a tile-sized PNG on
//! Wplace's [`PALETTE`]. Pacing and retries are the caller's job.
//! Implements `wpa_contracts::Fetcher`.
#![allow(async_fn_in_trait)]

mod api;
mod classify;
mod tile;

pub use api::{ApiFetcher, Reply};
pub use tile::{MAX_TILE_BYTES, PALETTE};

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use anyhow::Context;
use reqwest::header::{ETAG, IF_NONE_MATCH, LAST_MODIFIED, RETRY_AFTER};
use reqwest::{Client, Method, Response, Url, redirect};
use wpa_contracts::{ETag, Fetcher, Lane, Outcome, TileId};

/// Whole-request deadline: a tile that hasn't answered by here comes back as `Outcome::Err`
/// rather than holding a lane open forever.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Connect deadline, well under the request timeout so a dead address fails fast.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Budget for finishing an unwanted body to reuse the HTTP/1 connection.
const DRAIN_LIMIT: usize = 64 * 1024;
const DRAIN_TIMEOUT: Duration = Duration::from_secs(1);

/// One keep-alive client per source address.
struct Clients {
    user_agent: String,
    by_source: Mutex<HashMap<IpAddr, Client>>,
}

/// Fetches tiles over HTTP, keeping one keep-alive client per source address.
pub struct HttpFetcher {
    base_url: String,
    path_tmpl: String,
    clients: Clients,
}

impl HttpFetcher {
    /// `base_url` (e.g. `https://backend.example`) is joined with `path_tmpl` rendered per
    /// tile (e.g. `/files/s0/tiles/{x}/{y}.png`) by exactly one `/`, whichever side has it.
    pub fn new(base_url: String, path_tmpl: String, user_agent: String) -> anyhow::Result<Self> {
        Url::parse(&base_url).with_context(|| format!("invalid base url {base_url:?}"))?;
        Ok(Self {
            base_url: base_url.trim_end_matches('/').to_owned(),
            path_tmpl,
            clients: Clients::new(user_agent),
        })
    }
}

impl Clients {
    fn new(user_agent: String) -> Self {
        Self { user_agent, by_source: Mutex::default() }
    }

    /// The client bound to `source`, built on first use and reused after.
    fn client_for(&self, source: IpAddr) -> reqwest::Result<Client> {
        let mut clients = self.by_source.lock().expect("client map poisoned");
        if let Some(client) = clients.get(&source) {
            return Ok(client.clone());
        }
        let client = Client::builder()
            .local_address(source)
            .user_agent(&self.user_agent)
            .timeout(REQUEST_TIMEOUT)
            .connect_timeout(CONNECT_TIMEOUT)
            // A redirect isn't the answer: following one would archive whatever it points at.
            .redirect(redirect::Policy::none())
            .build()?;
        clients.insert(source, client.clone());
        Ok(client)
    }
}

impl HttpFetcher {
    /// Send `method` for `tile` over `lane`, with `known` as `If-None-Match` unless it is
    /// empty, and classify the response. A painted GET must carry a tile the encoder can read
    /// ([`tile::check`]).
    async fn request(&self, method: Method, tile: TileId, known: Option<ETag>, lane: &Lane) -> Outcome {
        let path = tile.render_path(&self.path_tmpl);
        let url = format!("{}/{}", self.base_url, path.trim_start_matches('/'));
        let client = match self.clients.client_for(lane.source) {
            Ok(client) => client,
            Err(err) => return Outcome::Err(format!("client for {}: {err}", lane.source)),
        };
        let mut request = client.request(method.clone(), &url);
        // A validator stored before entity-tags were checked may be `*` or unquoted.
        let known = known.filter(|ETag(tag)| classify::is_entity_tag(tag));
        let conditional = known.is_some();
        if let Some(ETag(tag)) = known {
            request = request.header(IF_NONE_MATCH, tag);
        }
        let sent = SystemTime::now();
        let response = match request.send().await {
            Ok(response) => response,
            Err(err) => return Outcome::Err(format!("{method} {url}: {:#}", anyhow::Error::from(err))),
        };

        let status = response.status().as_u16();
        let header = |name| {
            response
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned)
        };
        let (etag, retry_after, last_modified) =
            (header(ETAG), header(RETRY_AFTER), header(LAST_MODIFIED));
        let body = match status {
            200 => match read_body(response, MAX_TILE_BYTES).await {
                Ok(body) => body,
                Err(err) => return Outcome::Err(format!("{method} {url}: reading body: {err:#}")),
            },
            _ => {
                if status == 429 {
                    // Start the lane's backoff immediately, even if the body stalls.
                    tokio::spawn(drain(response));
                } else {
                    drain(response).await;
                }
                Vec::new()
            }
        };
        let headers = classify::Headers {
            etag: etag.as_deref(),
            retry_after: retry_after.as_deref(),
            last_modified: last_modified.as_deref(),
        };
        match classify::classify(status, headers, body, conditional, sent) {
            Outcome::Painted { bytes, etag, modified_ms } if method == Method::GET => {
                let (bytes, checked) = tokio::task::spawn_blocking(move || {
                    let checked = tile::check(&bytes);
                    (bytes, checked)
                })
                .await
                .expect("checking a tile panicked");
                match checked {
                    Ok(()) => Outcome::Painted { bytes, etag, modified_ms },
                    Err(why) => Outcome::Err(format!("{method} {url}: {why}")),
                }
            }
            outcome => outcome,
        }
    }
}

/// A failed or slow drain costs the connection, but the status still answers the request.
async fn drain(mut response: Response) {
    if response.content_length().is_some_and(|len| len > DRAIN_LIMIT as u64) {
        return;
    }
    let _ = tokio::time::timeout(DRAIN_TIMEOUT, async {
        let mut bytes = 0;
        while let Ok(Some(chunk)) = response.chunk().await {
            bytes += chunk.len();
            if bytes > DRAIN_LIMIT {
                break;
            }
        }
    }).await;
}

/// The response's body, refused past `max` bytes.
async fn read_body(mut response: Response, max: usize) -> anyhow::Result<Vec<u8>> {
    let too_large = || anyhow::anyhow!("body is over {max} bytes");
    if response.content_length().is_some_and(|len| len > max as u64) {
        return Err(too_large());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if body.len() + chunk.len() > max {
            return Err(too_large());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

impl Fetcher for HttpFetcher {
    async fn fetch(&self, tile: TileId, known: Option<ETag>, lane: &Lane) -> Outcome {
        self.request(Method::GET, tile, known, lane).await
    }

    async fn head(&self, tile: TileId, lane: &Lane) -> Outcome {
        self.request(Method::HEAD, tile, None, lane).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::Router;
    use axum::http::{HeaderMap, StatusCode, header};
    use axum::response::IntoResponse;
    use axum::routing::get;

    const TAG: &str = r#""rev-1""#;
    const MODIFIED: &str = "Mon, 07 Dec 2026 20:31:20 GMT";
    const MODIFIED_MS: u64 = 1_796_675_480_000;

    /// A transparent tile.
    fn png() -> Vec<u8> {
        let mut png = Vec::new();
        let mut encoder = png::Encoder::new(&mut png, wpa_pyramid::TILE, wpa_pyramid::TILE);
        encoder.set_color(png::ColorType::Indexed);
        encoder.set_depth(png::BitDepth::One);
        encoder.set_palette(vec![0; 3]);
        encoder.set_trns(vec![0]);
        let pixels = vec![0; (wpa_pyramid::TILE * wpa_pyramid::TILE / 8) as usize];
        encoder.write_header().unwrap().write_image_data(&pixels).unwrap();
        png
    }

    /// Tile 1/2 is painted with `TAG`, unmodified to any `If-None-Match`; tile 9/9 is rate
    /// limited, 7/7 redirects to 1/2, 8/8 answers with a web page and 6/6 with more than a
    /// tile; every other tile is empty.
    async fn tile(
        axum::extract::Path((x, y)): axum::extract::Path<(u16, String)>,
        headers: HeaderMap,
    ) -> impl IntoResponse {
        match (x, y.as_str()) {
            (1, "2.png") if headers.contains_key(header::IF_NONE_MATCH) => StatusCode::NOT_MODIFIED.into_response(),
            (1, "2.png") => ([(header::ETAG, TAG), (header::LAST_MODIFIED, MODIFIED)], png()).into_response(),
            (9, "9.png") => {
                (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, "7")]).into_response()
            }
            (7, "7.png") => (StatusCode::FOUND, [(header::LOCATION, "/tiles/1/2.png")]).into_response(),
            (8, "8.png") => ([(header::ETAG, TAG)], "<html>try again later</html>").into_response(),
            (6, "6.png") => ([(header::ETAG, TAG)], vec![0; MAX_TILE_BYTES + 1]).into_response(),
            _ => StatusCode::NOT_FOUND.into_response(),
        }
    }

    async fn serve() -> HttpFetcher {
        serve_with("", "/tiles/{x}/{y}.png").await
    }

    /// A fetcher whose base URL ends in `base_suffix`, rendering paths from `path_tmpl`.
    async fn serve_with(base_suffix: &str, path_tmpl: &str) -> HttpFetcher {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}{base_suffix}", listener.local_addr().unwrap());
        let app = Router::new().route("/tiles/{x}/{y}", get(tile));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        HttpFetcher::new(base_url, path_tmpl.into(), "wpa-test".into()).unwrap()
    }

    /// The base URL and path join with exactly one `/`, whichever side carries it.
    #[tokio::test]
    async fn base_and_path_join_with_one_slash() {
        for (base_suffix, path_tmpl) in [
            ("", "/tiles/{x}/{y}.png"),
            ("/", "/tiles/{x}/{y}.png"),
            ("/", "tiles/{x}/{y}.png"),
            ("", "tiles/{x}/{y}.png"),
        ] {
            let fetcher = serve_with(base_suffix, path_tmpl).await;
            let outcome = fetcher.fetch(TileId::new(1, 2), None, &LANE).await;
            assert!(
                matches!(outcome, Outcome::Painted { .. }),
                "{base_suffix:?} {path_tmpl:?}: {outcome:?}"
            );
        }
    }

    const LANE: Lane = Lane {
        source: IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
    };

    #[tokio::test]
    async fn conditional_get_maps_responses() {
        let fetcher = serve().await;

        let etag = match fetcher.fetch(TileId::new(1, 2), None, &LANE).await {
            Outcome::Painted { bytes, etag, .. } => {
                assert_eq!(bytes, png());
                assert_eq!(etag, ETag(TAG.into()));
                etag
            }
            other => panic!("expected Painted, got {other:?}"),
        };

        let refetch = fetcher.fetch(TileId::new(1, 2), Some(etag), &LANE).await;
        assert!(matches!(refetch, Outcome::Unchanged), "got {refetch:?}");

        let missing = fetcher.fetch(TileId::new(3, 4), None, &LANE).await;
        assert!(matches!(missing, Outcome::Empty), "got {missing:?}");
    }

    /// A stored validator that isn't an entity-tag, such as `*`, which matches anything, is
    /// never sent: the tile comes back whole.
    #[tokio::test]
    async fn only_an_entity_tag_is_sent_as_a_validator() {
        let fetcher = serve().await;
        let outcome = fetcher.fetch(TileId::new(1, 2), Some(ETag("*".into())), &LANE).await;
        assert!(matches!(outcome, Outcome::Painted { .. }), "got {outcome:?}");
    }

    #[tokio::test]
    async fn empty_tiles_with_bodies_reuse_the_lane_connection() {
        use axum::extract::ConnectInfo;
        use std::net::SocketAddr;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (send, mut peers) = tokio::sync::mpsc::unbounded_channel();
        let empty = move |ConnectInfo(peer): ConnectInfo<SocketAddr>| async move {
            send.send(peer).unwrap();
            (StatusCode::NOT_FOUND, vec![0u8; 32 * 1024])
        };
        let app = Router::new().route("/", get(empty)).into_make_service_with_connect_info::<SocketAddr>();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let fetcher = HttpFetcher::new(base, "/".into(), "wpa-test".into()).unwrap();
        for x in 0..2 {
            assert!(matches!(fetcher.fetch(TileId::new(x, 0), None, &LANE).await, Outcome::Empty));
        }
        assert_eq!(peers.recv().await.unwrap(), peers.recv().await.unwrap());
    }

    /// A 429 is answered without waiting for its body, so a server holding the body back can't
    /// hold the lane until the request times out.
    #[tokio::test]
    async fn a_rate_limit_is_answered_before_its_body() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let _request = socket.read(&mut [0; 4096]).await.unwrap();
            let head = "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 7\r\nContent-Length: 100\r\n\r\n";
            socket.write_all(head.as_bytes()).await.unwrap();
            std::future::pending::<()>().await;
        });
        let fetcher = HttpFetcher::new(base_url, "/tiles/{x}/{y}.png".into(), "wpa-test".into()).unwrap();

        let fetched = fetcher.fetch(TileId::new(9, 9), None, &LANE);
        let outcome = tokio::time::timeout(DRAIN_TIMEOUT, fetched).await;
        assert!(matches!(outcome, Ok(Outcome::Throttled { retry_after }) if retry_after == Duration::from_secs(7)), "got {outcome:?}");
    }

    /// A HEAD says a tile is painted, with its validator and change time but no body, or
    /// that it is empty.
    #[tokio::test]
    async fn head_reports_paint_without_the_body() {
        let fetcher = serve().await;

        match fetcher.head(TileId::new(1, 2), &LANE).await {
            Outcome::Painted { bytes, etag, modified_ms } => {
                assert_eq!((bytes, etag, modified_ms), (vec![], ETag(TAG.into()), Some(MODIFIED_MS)));
            }
            other => panic!("expected Painted, got {other:?}"),
        }
        let missing = fetcher.head(TileId::new(3, 4), &LANE).await;
        assert!(matches!(missing, Outcome::Empty), "got {missing:?}");
    }

    #[tokio::test]
    async fn rate_limit_reports_retry_after() {
        let fetcher = serve().await;
        match fetcher.fetch(TileId::new(9, 9), None, &LANE).await {
            Outcome::Throttled { retry_after } => {
                assert_eq!(retry_after, std::time::Duration::from_secs(7))
            }
            other => panic!("expected Throttled, got {other:?}"),
        }
    }

    /// Only a tile the encoder can read is archived: not where a redirect points, not a web
    /// page, and not a body larger than any tile, which isn't read past the limit.
    #[tokio::test]
    async fn only_a_readable_tile_is_painted() {
        let fetcher = serve().await;
        for (tile, why) in [((7, 7), "unexpected status 302"), ((8, 8), "not a PNG"), ((6, 6), "body is over")] {
            match fetcher.fetch(TileId::new(tile.0, tile.1), None, &LANE).await {
                Outcome::Err(message) => assert!(message.contains(why), "{tile:?}: {message}"),
                other => panic!("{tile:?}: expected Err, got {other:?}"),
            }
        }
    }
}
