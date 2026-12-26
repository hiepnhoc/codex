//! hcodex: a turn the provider's content filter blocked must not take the session with it.
//!
//! Every request carries the whole history, so once a message is blocked each later request,
//! even "hi", is blocked too. When a turn ends that way it is marked in history, and the prompt
//! projection leaves its content out from then on. The rollout and the screen keep it; the model
//! only learns that a message was blocked and that it must not guess at or retry it.
//! Nothing is reworded or resubmitted: the blocked request stays refused.

use std::collections::HashMap;
use std::collections::HashSet;

use crate::context::ContentFilterGuidance;
use crate::context::ContextualUserFragment;
use crate::context::HcodexNudge;
use crate::event_mapping::is_contextual_user_message_content;
use crate::session::session::Session;
use crate::session::turn_context::TurnContext;
use codex_history::ResponseItemEnvelope;
use codex_protocol::error::CodexErr;
use codex_protocol::error::CodexErrorDetails;
use codex_protocol::models::ContentItem;
use codex_protocol::models::ContentItemKind;
use codex_protocol::models::ResponseItem;
use codex_protocol::models::input_text;
use codex_protocol::protocol::EventMsg;
use codex_protocol::protocol::WarningEvent;

/// One retry lets the model follow the guidance and offer something else. More of them resend
/// the same blocked history.
const MAX_CONTENT_FILTER_RETRIES: u64 = 1;

/// How a proxy reports an upstream that closed the stream with nothing in it (Fusebox, for Kiro).
const EMPTY_RESPONSE: &str = "ended without any content";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BlockedTurn {
    /// The provider named its content filter.
    Filtered,
    /// The provider kept answering this message with nothing.
    Unanswered,
    /// An earlier turn was blocked, then answered, and stayed in history: it is the likelier
    /// cause, and this turn has work worth keeping.
    Earlier,
}

/// Removes its own turn and every earlier turn that carries content-filter guidance.
struct BlockedTurnMarker {
    text: String,
}

/// Removes only the earlier turns.
struct BlockedEarlierMarker {
    text: String,
}

impl ContextualUserFragment for BlockedEarlierMarker {
    fn content_kind(&self) -> ContentItemKind {
        ContentItemKind("generic.hcodex_blocked_earlier".to_string())
    }

    fn role(&self) -> &'static str {
        "developer"
    }

    fn markers(&self) -> (&'static str, &'static str) {
        Self::type_markers()
    }

    fn type_markers() -> (&'static str, &'static str) {
        ("<hcodex_blocked_earlier>", "</hcodex_blocked_earlier>")
    }

    fn body(&self) -> ContentItem {
        input_text(format!("\n{}\n", self.text))
    }
}

impl ContextualUserFragment for BlockedTurnMarker {
    fn content_kind(&self) -> ContentItemKind {
        ContentItemKind("generic.hcodex_blocked_turn".to_string())
    }

    fn role(&self) -> &'static str {
        "developer"
    }

    fn markers(&self) -> (&'static str, &'static str) {
        Self::type_markers()
    }

    fn type_markers() -> (&'static str, &'static str) {
        ("<hcodex_blocked_turn>", "</hcodex_blocked_turn>")
    }

    fn body(&self) -> ContentItem {
        input_text(format!("\n{}\n", self.text))
    }
}

pub(crate) fn content_filter_retries_exhausted(
    err: &CodexErr,
    retries: u64,
    requires_openai_auth: bool,
) -> bool {
    !requires_openai_auth
        && matches!(err.details(), CodexErrorDetails::ContentFilter)
        && retries >= MAX_CONTENT_FILTER_RETRIES
}

