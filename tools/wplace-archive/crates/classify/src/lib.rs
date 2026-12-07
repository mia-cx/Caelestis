//! Classify tile responses for the archive.

use std::time::Duration;

use wpa_contracts::{ETag, Outcome};

/// The wait assumed when a 429 carries no `Retry-After` in delay-seconds.
pub const DEFAULT_RETRY_AFTER: Duration = Duration::from_secs(1);
/// The longest `Retry-After` honoured. The header is the server's word, and an absurd value
/// would otherwise hold a lane forever or overflow the deadline computed from it.
pub const MAX_RETRY_AFTER: Duration = Duration::from_secs(24 * 60 * 60);

/// Interpret a tile response, requiring a validator to archive a painted tile.
///
/// A 429 becomes [`Outcome::Throttled`] for its `Retry-After` in delay-seconds, capped at
/// [`MAX_RETRY_AFTER`]; a missing header or an HTTP-date waits [`DEFAULT_RETRY_AFTER`].
pub fn classify(
    status: u16,
    etag_header: Option<&str>,
    retry_after_header: Option<&str>,
    body: Vec<u8>,
) -> Outcome {
    match status {
        200 => match etag_header.filter(|tag| !tag.is_empty()) {
            Some(tag) => Outcome::Painted {
                bytes: body,
                etag: ETag(tag.to_owned()),
            },
            None => Outcome::Err("200 response arrived without a validator".into()),
        },
        304 => Outcome::Unchanged,
        404 => Outcome::Empty,
        429 => Outcome::Throttled {
            retry_after: retry_after_header
                .and_then(|value| value.trim().parse().ok())
                .map_or(DEFAULT_RETRY_AFTER, |secs| Duration::from_secs(secs).min(MAX_RETRY_AFTER)),
        },
        _ => Outcome::Err(format!("unexpected status {status}")),
    }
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
        let cases = [
            (
                200,
                Some(etag),
                None,
                Outcome::Painted {
                    bytes: body.clone(),
                    etag: ETag(etag.into()),
                },
            ),
            (200, None, None, Outcome::Err(missing_validator.into())),
            (200, Some(""), None, Outcome::Err(missing_validator.into())),
            (304, None, None, Outcome::Unchanged),
            (404, None, None, Outcome::Empty),
            (429, None, Some("7"), throttled(7)),
            (429, None, None, throttled(1)),
            (429, None, Some("Wed, 21 Oct 2026 07:28:00 GMT"), throttled(1)),
            (429, None, Some("18446744073709551615"), throttled(24 * 60 * 60)),
            (500, None, None, Outcome::Err("unexpected status 500".into())),
        ];

        for (status, header, retry_after, expected) in cases {
            let actual = classify(status, header, retry_after, body.clone());
            match (actual, expected) {
                (
                    Outcome::Painted { bytes, etag },
                    Outcome::Painted {
                        bytes: expected_bytes,
                        etag: expected_etag,
                    },
                ) => assert_eq!((bytes, etag), (expected_bytes, expected_etag)),
                (Outcome::Unchanged, Outcome::Unchanged) | (Outcome::Empty, Outcome::Empty) => {}
                (
                    Outcome::Throttled { retry_after: wait },
                    Outcome::Throttled { retry_after: expected },
                ) => assert_eq!(wait, expected, "{status} {retry_after:?}"),
                (Outcome::Err(message), Outcome::Err(expected)) => {
                    assert_eq!(message, expected, "{status} {header:?}");
                }
                (actual, expected) => {
                    panic!("{status} {header:?}: expected {expected:?}, got {actual:?}")
                }
            }
        }
    }
}
