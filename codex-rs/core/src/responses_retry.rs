//! Shared retry and transport fallback decisions for Responses requests.
//! Required compaction shares sampling's retry policy. Optional post-turn work stays bounded.
//! Content-filter guidance is recorded for sampling requests before retry decisions.
//! Server advice controls timing without extending configured retry limits.

use std::time::Duration;

use crate::client::ModelClientSession;
use crate::context::ContentFilterGuidance;
use crate::context::ContextualUserFragment;
use crate::session::session::Session;
use crate::session::step_context::StepContext;
use crate::session::turn_context::TurnContext;
use chrono::DurationRound;
use chrono::TimeDelta;
use chrono::Utc;
use codex_analytics::CompactionPhase;
use codex_client::RetryOperation;
use codex_features::Feature;
use codex_http_client::RetryAfter;
use codex_protocol::error::CodexErr;
use codex_protocol::error::CodexErrKind;
use codex_protocol::error::CodexErrorDetails;
use codex_protocol::protocol::ErrorEvent;
use codex_protocol::protocol::EventMsg;
use codex_protocol::protocol::StreamErrorEvent;
use codex_protocol::protocol::WarningEvent;
use http::StatusCode;
use tokio::time::Instant;
use tracing::warn;

const LONG_RETRY_WAIT: Duration = Duration::from_secs(10);
const INITIAL_CONNECTION_RETRY_DELAY: Duration = Duration::from_secs(5);
const MAX_CONNECTION_RETRY_DELAY: Duration = Duration::from_secs(60);
const MAX_POST_TURN_REMOTE_COMPACTION_RETRIES: u64 = 2;
/// hcodex: longest server `Retry-After` honored for third-party providers. A proxy
/// (cliproxy, 03/11/2026) answered a 503 with `Retry-After: 12353`; sleeping that long
/// parks a sub-agent for hours while the parent's `wait_agent` sees nothing. Capped
/// advice still counts against `stream_max_retries`, so a provider that keeps
/// refusing surfaces as an error within minutes instead.
const MAX_PROVIDER_RETRY_AFTER: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy)]
pub(crate) enum ResponsesStreamRequest {
    Sampling,
    LocalCompaction(CompactionPhase),
    RemoteCompactionV2(CompactionPhase),
}

pub(crate) fn terminal_error_event(err: &CodexErr, message_prefix: Option<String>) -> ErrorEvent {
    let mut error_event = err.to_error_event(message_prefix);
    if let CodexErrorDetails::RetryLimit(limit) = err.details()
        && limit.status == StatusCode::TOO_MANY_REQUESTS
    {
        // This message is replayed on resume, so keep the deadline independent of display time.
        if let Some(delay) = err.server_retry_delay().filter(|delay| !delay.is_zero())
            && let Ok(delay) = TimeDelta::from_std(delay)
            && let Some(deadline) = Utc::now().checked_add_signed(delay)
            && let Ok(deadline) = deadline.duration_round_up(TimeDelta::seconds(1))
        {
            let retry_at = deadline.format("%Y-%m-%d %H:%M:%S UTC");
            error_event
                .message
                .push_str(&format!(". Try again at {retry_at}."));
        } else {
            error_event.message.push_str(
                ". Try again later. If this keeps happening, check your provider's rate limits.",
            );
        }
    }
    error_event
}

/// A new generation cannot repair a terminal provider response or settle the
/// previous attempt's bill. Preserve these outcomes across transport retries,
/// same-turn steering, and compaction's fallback to another model.
pub(crate) fn is_terminal_sampling_outcome(error: &CodexErr) -> bool {
    matches!(
        error.details(),
        CodexErrorDetails::ResponseIncomplete(_)
            | CodexErrorDetails::UsageAccountingFailed(_)
            | CodexErrorDetails::SessionBudgetExceeded
            | CodexErrorDetails::APISpendLimitExceeded(_)
            | CodexErrorDetails::GatewaySpendLimitExceeded { .. }
            | CodexErrorDetails::InferenceHookDenied { .. }
    )
}

pub(crate) struct ResponsesStreamRetryState {
    retries: u64,
    connection_retries: u64,
    connection_retry_delay: Duration,
    /// hcodex: apart from `retries`, so that a dropped stream before the block does not use up
    /// the one attempt the guidance gets.
    hcodex_content_filter_retries: u64,
}

/// hcodex: a third-party provider's refusal that clears by itself and that nothing has retried
/// yet. An error that came as an HTTP response is out: the request layer has already spent
/// `request_max_retries` on it. That covers every `UsageLimitReached` built today; the arm is
/// here for one that would come inside a stream.
pub(crate) fn is_transient_provider_capacity_error(
    err: &CodexErr,
    turn_context: &TurnContext,
) -> bool {
    let provider = turn_context.provider.info();
    if provider.requires_openai_auth || provider.aws.is_some() || err.is_from_http_response() {
        return false;
    }

    match err.details() {
        CodexErrorDetails::ServerOverloaded
        | CodexErrorDetails::RateLimitExceeded(_)
        | CodexErrorDetails::UsageLimitReached(_) => true,
        _ => false,
    }
}

