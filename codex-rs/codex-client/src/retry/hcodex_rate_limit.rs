//! hcodex: delay for a retried HTTP 429 from a third-party provider.
//!
//! Lives in its own file so `retry.rs` stays close to upstream.
use codex_http_client::RetryAfter;
use codex_http_client::TransportError;
use std::time::Duration;

/// hcodex: the shortest `Retry-After` on a 429 that is followed. Many proxies send `0`, or a
/// date that has passed by the time it is read, without meaning it, and following those spends
/// every retry within a second. The header counts whole seconds, so this keeps `2` (of which a
/// moment has gone when it is compared) and refuses `1`.
const SHORTEST_RETRY_AFTER: Duration = Duration::from_millis(1_500);

/// hcodex: delay for an HTTP 429 that the policy chose to retry (only
/// non-OpenAI providers enable `retry_429`). Honors `Retry-After: <seconds>`
/// when present (capped at 60s) and not too short to mean anything; otherwise
/// waits 2s, 4s, 8s, 16s, 30s — a rate limit will not clear in the ~200ms the
/// generic backoff starts at.
pub(super) fn rate_limit_delay(err: &TransportError, attempt: u64) -> Option<Duration> {
    const FLOOR: Duration = Duration::from_secs(2);
    const MAX_BACKOFF: Duration = Duration::from_secs(30);
    const MAX_RETRY_AFTER: Duration = Duration::from_secs(60);
    let TransportError::Http {
        status, headers, ..
    } = err
    else {
        return None;
    };
    if status.as_u16() != 429 {
        return None;
    }
    let retry_after = headers
        .as_ref()
        .and_then(|h| h.get(http::header::RETRY_AFTER))
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(|secs| Duration::from_secs(secs).min(MAX_RETRY_AFTER))
        .filter(|delay| *delay >= SHORTEST_RETRY_AFTER);
    Some(retry_after.unwrap_or_else(|| {
        FLOOR
            .saturating_mul(1u32 << attempt.saturating_sub(1).min(4) as u32)
            .min(MAX_BACKOFF)
    }))
}

/// hcodex: the longest one HTTP retry waits on a third-party provider's `Retry-After`.
const MAX_PROVIDER_RETRY_AFTER: Duration = Duration::from_secs(60);

/// hcodex: `run_with_retry` sleeps until the server's `Retry-After` deadline before
/// anything above it sees the error, so the cap of `core::responses_retry` never applied
/// here: a proxy answering 503 with `Retry-After: 12353` put the request to sleep for
/// 3h26m. For a third-party provider (the policy retries 429, which only those do) the
/// deadline is at most 60 s away; OpenAI's own advice is kept as it is.
fn cap_retry_after(
    retry_after: Option<RetryAfter>,
    third_party_provider: bool,
) -> Option<RetryAfter> {
    let advice = retry_after?;
    if third_party_provider && advice.remaining_delay() > MAX_PROVIDER_RETRY_AFTER {
        return RetryAfter::from_delay(MAX_PROVIDER_RETRY_AFTER).or(Some(advice));
    }
    Some(advice)
}

/// hcodex: the advice in `err` that `run_with_retry` follows. `None` for a 429 of a third-party
/// provider that asks to come back at once: `rate_limit_delay` then sets the pace.
pub(super) fn usable_retry_after(
    err: &TransportError,
    third_party_provider: bool,
) -> Option<RetryAfter> {
    let advice = cap_retry_after(err.retry_after(), third_party_provider)?;
    let rate_limited = matches!(err, TransportError::Http { status, .. } if status.as_u16() == 429);
    let too_soon =
        third_party_provider && rate_limited && advice.remaining_delay() < SHORTEST_RETRY_AFTER;
    (!too_soon).then_some(advice)
}

#[cfg(test)]
mod tests {
    use super::*;
    use codex_http_client::Request;
    use http::HeaderMap;
    use http::HeaderValue;
    use http::StatusCode;

