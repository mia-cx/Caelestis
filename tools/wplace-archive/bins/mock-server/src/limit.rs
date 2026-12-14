//! Per-client rate limiting, so the fixture pushes back like a real edge: a token bucket per
//! client address (or IPv6 prefix), answering 429 with `Retry-After` once a bucket is empty.

use std::{
    collections::HashMap,
    net::{IpAddr, Ipv6Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    extract::{ConnectInfo, Request, State},
    http::{StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};

/// How hard the fixture limits each client.
#[derive(Clone, Copy, Debug)]
pub struct Limit {
    /// Requests per second each client may sustain.
    pub rate: f64,
    /// Requests a client may make at once after being idle.
    pub burst: u32,
    /// IPv6 prefix length whose addresses share one bucket; 128 gives each address its own.
    /// IPv4 clients always get one bucket per address.
    pub ipv6_prefix: u8,
}

pub(crate) struct Limiter {
    limit: Limit,
    /// Tokens left per client key, and when they were last topped up.
    buckets: Mutex<HashMap<IpAddr, (f64, Instant)>>,
}

impl Limiter {
    pub(crate) fn new(limit: Limit) -> Self {
        Self { limit, buckets: Mutex::default() }
    }

    fn key(&self, peer: IpAddr) -> IpAddr {
        match peer.to_canonical() {
            IpAddr::V6(address) => {
                let host_bits = 128 - u32::from(self.limit.ipv6_prefix.min(128));
                let mask = u128::MAX.checked_shl(host_bits).unwrap_or(0);
                IpAddr::V6(Ipv6Addr::from(u128::from(address) & mask))
            }
            v4 => v4,
        }
    }

    /// Spend one token for `peer`, or say how long until one is available.
    fn take(&self, peer: IpAddr, now: Instant) -> Result<(), Duration> {
        let Limit { rate, burst, .. } = self.limit;
        let mut buckets = self.buckets.lock().expect("limiter poisoned");
        let (tokens, topped_up) = buckets.entry(self.key(peer)).or_insert((f64::from(burst), now));
        *tokens = (*tokens + now.duration_since(*topped_up).as_secs_f64() * rate).min(f64::from(burst));
        *topped_up = now;
        if *tokens >= 1.0 {
            *tokens -= 1.0;
            return Ok(());
        }
        // A tiny rate can put the wait past what a `Duration` holds; wait "forever" instead.
        Err(Duration::try_from_secs_f64((1.0 - *tokens) / rate).unwrap_or(Duration::MAX))
    }
}

/// Middleware: pass the request on, or answer 429 with `Retry-After` in whole seconds.
pub(crate) async fn enforce(
    State(limiter): State<Arc<Limiter>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request,
    next: Next,
) -> Response {
    match limiter.take(peer.ip(), Instant::now()) {
        Ok(()) => next.run(request).await,
        Err(wait) => {
            let seconds = wait.as_secs_f64().ceil().max(1.0) as u64;
            (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, seconds.to_string())]).into_response()
        }
    }
}