impl Default for ResponsesStreamRetryState {
    fn default() -> Self {
        Self {
            retries: 0,
            connection_retries: 0,
            connection_retry_delay: INITIAL_CONNECTION_RETRY_DELAY,
            hcodex_content_filter_retries: 0,
        }
    }
}

/// Server retry advice retained after stream retries are exhausted. The turn ID
/// prevents a reused Guardian session from applying advice from an earlier review.
pub(crate) struct ExhaustedResponseRetry {
    pub(crate) turn_id: String,
    pub(crate) retry_at: Option<tokio::time::Instant>,
}

/// Returns `Ok(())` when the caller should retry the request loop, or the original error when
/// it is terminal or the retry budget is exhausted.
#[tracing::instrument(level = "trace", skip_all, fields(request = ?request))]
pub(crate) async fn handle_response_stream_error(
    retry_state: &mut ResponsesStreamRetryState,
    err: CodexErr,
    client_session: &mut ModelClientSession,
    sess: &Session,
    step_context: &StepContext,
    request: ResponsesStreamRequest,
) -> Result<(), CodexErr> {
    let turn_context = &step_context.turn;
    if matches!(request, ResponsesStreamRequest::Sampling)
        && matches!(err.details(), CodexErrorDetails::ContentFilter)
    {
        let model_info = &step_context.settings.model_info;
        let guidance = ContentFilterGuidance {
            text: codex_prompts::ResolvedModelMessages::from_model(model_info)
                .content_filter_guidance()
                .to_string(),
        };
        sess.record_conversation_items(
            turn_context,
            model_info,
            &[ContextualUserFragment::into(guidance)],
        )
        .await;
        // hcodex: the guidance gets one chance; more attempts resend the same blocked history.
        if crate::hcodex_blocked_turn::content_filter_retries_exhausted(
            &err,
            retry_state.hcodex_content_filter_retries,
            turn_context.provider.info().requires_openai_auth,
        ) {
            return Err(err);
        }
        retry_state.hcodex_content_filter_retries += 1;
    }
    let (operation, phase) = match request {
        ResponsesStreamRequest::Sampling => (RetryOperation::Sampling, None),
        ResponsesStreamRequest::LocalCompaction(phase) => {
            (RetryOperation::LocalCompaction, Some(phase))
        }
        ResponsesStreamRequest::RemoteCompactionV2(phase) => {
            (RetryOperation::RemoteCompactionV2, Some(phase))
        }
    };
    let retry_count = retry_state.retries.saturating_add(1);
    // hcodex: proxy/gateway overload and quota-probe responses are transient for
    // non-OpenAI providers; they clear in seconds, not the ~200ms generic backoff.
    let provider_capacity = is_transient_provider_capacity_error(&err, turn_context);
    let retry_after = cap_provider_retry_after(
        err.retry_after(),
        turn_context.provider.info().requires_openai_auth,
    );
    let delay = match err.retry_delay(retry_count) {
        Some(delay) if provider_capacity && retry_after.is_none() => {
            delay.max(provider_capacity_backoff(retry_count))
        }
        Some(delay) => delay,
        None if provider_capacity => provider_capacity_backoff(retry_count),
        None => return Err(err),
    };

    let post_turn = matches!(phase, Some(CompactionPhase::PostTurn));
    if turn_context
        .config
        .features
        .enabled(Feature::UnboundedConnectionRetries)
        && !post_turn
        && matches!(err.details(), CodexErrorDetails::ConnectionFailed(_))
        && !turn_context.session_source.is_internal()
        && !turn_context.provider.info().is_amazon_bedrock()
    {
        let retry_delay = retry_state.connection_retry_delay;
        warn!(
            turn_id = %turn_context.sub_id,
            error = %err,
            ?retry_delay,
            "stream connection failed; waiting to retry"
        );
        sess.notify_stream_error(turn_context, "Reconnecting... waiting for network", err)
            .await;
        retry_state.connection_retries = retry_state.connection_retries.saturating_add(1);
        codex_client::record_retry!(retry_state.connection_retries, retry_delay, operation);
        tokio::time::sleep(retry_delay).await;
        retry_state.connection_retry_delay = retry_delay
            .saturating_mul(2)
            .min(MAX_CONNECTION_RETRY_DELAY);
        return Ok(());
    }

    let mut max_retries = turn_context.provider.info().stream_max_retries();
    if post_turn && matches!(request, ResponsesStreamRequest::RemoteCompactionV2(_)) {
        max_retries = max_retries.min(MAX_POST_TURN_REMOTE_COMPACTION_RETRIES);
    }
    let requires_http_fallback = err.requires_http_fallback();
    let switched = (requires_http_fallback || retry_state.retries >= max_retries)
        && client_session.try_switch_fallback_transport(&turn_context.session_telemetry, &err);
    if switched {
        // Changing transport must not bypass the server's retry deadline.
        if let Some(retry_after) = retry_after {
            tokio::time::sleep_until(retry_after.deadline()).await;
        }
        sess.send_event(
            turn_context,
            EventMsg::Warning(WarningEvent {
                message: format!("Falling back from WebSockets to HTTPS transport. {err:#}"),
            }),
        )
        .await;
    }
    // Another request can already have switched this session to HTTP.
    if switched || requires_http_fallback {
        retry_state.retries = 0;
        return Ok(());
    }

    if retry_state.retries < max_retries {
        retry_state.retries = retry_count;
        log_retry(request, turn_context, &err, retry_count, max_retries, delay);

        // hcodex: name provider capacity and rate-limit waits instead of "Reconnecting".
        let status = retry_status_message(&err, provider_capacity, retry_count, max_retries);
        // Keep quick reconnects quiet. Explain long server-directed waits before sleeping.
        let first_websocket_retry =
            retry_count == 1 && sess.services.model_client.responses_websocket_enabled();
        let long_first_wait =
            first_websocket_retry && should_report_first_websocket_retry(&err, delay);
        if long_first_wait && matches!(err.details(), CodexErrorDetails::ServerOverloaded) {
            // The normal disconnect notice retains HTTP 429, but loses typed overloads.
            sess.send_event(
                turn_context,
                EventMsg::StreamError(StreamErrorEvent {
                    message: status,
                    codex_error_info: Some(err.to_codex_protocol_error()),
                    additional_details: Some(err.to_string()),
                }),
            )
            .await;
        } else if !first_websocket_retry || long_first_wait || cfg!(debug_assertions) {
            sess.notify_stream_error(turn_context, status, err).await;
        }
        // Use one clock sample so local backoff telemetry retains the selected delay.
        let now = Instant::now();
        let retry_at = retry_after.map(RetryAfter::deadline).unwrap_or(now + delay);
        let delay = retry_at.saturating_duration_since(now);
        codex_client::record_retry!(retry_count, delay, operation);
        tokio::time::sleep_until(retry_at).await;
        return Ok(());
    }

    sess.services
        .thread_extension_data
        .insert(ExhaustedResponseRetry {
            turn_id: turn_context.sub_id.clone(),
            retry_at: retry_after.map(RetryAfter::deadline),
        });
    Err(err)
}

