//! Classify tile responses for the archive.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use wpa_contracts::{ETag, Outcome};

/// The wait assumed when a 429 carries no usable `Retry-After`, and the least an HTTP-date
/// one waits: a date is only as exact as the two clocks agree.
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

/// Interpret a tile response to a request sent at `now`, `conditional` when it carried an
/// `If-None-Match`.
///
/// A painted tile carries its `Last-Modified` as Unix milliseconds when that is a valid
/// HTTP-date, and its `ETag` when that is a valid entity-tag; without one it carries an empty
/// validator, which is never sent back. A 304 answers only a conditional request. A 429 becomes
/// [`Outcome::Throttled`] for its `Retry-After`, in delay-seconds or until an HTTP-date (at
/// least [`DEFAULT_RETRY_AFTER`]), capped at [`MAX_RETRY_AFTER`]; a missing or unreadable
/// header waits [`DEFAULT_RETRY_AFTER`].
pub fn classify(status: u16, headers: Headers, body: Vec<u8>, conditional: bool, now: SystemTime) -> Outcome {
    match status {
        200 => Outcome::Painted {
            bytes: body,
            etag: ETag(headers.etag.map(str::trim).filter(|tag| is_entity_tag(tag)).unwrap_or_default().to_owned()),
            modified_ms: headers.last_modified.and_then(unix_ms),
        },
        304 if conditional => Outcome::Unchanged,
        304 => Outcome::Err("304 to a request without a validator".into()),
        404 => Outcome::Empty,
        429 => Outcome::Throttled { retry_after: throttle(headers.retry_after, now) },
        _ => Outcome::Err(format!("unexpected status {status}")),
    }
}

/// How long a 429 with this `Retry-After` header holds its lane, from `now`.
pub fn throttle(header: Option<&str>, now: SystemTime) -> Duration {
    header
        .and_then(|value| retry_after(value.trim(), now))
        .map_or(DEFAULT_RETRY_AFTER, |wait| wait.min(MAX_RETRY_AFTER))
}

/// A `Retry-After` as the wait from `now`: delay-seconds, or the time until an HTTP-date.
/// Delay-seconds past `u64` wait the longest.
fn retry_after(value: &str, now: SystemTime) -> Option<Duration> {
    if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) {
        return Some(Duration::from_secs(value.parse().unwrap_or(u64::MAX)));
    }
    let at = httpdate::parse_http_date(value).ok()?;
    Some(at.duration_since(now).unwrap_or_default().max(DEFAULT_RETRY_AFTER))
}

/// Whether `tag` is an RFC 9110 entity-tag within the archive's byte limit.
/// `*` and unquoted values match any or no representation when sent back, so they are no
/// validator.
pub(crate) fn is_entity_tag(tag: &str) -> bool {
    if tag.len() > ETag::MAX_BYTES {
        return false;
    }
    let opaque = tag.strip_prefix("W/").unwrap_or(tag).as_bytes();
    match opaque {
        [b'"', inner @ .., b'"'] => inner.iter().all(|&c| c == 0x21 || (0x23..=0x7E).contains(&c) || c >= 0x80),
        _ => false,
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
        let longest = format!("\"{}\"", "a".repeat(254));
        let oversized = format!("\"{}\"", "a".repeat(255));
        let body = vec![0, 255];
        let throttled = |secs| Outcome::Throttled {
            retry_after: Duration::from_secs(secs),
        };
        let painted = |etag: &str, modified_ms| Outcome::Painted {
            bytes: body.clone(),
            etag: ETag(etag.into()),
            modified_ms,
        };
        let with = |etag, retry_after, last_modified| Headers { etag, retry_after, last_modified };
        let none = Headers::default();
        // 2026-12-07T20:31:20Z, the Last-Modified of a live tile.
        let modified = "Mon, 07 Dec 2026 20:31:20 GMT";
        let now = UNIX_EPOCH + Duration::from_millis(1_796_675_480_000);
        let cases = [
            (200, with(Some(etag), None, Some(modified)), true, painted(etag, Some(1_796_675_480_000))),
            (200, with(Some(etag), None, None), true, painted(etag, None)),
            (200, with(Some(&longest), None, None), true, painted(&longest, None)),
            (200, with(Some(&oversized), None, None), true, painted("", None)),
            (200, with(Some(etag), None, Some("yesterday")), true, painted(etag, None)),
            (200, none, true, painted("", None)),
            (200, with(Some(""), None, None), true, painted("", None)),
            (200, with(Some("*"), None, None), true, painted("", None)),
            (200, with(Some("rev-1"), None, None), true, painted("", None)),
            (200, with(Some(r#""a"b""#), None, None), true, painted("", None)),
            (304, none, true, Outcome::Unchanged),
            (304, none, false, Outcome::Err("304 to a request without a validator".into())),
            (404, none, false, Outcome::Empty),
            (429, with(None, Some("7"), None), false, throttled(7)),
            (429, none, false, throttled(1)),
            (429, with(None, Some("Mon, 07 Dec 2026 20:31:50 GMT"), None), false, throttled(30)),
            (429, with(None, Some("Mon, 07 Dec 2026 20:31:00 GMT"), None), false, throttled(1)),
            (429, with(None, Some("soon"), None), false, throttled(1)),
            (429, with(None, Some("18446744073709551615"), None), false, throttled(24 * 60 * 60)),
            (429, with(None, Some("99999999999999999999999"), None), false, throttled(24 * 60 * 60)),
            (500, none, false, Outcome::Err("unexpected status 500".into())),
        ];

        for (status, headers, conditional, expected) in cases {
            let actual = classify(status, headers, body.clone(), conditional, now);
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
