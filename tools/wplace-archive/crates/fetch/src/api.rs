//! Plain GETs to Wplace's JSON API, whose answers carry no validators.

use std::time::{Duration, SystemTime};

use anyhow::Context;
use reqwest::Url;
use reqwest::header::RETRY_AFTER;
use wpa_contracts::Lane;

use crate::{Clients, classify, drain, read_body};

/// Larger than any API answer the archive asks for: 50 player rows with pictures are ~50 KB.
const MAX_API_BYTES: usize = 4 * 1024 * 1024;

/// What one API request got back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reply {
    /// 200, with its body.
    Answered(Vec<u8>),
    /// 404: there is no such thing.
    Missing,
    /// 429: the server asked this lane to wait.
    Throttled { retry_after: Duration },
    /// Any other status, or no answer. The string says which.
    Failed(String),
}

/// GETs API paths over HTTP, keeping one keep-alive client per source address.
pub struct ApiFetcher {
    base_url: String,
    clients: Clients,
}

impl ApiFetcher {
    pub fn new(base_url: &str, user_agent: String) -> anyhow::Result<Self> {
        Url::parse(base_url).with_context(|| format!("invalid base url {base_url:?}"))?;
        Ok(Self { base_url: base_url.trim_end_matches('/').to_owned(), clients: Clients::new(user_agent) })
    }

    /// GET `path`, which starts with `/`, over `lane`. Pacing and retries are the caller's job.
    pub async fn get(&self, path: &str, lane: &Lane) -> Reply {
        let client = match self.clients.client_for(lane.source) {
            Ok(client) => client,
            Err(error) => return Reply::Failed(format!("client: {error}")),
        };
        let sent = SystemTime::now();
        let response = match client.get(format!("{}{path}", self.base_url)).send().await {
            Ok(response) => response,
            // Without the URL, which the caller knows.
            Err(error) => return Reply::Failed(format!("{:#}", anyhow::Error::from(error.without_url()))),
        };
        match response.status().as_u16() {
            200 => match read_body(response, MAX_API_BYTES).await {
                Ok(body) => Reply::Answered(body),
                Err(error) => Reply::Failed(format!("reading body: {error:#}")),
            },
            429 => {
                let header = response.headers().get(RETRY_AFTER).and_then(|value| value.to_str().ok());
                let retry_after = classify::throttle(header, sent);
                tokio::spawn(drain(response));
                Reply::Throttled { retry_after }
            }
            404 => {
                drain(response).await;
                Reply::Missing
            }
            status => {
                drain(response).await;
                Reply::Failed(format!("HTTP {status}"))
            }
        }
    }
}