fn should_report_first_websocket_retry(err: &CodexErr, delay: Duration) -> bool {
    err.retry_after().is_some()
        && delay >= LONG_RETRY_WAIT
        && match err.details() {
            CodexErrorDetails::ServerOverloaded => true,
            CodexErrorDetails::RetryLimit(limit) => limit.status == StatusCode::TOO_MANY_REQUESTS,
            _ => false,
        }
}

/// hcodex: what the UI shows while a retry waits.
fn retry_status_message(
    err: &CodexErr,
    provider_capacity: bool,
    retry_count: u64,
    max_retries: u64,
) -> String {
    match err.details() {
        CodexErrorDetails::ServerOverloaded if provider_capacity => {
            format!("Model at capacity, retrying... {retry_count}/{max_retries}")
        }
        CodexErrorDetails::RateLimitExceeded(_) | CodexErrorDetails::UsageLimitReached(_)
            if provider_capacity =>
        {
            format!("Provider rate limit, retrying... {retry_count}/{max_retries}")
        }
        _ => format!("Reconnecting... {retry_count}/{max_retries}"),
    }
}

/// hcodex: clamps third-party `Retry-After` advice to [`MAX_PROVIDER_RETRY_AFTER`].
/// OpenAI's own advice is left untouched; `None` passes through.
pub(crate) fn cap_provider_retry_after(
    retry_after: Option<RetryAfter>,
    requires_openai_auth: bool,
) -> Option<RetryAfter> {
    let retry_after = retry_after?;
    if requires_openai_auth {
        return Some(retry_after);
    }
    let advised = retry_after.remaining_delay();
    if advised <= MAX_PROVIDER_RETRY_AFTER {
        return Some(retry_after);
    }
    warn!(
        advised_secs = advised.as_secs(),
        capped_secs = MAX_PROVIDER_RETRY_AFTER.as_secs(),
        "provider Retry-After exceeds the hcodex ceiling; retrying sooner"
    );
    RetryAfter::from_delay(MAX_PROVIDER_RETRY_AFTER).or(Some(retry_after))
}

/// hcodex: retry delay for provider capacity and quota-probe responses.
fn provider_capacity_backoff(attempt: u64) -> Duration {
    const BASE: Duration = Duration::from_secs(2);
    const MAX: Duration = Duration::from_secs(30);
    BASE.saturating_mul(1u32 << attempt.saturating_sub(1).min(4) as u32)
        .min(MAX)
}

fn log_retry(
    request: ResponsesStreamRequest,
    turn_context: &TurnContext,
    err: &CodexErr,
    retries: u64,
    max_retries: u64,
    delay: Duration,
) {
    let error_kind: &'static str = CodexErrKind::from(err).into();
    warn!(
        turn_id = %turn_context.sub_id,
        ?request,
        retries,
        max_retries,
        ?delay,
        error_kind,
        http_status_code = err.http_status_code_value(),
        "retrying response stream"
    );
}

#[cfg(test)]
#[path = "responses_retry_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "responses_retry_hcodex_tests.rs"]
mod hcodex_tests;
