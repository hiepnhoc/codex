//! hcodex: the message that asks a model to go on when it ended a turn in the middle of its work.
//!
//! The model reads it as a user message, which is what makes the models that need it act on it.
//! Nobody typed it, though: it starts no turn, authorizes nothing, and is not worth keeping when
//! the history is compacted. So it is a contextual fragment, like the notes the harness adds.

use super::ContextualUserFragment;
use codex_protocol::models::ContentItem;
use codex_protocol::models::ContentItemKind;
use codex_protocol::models::ResponseItem;
use codex_protocol::models::input_text;

/// How every nudge starts, the ones in rollouts of older builds included. Longer than the
/// `[hcodex]` tag alone, so that a user who writes about hcodex is still the user.
const OPENING: &str = "[hcodex] Your last reply ";
/// How the reminder for a promise with no tool call started in builds of 2026-12-31 and
/// 2027-01-01, which recognised it nowhere.
const PROMISE_OPENING_BEFORE: &str = "[hcodex] Your reply said \"";

pub(crate) struct HcodexNudge {
    pub(crate) text: String,
}

impl HcodexNudge {
    /// Whether a message is a nudge, whichever build wrote it.
    pub(crate) fn is_in(content: &[ContentItem]) -> bool {
        content
            .iter()
            .any(|part| matches!(part, ContentItem::InputText { text } if Self::matches_text(text)))
    }

    /// Whether an older build recorded this nudge: a bare user message, without the kinds that
    /// tell a harness message from what the user typed.
    pub(crate) fn is_unmarked(item: &ResponseItem) -> bool {
        matches!(item, ResponseItem::Message { role, content, internal_chat_message_metadata_passthrough, .. }
            if role == "user"
                && internal_chat_message_metadata_passthrough
                    .as_ref()
                    .is_none_or(|metadata| metadata.content_item_kinds.is_none())
                && Self::is_in(content))
    }
}

impl ContextualUserFragment for HcodexNudge {
    fn role(&self) -> &'static str {
        "user"
    }

    fn content_kind(&self) -> ContentItemKind {
        ContentItemKind("generic.hcodex_nudge".to_string())
    }

    // No tags around the text: the wording was measured on the models as it is.
    fn markers(&self) -> (&'static str, &'static str) {
        Self::type_markers()
    }

    fn type_markers() -> (&'static str, &'static str) {
        ("", "")
    }

    fn matches_text(text: &str) -> bool {
        let text = text.trim_start();
        text.starts_with(OPENING) || text.starts_with(PROMISE_OPENING_BEFORE)
    }

    fn body(&self) -> ContentItem {
        input_text(self.text.clone())
    }
}

#[cfg(test)]
#[path = "hcodex_nudge_tests.rs"]
mod tests;
