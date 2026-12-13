//! Classify tile responses for the archive.

use std::time::{Duration, UNIX_EPOCH};

use wpa_contracts::{ETag, Outcome};

/// The wait assumed when a 429 carries no `Retry-After` in delay-seconds.
pub const DEFAULT_RETRY_AFTER: Duration = Duration::from_secs(1);
/// The longest `Retry-After` honoured. The header is the server's word, and an absurd value
/// would otherwise hold a lane forever or overflow the deadline computed from it.
pub const MAX_RETRY_AFTER: Duration = Duration::from_secs(24 * 60 * 60);

/// The response headers classification reads, as sent.
#[derive(Clone, Copy, Debug, Default)]
pub struct Headers<'a> {
    pub etag: Option<&'a str>,
    pub retry_after: Option<&'a str>,
    pub last_modified: Option<&'a str>,
}

/// Interpret a tile response, requiring a validator to archive a painted tile.
///
/// A painted tile carries its `Last-Modified` as Unix milliseconds when that is a valid
/// HTTP-date. A 429 becomes [`Outcome::Throttled`] for its `Retry-After` in delay-seconds,
/// capped at [`MAX_RETRY_AFTER`]; a missing header or an HTTP-date waits
/// [`DEFAULT_RETRY_AFTER`].
pub fn classify(status: u16, headers: Headers, body: Vec<u8>) -> Outcome {
    match status {
        200 => match headers.etag.filter(|tag| !tag.is_empty()) {
            Some(tag) => Outcome::Painted {
                bytes: body,
                etag: ETag(tag.to_owned()),
                modified_ms: headers.last_modified.and_then(unix_ms),
            },
            None => Outcome::Err("200 response arrived without a validator".into()),
        },
        304 => Outcome::Unchanged,
        404 => Outcome::Empty,
        429 => Outcome::Throttled {
            retry_after: headers
                .retry_after
                .and_then(|value| value.trim().parse().ok())
                .map_or(DEFAULT_RETRY_AFTER, |secs| Duration::from_secs(secs).min(MAX_RETRY_AFTER)),
        },
        _ => Outcome::Err(format!("unexpected status {status}")),
    }
}

/// An HTTP-date as Unix milliseconds, or `None` if it isn't one or predates the epoch.
fn unix_ms(http_date: &str) -> Option<u64> {
    let at = httpdate::parse_http_date(http_date.trim()).ok()?;
    let since_epoch = at.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(since_epoch.as_millis()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_tile_responses() {
        let etag = r#"W/"rev-1""#;
        let body = vec![0, 255];
        let missing_validator = "200 response arrived without a validator";
        let throttled = |secs| Outcome::Throttled {
            retry_after: Duration::from_secs(secs),
        };
        let painted = |modified_ms| Outcome::Painted {
            bytes: body.clone(),
            etag: ETag(etag.into()),
            modified_ms,
        };
        let with = |etag, retry_after, last_modified| Headers { etag, retry_after, last_modified };
        let none = Headers::default();
        // 2026-12-07T20:31:20Z, the Last-Modified of a live tile.
        let modified = "Mon, 07 Dec 2026 20:31:20 GMT";
        let cases = [
            (200, with(Some(etag), None, Some(modified)), painted(Some(1_796_675_480_000))),
            (200, with(Some(etag), None, None), painted(None)),
            (200, with(Some(etag), None, Some("yesterday")), painted(None)),
            (200, none, Outcome::Err(missing_validator.into())),
            (200, with(Some(""), None, None), Outcome::Err(missing_validator.into())),
            (304, none, Outcome::Unchanged),
            (404, none, Outcome::Empty),
            (429, with(None, Some("7"), None), throttled(7)),
            (429, none, throttled(1)),
            (429, with(None, Some("Wed, 21 Oct 2026 07:28:00 GMT"), None), throttled(1)),
            (429, with(None, Some("18446744073709551615"), None), throttled(24 * 60 * 60)),
            (500, none, Outcome::Err("unexpected status 500".into())),
        ];

        for (status, headers, expected) in cases {
            let actual = classify(status, headers, body.clone());
            match (actual, expected) {
                (
                    Outcome::Painted { bytes, etag, modified_ms },
                    Outcome::Painted { bytes: b, etag: e, modified_ms: m },
                ) => assert_eq!((bytes, etag, modified_ms), (b, e, m), "{headers:?}"),
                (Outcome::Unchanged, Outcome::Unchanged) | (Outcome::Empty, Outcome::Empty) => {}
                (
                    Outcome::Throttled { retry_after: wait },
                    Outcome::Throttled { retry_after: expected },
                ) => assert_eq!(wait, expected, "{status} {headers:?}"),
                (Outcome::Err(message), Outcome::Err(expected)) => {
                    assert_eq!(message, expected, "{status} {headers:?}");
                }
                (actual, expected) => {
                    panic!("{status} {headers:?}: expected {expected:?}, got {actual:?}")
                }
            }
        }
    }
}
