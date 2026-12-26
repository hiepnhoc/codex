//! hcodex: which mapped errors say that they came from a completed HTTP response.
//!
//! The request layer has already retried those on a third-party provider, so the turn must not
//! retry them again (`core::responses_retry` reads the mark). An error inside the stream was
//! retried by nobody and carries no mark. In a file of its own so a sync does not conflict.

use super::*;
use codex_http_client::RetryAfter;
use http::StatusCode;
use pretty_assertions::assert_eq;
use std::time::Duration;

fn http_error(status: u16, body: Value, retry_after: Option<RetryAfter>) -> CodexErr {
    map_api_error(ApiError::Transport(TransportError::Http {
        status: StatusCode::from_u16(status).expect("a status"),
        url: None,
        headers: None,
        body: Some(body.to_string()),
        retry_after,
    }))
}

#[test]
fn overload_and_rate_limit_answers_are_marked_as_http_responses() {
    use serde_json::json;
    let cases = [
        (
            503,
            json!({"error": {"code": "server_is_overloaded", "message": "busy"}}),
            "overloaded",
        ),
        (
            503,
            json!({"error": {"code": "slow_down", "message": "slow down"}}),
            "rate limited",
        ),
        (
            429,
            json!({"error": {"type": "usage_limit_reached", "message": "quota"}}),
            "usage limit",
        ),
        (
            429,
            json!({"error": {"type": "rate_limit_error", "message": "slow down"}}),
            "retry limit",
        ),
        // A body that is not the usual object.
        (429, json!("Too many requests"), "retry limit"),
    ];
    for (status, body, expected) in cases {
        // The advice is added to the mapped error, which must not lose the mark.
        for advice in [None, RetryAfter::from_delay(Duration::from_secs(3))] {
            let error = http_error(status, body.clone(), advice);
            let kind = match error.details() {
                CodexErrorDetails::ServerOverloaded => "overloaded",
                CodexErrorDetails::RateLimitExceeded(_) => "rate limited",
                CodexErrorDetails::UsageLimitReached(_) => "usage limit",
                CodexErrorDetails::RetryLimit(_) => "retry limit",
                _ => "something else",
            };
            assert_eq!(kind, expected, "{status} {body}");
            assert!(error.is_from_http_response(), "{status} {body}");
            assert_eq!(error.retry_after(), advice);
        }
    }
}

#[test]
fn the_same_errors_inside_a_stream_are_not_marked() {
    for error in [
        ApiError::ServerOverloaded { retry_after: None },
        ApiError::RateLimitExceeded {
            message: "slow down".to_string(),
            retry_after: RetryAfter::from_delay(Duration::from_secs(3)),
        },
        ApiError::Stream("the connection closed".to_string()),
    ] {
        let mapped = map_api_error(error);
        assert!(!mapped.is_from_http_response(), "{mapped}");
    }
}
