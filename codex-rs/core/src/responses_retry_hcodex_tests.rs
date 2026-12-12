//! hcodex tests for `responses_retry.rs`, kept out of upstream's
//! `responses_retry_tests.rs` so a sync does not conflict there.
use super::MAX_PROVIDER_RETRY_AFTER;
use super::cap_provider_retry_after;
use codex_http_client::RetryAfter;
use std::time::Duration;

/// hcodex: a proxy's multi-hour `Retry-After` must not park the turn.
#[tokio::test]
async fn provider_retry_after_is_capped_for_third_party_providers() {
    tokio::time::pause();
    let advice = RetryAfter::from_delay(Duration::from_secs(12_353)).expect("retry deadline");

    let capped = cap_provider_retry_after(Some(advice), /*requires_openai_auth*/ false)
        .expect("advice is kept");
    assert!(capped.remaining_delay() <= MAX_PROVIDER_RETRY_AFTER);
    assert!(capped.remaining_delay() > MAX_PROVIDER_RETRY_AFTER - Duration::from_millis(5));

    let kept = cap_provider_retry_after(Some(advice), /*requires_openai_auth*/ true)
        .expect("advice is kept");
    assert_eq!(kept.deadline(), advice.deadline());

    let short = RetryAfter::from_delay(Duration::from_secs(10)).expect("retry deadline");
    let unchanged = cap_provider_retry_after(Some(short), /*requires_openai_auth*/ false)
        .expect("advice is kept");
    assert_eq!(unchanged.deadline(), short.deadline());

    assert!(cap_provider_retry_after(None, /*requires_openai_auth*/ false).is_none());
}

/// hcodex: provider capacity waits start at 2 s and double up to a 30 s ceiling; the
/// first attempt (and a zero attempt count) both wait the base delay.
#[test]
fn provider_capacity_backoff_doubles_from_two_seconds_to_a_thirty_second_ceiling() {
    use super::provider_capacity_backoff;
    let secs = |attempt| provider_capacity_backoff(attempt).as_secs();
    assert_eq!(
        [
            secs(0),
            secs(1),
            secs(2),
            secs(3),
            secs(4),
            secs(5),
            secs(6),
            secs(99)
        ],
        [2, 2, 4, 8, 16, 30, 30, 30]
    );
    assert_eq!(provider_capacity_backoff(u64::MAX).as_secs(), 30);
}

/// hcodex: the status line names what is being waited for instead of "Reconnecting".
#[test]
fn retry_status_names_capacity_and_rate_limit_waits_for_third_party_providers() {
    use super::retry_status_message;
    use codex_protocol::error::CodexErr;
    use codex_protocol::error::CodexErrorDetails;

    let rate_limited = CodexErr::new(CodexErrorDetails::RateLimitExceeded("slow down".into()));
    let dropped = CodexErr::Stream("closed before response.completed".to_string());

    assert_eq!(
        retry_status_message(
            &CodexErr::ServerOverloaded,
            /*provider_capacity*/ true,
            1,
            3
        ),
        "Model at capacity, retrying... 1/3"
    );
    assert_eq!(
        retry_status_message(&rate_limited, /*provider_capacity*/ true, 2, 5),
        "Provider rate limit, retrying... 2/5"
    );
    // Not a provider-capacity retry (OpenAI itself, or an HTTP-level error): upstream's wording.
    assert_eq!(
        retry_status_message(
            &CodexErr::ServerOverloaded,
            /*provider_capacity*/ false,
            1,
            3
        ),
        "Reconnecting... 1/3"
    );
    assert_eq!(
        retry_status_message(&rate_limited, /*provider_capacity*/ false, 4, 5),
        "Reconnecting... 4/5"
    );
    // Any other error keeps "Reconnecting" even on a third-party provider.
    assert_eq!(
        retry_status_message(&dropped, /*provider_capacity*/ true, 1, 5),
        "Reconnecting... 1/5"
    );
}