/// Called when a turn ends in `err`. Marks the turn when its content is what the provider
/// refuses, and returns the text to show instead of the transport error. A policy refusal keeps
/// its own error and gets a warning next to it.
pub(crate) async fn set_aside_blocked_turn(
    sess: &Session,
    turn_context: &TurnContext,
    err: &CodexErr,
) -> Option<String> {
    let provider = turn_context.provider.info();
    if provider.requires_openai_auth
        || provider.aws.is_some()
        || turn_context.session_source.is_internal()
    {
        return None;
    }
    let mut items = sess.clone_history().await.annotated_items().to_vec();
    remove_blocked_turns(&mut items);
    let (turn, earlier): (Vec<&ResponseItem>, Vec<&ResponseItem>) = items
        .iter()
        .map(|envelope| &envelope.item)
        .partition(|item| item.turn_id() == Some(turn_context.sub_id.as_str()));
    let blocked = match classify(err, &turn, &earlier) {
        Some(blocked) => blocked,
        None if is_empty_response(err) => {
            return Some(format!(
                "{err}\nThe provider returned an empty response several times. If the next message fails the same way, press Esc twice and go back to before your last message."
            ));
        }
        None => return None,
    };
    let tool_calls = turn.iter().filter(|item| is_tool_call(item)).count();
    let text = marker_text(blocked, tool_calls);
    let marker = match blocked {
        BlockedTurn::Earlier => ContextualUserFragment::into(BlockedEarlierMarker { text }),
        BlockedTurn::Filtered | BlockedTurn::Unanswered => {
            ContextualUserFragment::into(BlockedTurnMarker { text })
        }
    };
    sess.record_conversation_items(turn_context, turn_context.model_info(), &[marker])
        .await;
    let message = user_message(blocked, tool_calls);
    if is_policy_refusal(err) {
        // Clients show their own notice for these errors and may ignore the error's text.
        sess.send_event(turn_context, EventMsg::Warning(WarningEvent { message }))
            .await;
        return None;
    }
    Some(message)
}

/// OpenAI's `cyber_policy` and `bio_policy`: final at once, never retried.
fn is_policy_refusal(err: &CodexErr) -> bool {
    matches!(
        err.details(),
        CodexErrorDetails::CyberPolicy { .. } | CodexErrorDetails::BioPolicy { .. }
    )
}

/// The provider said that it refused the content, rather than failing in some other way.
fn is_named_refusal(err: &CodexErr) -> bool {
    matches!(err.details(), CodexErrorDetails::ContentFilter) || is_policy_refusal(err)
}

/// Whether a failed compaction carried a turn the content filter had already blocked. False once
/// such turns are marked, so the caller cannot loop on it.
pub(crate) fn compaction_hit_blocked_turn(
    err: &CodexErr,
    history: &[ResponseItemEnvelope],
    requires_openai_auth: bool,
) -> bool {
    if requires_openai_auth || !(is_empty_response(err) || is_named_refusal(err)) {
        return false;
    }
    let mut items = history.to_vec();
    remove_blocked_turns(&mut items);
    let guidance = ContentFilterGuidance::type_markers().0;
    items
        .iter()
        .any(|envelope| is_developer_note(&envelope.item, guidance))
}

/// Records the marker in the session and returns it for the compaction's own copy of history.
pub(crate) async fn mark_earlier_blocked_turns(
    sess: &Session,
    turn_context: &TurnContext,
) -> ResponseItem {
    let mut marker: ResponseItem = ContextualUserFragment::into(BlockedEarlierMarker {
        text: marker_text(BlockedTurn::Earlier, /*tool_calls*/ 0),
    });
    marker.set_turn_id_if_missing(&turn_context.sub_id);
    sess.record_conversation_items(
        turn_context,
        turn_context.model_info(),
        std::slice::from_ref(&marker),
    )
    .await;
    sess.send_event(
        turn_context,
        EventMsg::Warning(WarningEvent {
            message: "The content filter blocked the compaction because of an earlier request it had already blocked. Compacting again without that request.".to_string(),
        }),
    )
    .await;
    marker
}