    fn http_err(status: StatusCode, retry_after: Option<&str>) -> TransportError {
        let mut headers = HeaderMap::new();
        if let Some(value) = retry_after {
            headers.insert(
                http::header::RETRY_AFTER,
                HeaderValue::from_str(value).unwrap(),
            );
        }
        TransportError::Http {
            status,
            url: None,
            retry_after: codex_http_client::RetryAfter::from_headers(&headers),
            headers: Some(headers),
            body: None,
        }
    }

    #[test]
    fn honors_retry_after_seconds_on_429() {
        let err = http_err(StatusCode::TOO_MANY_REQUESTS, Some("3"));
        assert_eq!(rate_limit_delay(&err, 1), Some(Duration::from_secs(3)));
        let err = http_err(StatusCode::TOO_MANY_REQUESTS, Some("600"));
        assert_eq!(rate_limit_delay(&err, 1), Some(Duration::from_secs(60)));
    }

    #[test]
    fn falls_back_to_slow_backoff_without_header() {
        let err = http_err(StatusCode::TOO_MANY_REQUESTS, None);
        assert_eq!(rate_limit_delay(&err, 1), Some(Duration::from_secs(2)));
        assert_eq!(rate_limit_delay(&err, 3), Some(Duration::from_secs(8)));
        assert_eq!(rate_limit_delay(&err, 9), Some(Duration::from_secs(30)));
        let err = http_err(StatusCode::TOO_MANY_REQUESTS, Some("soon"));
        assert_eq!(rate_limit_delay(&err, 1), Some(Duration::from_secs(2)));
    }

    #[test]
    fn backoff_without_header_is_2_4_8_16_30_and_a_zero_attempt_waits_the_floor() {
        let err = http_err(StatusCode::TOO_MANY_REQUESTS, None);
        let secs = |attempt| rate_limit_delay(&err, attempt).map(|d| d.as_secs());
        assert_eq!(
            [
                secs(0),
                secs(1),
                secs(2),
                secs(3),
                secs(4),
                secs(5),
                secs(6)
            ],
            [
                Some(2),
                Some(2),
                Some(4),
                Some(8),
                Some(16),
                Some(30),
                Some(30)
            ]
        );
        assert_eq!(secs(u64::MAX), Some(30));
    }

    #[test]
    fn a_429_without_any_headers_still_gets_the_slow_backoff() {
        let err = TransportError::Http {
            status: StatusCode::TOO_MANY_REQUESTS,
            url: None,
            retry_after: None,
            headers: None,
            body: None,
        };
        assert_eq!(rate_limit_delay(&err, 2), Some(Duration::from_secs(4)));
    }

    #[test]
    fn retry_after_is_trimmed_and_non_numeric_forms_fall_back_to_backoff() {
        let err = http_err(StatusCode::TOO_MANY_REQUESTS, Some(" 5 "));
        assert_eq!(rate_limit_delay(&err, 1), Some(Duration::from_secs(5)));
        let err = http_err(StatusCode::TOO_MANY_REQUESTS, Some("60"));
        assert_eq!(rate_limit_delay(&err, 1), Some(Duration::from_secs(60)));
        // An HTTP-date or a fraction is not a whole number of seconds: backoff applies.
        for value in ["Wed, 21 Oct 2026 07:28:00 GMT", "1.5", "-3"] {
            let err = http_err(StatusCode::TOO_MANY_REQUESTS, Some(value));
            assert_eq!(
                rate_limit_delay(&err, 3),
                Some(Duration::from_secs(8)),
                "{value}"
            );
        }
    }

    #[test]
    fn a_long_retry_after_from_a_third_party_provider_is_capped_at_60s() {
        let long = RetryAfter::from_delay(Duration::from_secs(12_353));
        let capped = cap_retry_after(long, /*third_party_provider*/ true)
            .expect("advice is kept")
            .remaining_delay();
        assert!(capped <= Duration::from_secs(60), "{capped:?}");
        assert!(capped > Duration::from_secs(55), "{capped:?}");
    }

