//! hcodex: a one-line meter the model sees after each tool step of a turn.
//!
//! The idea is from microsoft/FreeHand: tell the model how full its context is and how long
//! the turn has run, and let it act on that (read less, wrap up, summarize before the
//! context is compacted). The line is descriptive, with no instruction in it:
//!
//! `[hcodex meter] step 7 | context 41,200 tokens used, 86,800 left | 6.4 min elapsed`
//!
//! It is recorded as a developer message after the step's tool outputs, the same place the
//! upstream token-budget reminder goes, so it is only ever appended and the prompt cache
//! prefix stays intact. Feature `hcodex_turn_meter`, off by default, non-OpenAI providers
//! only. No cost figure: with a subscription gateway a price per token means nothing.

use std::time::Duration;
use std::time::Instant;

use codex_features::Feature;
use codex_protocol::models::ContentItem;
use codex_protocol::models::ResponseItem;

use crate::session::context_window::ContextWindowTokenStatus;
use crate::session::session::Session;
use crate::session::turn_context::TurnContext;

pub(super) struct HcodexTurnMeter {
    started: Instant,
    steps: u32,
}

impl HcodexTurnMeter {
    pub(super) fn new() -> Self {
        Self {
            started: Instant::now(),
            steps: 0,
        }
    }

    /// Call after a sampling request whose tool calls have run and been recorded.
    pub(super) async fn record(
        &mut self,
        sess: &Session,
        turn_context: &TurnContext,
        token_status: &ContextWindowTokenStatus,
    ) {
        self.steps += 1;
        if !turn_context
            .config
            .features
            .enabled(Feature::HcodexTurnMeter)
            || turn_context.provider.info().is_openai()
        {
            return;
        }
        let text = meter_line(
            self.steps,
            token_status.active_context_tokens,
            token_status.base_window_tokens_remaining,
            self.started.elapsed(),
        );
        let item = ResponseItem::Message {
            status: None,
            encrypted_content: None,
            id: None,
            role: "developer".to_string(),
            content: vec![ContentItem::InputText { text }],
            phase: None,
            internal_chat_message_metadata_passthrough: None,
        };
        sess.record_conversation_items(
            turn_context,
            turn_context.model_info(),
            std::slice::from_ref(&item),
        )
        .await;
    }
}

/// `tokens_left` is what remains before the context is compacted or the window is full,
/// whichever comes first; `None` when hcodex knows neither limit for this model.
pub(super) fn meter_line(
    step: u32,
    tokens_used: i64,
    tokens_left: Option<i64>,
    elapsed: Duration,
) -> String {
    let used = group_thousands(tokens_used.max(0));
    let context = match tokens_left {
        Some(left) => format!(
            "context {used} tokens used, {} left",
            group_thousands(left.max(0))
        ),
        None => format!("context {used} tokens used"),
    };
    let seconds = elapsed.as_secs();
    let time = if seconds < 60 {
        format!("{seconds} s elapsed")
    } else {
        format!("{:.1} min elapsed", elapsed.as_secs_f64() / 60.0)
    };
    format!("[hcodex meter] step {step} | {context} | {time}")
}

fn group_thousands(value: i64) -> String {
    let digits = value.to_string();
    let mut grouped = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    grouped
}

#[cfg(test)]
#[path = "hcodex_meter_tests.rs"]
mod tests;
