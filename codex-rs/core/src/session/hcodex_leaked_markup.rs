//! hcodex: tool-call markers and reasoning tags that a gateway left in the text of a message.
//!
//! They are taken out before the message is stored: a turn's reply (`turn.rs`) and a compaction
//! summary (`compact.rs`), which would carry them into every later prompt.

use crate::session::turn_context::TurnContext;
use codex_protocol::models::ContentItem;
use codex_protocol::models::ResponseItem;

/// Openers of a model's native tool-call syntax that show up as plain text
/// when a gateway does not translate them (DeepSeek through Fusebox ends a message
/// with `<｜DSML｜function_calls`). The call itself arrives separately; the text is noise.
const LEAKED_TOOL_MARKERS: &[&str] = &[
    "<｜DSML｜",
    "<|DSML|",
    "<｜tool▁calls▁begin｜",
    "<|tool_calls_begin|",
    "<｜tool▁call▁begin｜",
    "<|tool_call_begin|",
];

/// The text up to the first leaked marker, trimmed; `None` when there is nothing to strip.
/// A marker inside backticks is left alone, as in `strip_leaked_reasoning_tags`: cutting there
/// would throw away the rest of an answer that explains the marker.
pub(super) fn strip_leaked_tool_markup(text: &str) -> Option<String> {
    let last = text.matches('`').count();
    let mut start = 0;
    for (index, piece) in text.split('`').enumerate() {
        // Every second piece of a split on backticks is code, inline or fenced. The last one is
        // not when no backtick closes it, and a leaked call is what ends a message.
        let is_code = index % 2 == 1 && index != last;
        let marker = LEAKED_TOOL_MARKERS
            .iter()
            .filter_map(|marker| piece.find(marker))
            .min();
        if !is_code && let Some(at) = marker {
            return Some(text[..start + at].trim_end().to_string());
        }
        start += piece.len() + 1;
    }
    None
}

/// Takes leaked tool markers and reasoning tags out of a finished assistant message. OpenAI
/// itself never emits these; every other provider may sit behind a translating gateway.
pub(crate) fn hcodex_strip_leaked_markup(
    mut item: ResponseItem,
    turn_context: &TurnContext,
) -> ResponseItem {
    if turn_context.provider.info().is_openai() {
        return item;
    }
    if let ResponseItem::Message { role, content, .. } = &mut item
        && role == "assistant"
    {
        for entry in content.iter_mut() {
            if let ContentItem::OutputText { text, .. } = entry {
                if let Some(clean) = strip_leaked_tool_markup(text) {
                    tracing::warn!(
                        provider = %turn_context.provider.info().name,
                        "stripped a leaked tool-call marker from an assistant message"
                    );
                    *text = clean;
                }
                if let Some(clean) = strip_leaked_reasoning_tags(text) {
                    *text = clean;
                }
            }
        }
    }
    item
}

/// DeepSeek's reasoning delimiters left in the visible text by a gateway that
/// removed the thinking itself ("Now let's run the tests again:</think>"). The tags go, the
/// words stay; `None` when there is nothing to remove. A tag inside backticks is left alone:
/// there the model is writing about the tag (a parser, a prompt), it is not a leak.
pub(super) fn strip_leaked_reasoning_tags(text: &str) -> Option<String> {
    const TAGS: &[&str] = &["</think>", "<think>", "</thinking>", "<thinking>"];
    if !TAGS.iter().any(|tag| text.contains(tag)) {
        return None;
    }
    let mut removed = false;
    // Every second piece of a split on backticks is code, inline or fenced.
    let pieces: Vec<String> = text
        .split('`')
        .enumerate()
        .map(|(index, piece)| {
            let mut piece = piece.to_string();
            if index % 2 == 0 {
                for tag in TAGS {
                    if piece.contains(tag) {
                        piece = piece.replace(tag, "");
                        removed = true;
                    }
                }
            }
            piece
        })
        .collect();
    removed.then(|| pieces.join("`").trim_end().to_string())
}