    #[test]
    fn short_advice_and_openai_advice_are_left_alone() {
        let short = RetryAfter::from_delay(Duration::from_secs(5));
        let kept = cap_retry_after(short, /*third_party_provider*/ true)
            .expect("advice is kept")
            .remaining_delay();
        assert!(kept <= Duration::from_secs(5), "{kept:?}");
        let long = RetryAfter::from_delay(Duration::from_secs(12_353));
        let openai = cap_retry_after(long, /*third_party_provider*/ false)
            .expect("advice is kept")
            .remaining_delay();
        assert!(openai > Duration::from_secs(12_000), "{openai:?}");
        assert!(cap_retry_after(None, /*third_party_provider*/ true).is_none());
    }

    /// What `run_with_retry` waits before its first retry, for the errors that have either.
    fn first_wait(err: &TransportError, third_party_provider: bool) -> Option<Duration> {
        usable_retry_after(err, third_party_provider)
            .map(RetryAfter::remaining_delay)
            .or_else(|| rate_limit_delay(err, /*attempt*/ 1))
    }

    #[test]
    fn a_429_that_asks_to_come_back_at_once_waits_the_floor() {
        for value in ["0", "1", " 0 ", "Wed, 21 Oct 2015 07:28:00 GMT"] {
            let err = http_err(StatusCode::TOO_MANY_REQUESTS, Some(value));
            assert!(
                usable_retry_after(&err, /*third_party_provider*/ true).is_none(),
                "{value}"
            );
            assert_eq!(
                first_wait(&err, /*third_party_provider*/ true),
                Some(Duration::from_secs(2)),
                "{value}"
            );
            // Not the same two seconds each time.
            assert_eq!(
                rate_limit_delay(&err, /*attempt*/ 3),
                Some(Duration::from_secs(8)),
                "{value}"
            );
        }
    }

    #[test]
    fn a_429_with_real_advice_waits_as_long_as_it_says() {
        for (value, least, most) in [("2", 1, 2), ("5", 4, 5), ("12353", 55, 60)] {
            let err = http_err(StatusCode::TOO_MANY_REQUESTS, Some(value));
            let wait = first_wait(&err, /*third_party_provider*/ true).expect("a delay");
            assert!(
                wait > Duration::from_secs(least) && wait <= Duration::from_secs(most),
                "{value}: {wait:?}"
            );
        }
    }

    #[test]
    fn the_floor_is_for_the_429_of_a_third_party_provider_only() {
        // A server that says "again now" after a restart, and OpenAI's own advice.
        for (status, third_party_provider) in [
            (StatusCode::SERVICE_UNAVAILABLE, true),
            (StatusCode::SERVICE_UNAVAILABLE, false),
            (StatusCode::TOO_MANY_REQUESTS, false),
        ] {
            let err = http_err(status, Some("0"));
            let advice = usable_retry_after(&err, third_party_provider).expect("advice is kept");
            assert_eq!(advice.remaining_delay(), Duration::ZERO, "{status}");
        }
        assert!(
            usable_retry_after(&TransportError::Timeout, /*third_party_provider*/ true).is_none()
        );
    }

    /// In real time, two seconds: the crate has no paused clock to test with.
    #[tokio::test]
    async fn run_with_retry_does_not_spend_its_retries_on_a_retry_after_of_zero() {
        let policy = crate::RetryPolicy {
            max_attempts: 1,
            base_delay: Duration::from_millis(1),
            retry_on: crate::RetryOn {
                retry_429: true,
                retry_5xx: true,
                retry_transport: true,
            },
        };
        let started = std::time::Instant::now();
        let answer = crate::run_with_retry(
            policy,
            || Request::new(http::Method::GET, "http://localhost/v1/models".to_string()),
            |_request, attempt| async move {
                if attempt == 0 {
                    Err(http_err(StatusCode::TOO_MANY_REQUESTS, Some("0")))
                } else {
                    Ok(attempt)
                }
            },
        )
        .await;
        assert_eq!(answer.expect("the retry succeeds"), 1);
        assert!(started.elapsed() >= Duration::from_secs(2));
    }

    #[test]
    fn leaves_non_429_to_generic_backoff() {
        let err = http_err(StatusCode::SERVICE_UNAVAILABLE, Some("3"));
        assert_eq!(rate_limit_delay(&err, 1), None);
        assert_eq!(rate_limit_delay(&TransportError::Timeout, 1), None);
    }
}