fn classify(
    err: &CodexErr,
    turn: &[&ResponseItem],
    earlier: &[&ResponseItem],
) -> Option<BlockedTurn> {
    let empty = is_empty_response(err);
    if !empty && !is_named_refusal(err) {
        return None;
    }
    let guidance = ContentFilterGuidance::type_markers().0;
    let has_guidance =
        |items: &[&ResponseItem]| items.iter().any(|item| is_developer_note(item, guidance));
    let earlier_was_blocked = has_guidance(earlier);
    // Kiro names the filter on some attempts and returns nothing on others.
    if !empty || has_guidance(turn) {
        let has_work = turn.iter().any(|item| is_tool_call(item));
        return Some(if earlier_was_blocked && has_work {
            BlockedTurn::Earlier
        } else {
            BlockedTurn::Filtered
        });
    }
    // An empty stream can also be an outage. Set the turn aside only while that costs nothing
    // but a message the user can send again.
    let answered = turn.iter().any(|item| {
        is_tool_call(item)
            || matches!(item, ResponseItem::Message { role, .. } if role == "assistant")
    });
    match (answered, earlier_was_blocked) {
        (false, _) => Some(BlockedTurn::Unanswered),
        (true, true) => Some(BlockedTurn::Earlier),
        (true, false) => None,
    }
}

fn is_empty_response(err: &CodexErr) -> bool {
    matches!(err.details(), CodexErrorDetails::Stream(message) if message.contains(EMPTY_RESPONSE))
}

fn is_tool_call(item: &ResponseItem) -> bool {
    matches!(
        item,
        ResponseItem::FunctionCall { .. }
            | ResponseItem::CustomToolCall { .. }
            | ResponseItem::LocalShellCall { .. }
            | ResponseItem::ToolSearchCall { .. }
            | ResponseItem::WebSearchCall { .. }
            | ResponseItem::ImageGenerationCall { .. }
    )
}

fn is_developer_note(item: &ResponseItem, opening_tag: &str) -> bool {
    matches!(item, ResponseItem::Message { role, content, .. } if role == "developer"
        && content.iter().any(|part| matches!(part,
            ContentItem::InputText { text } if text.trim_start().starts_with(opening_tag))))
}

fn marker_text(blocked: BlockedTurn, tool_calls: usize) -> String {
    let what = match blocked {
        BlockedTurn::Filtered => {
            "The user's message at this point was blocked by the provider's content filter, and the whole turn was removed from your context."
        }
        BlockedTurn::Unanswered => {
            "The user's message at this point got only empty responses from the provider, and the whole turn was removed from your context."
        }
        BlockedTurn::Earlier => {
            "An earlier message of the user was blocked by the provider's content filter, and that whole turn was removed from your context."
        }
    };
    let work = match (blocked, tool_calls) {
        (BlockedTurn::Earlier, _) | (_, 0) => String::new(),
        (_, calls) => format!(
            " {calls} tool call(s) ran in that turn, so files or processes may have changed: check the current state before relying on it."
        ),
    };
    format!(
        "{what}{work} Do not guess what it asked and do not try to carry it out. If the user refers to it, say that it was blocked and removed, and ask what else they need. Continue with their other requests as usual."
    )
}

fn user_message(blocked: BlockedTurn, tool_calls: usize) -> String {
    let work = if tool_calls == 0 {
        String::new()
    } else {
        format!(" The model also no longer sees the {tool_calls} tool call(s) of this turn.")
    };
    match blocked {
        BlockedTurn::Filtered => format!(
            "The model's content filter blocked this request. It was removed from the model's context, so this session still works: carry on with your next message.{work} Asking for the same thing again will probably be blocked again."
        ),
        BlockedTurn::Unanswered => format!(
            "The provider returned only empty responses to this message; it may have refused it, or it may be down. The message was removed from the model's context, so this session still works.{work} Send it again if you still need it."
        ),
        BlockedTurn::Earlier => {
            "The model's content filter stopped this turn, most likely because of an earlier request it had already blocked. That request was removed from the model's context and the work of this turn was kept: send your next message to continue.".to_string()
        }
    }
}

