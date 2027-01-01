use super::*;
use crate::compact::collect_user_messages;
use crate::context::is_contextual_user_fragment;
use crate::context::is_user_authorization_message;
use crate::context_manager::is_user_turn_boundary;
use pretty_assertions::assert_eq;

const TEXT: &str = "[hcodex] Your last reply ended with \"Now let me check x:\" and no action followed. Continue: make the tool call you announced, or if the task is done, give the final answer.";

/// What builds before this fragment recorded.
fn bare(text: &str) -> ResponseItem {
    serde_json::from_value(serde_json::json!({
        "type": "message",
        "role": "user",
        "content": [{ "type": "input_text", "text": text }],
    }))
    .expect("a user message")
}

fn content(item: &ResponseItem) -> &[ContentItem] {
    let ResponseItem::Message { content, .. } = item else {
        panic!("expected a message, got {item:?}");
    };
    content
}

#[test]
fn a_nudge_is_not_the_user_whichever_build_wrote_it() {
    let nudge: ResponseItem = ContextualUserFragment::into(HcodexNudge { text: TEXT.into() });
    let ResponseItem::Message { role, .. } = &nudge else {
        panic!("expected a message, got {nudge:?}");
    };
    assert_eq!(role, "user");
    // The model gets the words alone, as before.
    assert_eq!(content(&nudge), [input_text(TEXT)]);

    for item in [
        nudge,
        bare(TEXT),
        bare("[hcodex] Your last reply was empty. If the task is done, give the final answer."),
        bare("[hcodex] Your last reply contains a patch as plain text; nothing was applied."),
        bare(
            "[hcodex] Your last reply said \"I'll create the file.\" but made no tool call, so nothing has been done. Do it now with tool calls.",
        ),
        // As two builds wrote it.
        bare(
            "[hcodex] Your reply said \"I'll create the file.\" but made no tool call, so nothing has been done. Do it now with tool calls.",
        ),
    ] {
        assert!(HcodexNudge::is_in(content(&item)), "{item:?}");
        assert!(is_contextual_user_fragment(&content(&item)[0]), "{item:?}");
        assert!(!is_user_turn_boundary(&item), "{item:?}");
        assert!(!is_user_authorization_message(&item), "{item:?}");
        assert_eq!(collect_user_messages(&[item]).len(), 0);
    }
}

#[test]
fn a_user_who_writes_about_hcodex_is_still_the_user() {
    for text in [
        "[hcodex] is broken, fix it",
        "[hcodex meter] what is this line?",
        "It told me: [hcodex] Your last reply was empty.",
    ] {
        let item = bare(text);
        assert!(!HcodexNudge::is_in(content(&item)), "{text}");
        assert!(is_user_turn_boundary(&item), "{text}");
        assert!(is_user_authorization_message(&item), "{text}");
        assert_eq!(collect_user_messages(&[item]).len(), 1);
    }
}