/// Where a marked turn ends: content of the turn recorded before this position is removed.
fn blocked_turn_ends(items: &[ResponseItemEnvelope]) -> HashMap<String, usize> {
    let own = BlockedTurnMarker::type_markers().0;
    let earlier = BlockedEarlierMarker::type_markers().0;
    let guidance = ContentFilterGuidance::type_markers().0;
    let mut ends = HashMap::new();
    let mut guided: Vec<&str> = Vec::new();
    for (index, envelope) in items.iter().enumerate() {
        let Some(turn_id) = envelope.turn_id() else {
            continue;
        };
        if is_developer_note(&envelope.item, guidance) {
            guided.push(turn_id);
        } else if is_developer_note(&envelope.item, own) {
            ends.insert(turn_id.to_string(), index);
            ends.extend(guided.drain(..).map(|id| (id.to_string(), index)));
        } else if is_developer_note(&envelope.item, earlier) {
            let (this_turn, others): (Vec<_>, Vec<_>) =
                guided.drain(..).partition(|id| *id == turn_id);
            ends.extend(others.into_iter().map(|id| (id.to_string(), index)));
            guided = this_turn;
        }
    }
    ends
}

/// Leaves the content of marked turns out of a prompt or of a compacted history.
pub(crate) fn remove_blocked_turns(items: &mut Vec<ResponseItemEnvelope>) {
    let blocked = blocked_turn_ends(items);
    if blocked.is_empty() {
        return;
    }
    let mut index = 0;
    let mut removed_calls = HashSet::new();
    items.retain(|envelope| {
        let position = index;
        index += 1;
        let in_blocked_turn = envelope
            .turn_id()
            .and_then(|turn_id| blocked.get(turn_id))
            .is_some_and(|end| position < *end);
        let remove = (in_blocked_turn && is_turn_content(&envelope.item))
            || output_call_id(&envelope.item).is_some_and(|id| removed_calls.contains(id));
        if remove && let Some(id) = call_id(&envelope.item) {
            removed_calls.insert(id.to_string());
        }
        !remove
    });
}

/// Context updates and compaction summaries recorded during the turn describe the session, not
/// the blocked request, and later updates build on them. A nudge does not: it quotes the turn.
fn is_turn_content(item: &ResponseItem) -> bool {
    match item {
        ResponseItem::Message { role, content, .. } => match role.as_str() {
            "user" if HcodexNudge::is_in(content) => true,
            "user" => {
                !is_contextual_user_message_content(content)
                    && !content.iter().any(|part| {
                        matches!(part,
                        ContentItem::InputText { text } if crate::compact::is_summary_message(text))
                    })
            }
            "assistant" => true,
            _ => is_developer_note(item, ContentFilterGuidance::type_markers().0),
        },
        ResponseItem::Compaction { .. }
        | ResponseItem::ContextCompaction { .. }
        | ResponseItem::CompactionTrigger { .. }
        | ResponseItem::ConfigurationUpdate { .. }
        | ResponseItem::AdditionalTools { .. }
        | ResponseItem::Other => false,
        _ => true,
    }
}

fn call_id(item: &ResponseItem) -> Option<&str> {
    match item {
        ResponseItem::FunctionCall { call_id, .. }
        | ResponseItem::CustomToolCall { call_id, .. } => Some(call_id),
        _ => None,
    }
}

fn output_call_id(item: &ResponseItem) -> Option<&str> {
    match item {
        ResponseItem::FunctionCallOutput { call_id, .. } => call_id.as_deref(),
        ResponseItem::CustomToolCallOutput { call_id, .. } => Some(call_id),
        _ => None,
    }
}

#[cfg(test)]
#[path = "hcodex_blocked_turn_hcodex_tests.rs"]
mod hcodex_tests;
