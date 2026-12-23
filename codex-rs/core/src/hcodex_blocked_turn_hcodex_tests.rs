use super::*;
use pretty_assertions::assert_eq;

fn message(turn: &str, role: &str, text: &str) -> ResponseItemEnvelope {
    let content = if role == "assistant" {
        serde_json::json!([{ "type": "output_text", "text": text }])
    } else {
        serde_json::json!([{ "type": "input_text", "text": text }])
    };
    item(
        turn,
        serde_json::json!({ "type": "message", "role": role, "content": content }),
    )
}

fn item(turn: &str, value: serde_json::Value) -> ResponseItemEnvelope {
    let mut item: ResponseItem = serde_json::from_value(value).expect("valid item");
    item.set_turn_id_if_missing(turn);
    item.into()
}

fn call(turn: &str, id: &str) -> [ResponseItemEnvelope; 2] {
    [
        item(
            turn,
            serde_json::json!({ "type": "function_call", "name": "shell", "arguments": "{}", "call_id": id }),
        ),
        item(
            turn,
            serde_json::json!({ "type": "function_call_output", "call_id": id, "output": "done" }),
        ),
    ]
}

fn note(turn: &str, fragment: impl ContextualUserFragment) -> ResponseItemEnvelope {
    let mut item: ResponseItem = ContextualUserFragment::into(fragment);
    item.set_turn_id_if_missing(turn);
    item.into()
}

fn guidance(turn: &str) -> ResponseItemEnvelope {
    note(
        turn,
        ContentFilterGuidance {
            text: "blocked".into(),
        },
    )
}

fn own_marker(turn: &str) -> ResponseItemEnvelope {
    note(
        turn,
        BlockedTurnMarker {
            text: "removed".into(),
        },
    )
}

fn texts(items: &[ResponseItemEnvelope]) -> Vec<String> {
    items
        .iter()
        .map(|envelope| match &envelope.item {
            ResponseItem::Message { content, .. } => match &content[0] {
                ContentItem::InputText { text } | ContentItem::OutputText { text, .. } => {
                    text.lines().next().unwrap_or_default().to_string()
                }
                other => format!("{other:?}"),
            },
            ResponseItem::FunctionCall { call_id, .. } => format!("call {call_id}"),
            ResponseItem::FunctionCallOutput { call_id, .. } => {
                format!("output {}", call_id.as_deref().unwrap_or_default())
            }
            other => format!("{other:?}"),
        })
        .collect()
}

#[test]
fn hcodex_a_marked_turn_loses_its_content_and_keeps_context_updates() {
    let mut items = vec![
        message("a", "user", "first"),
        message("a", "assistant", "ok"),
    ];
    items.push(message("b", "developer", "<permissions instructions>new"));
    items.push(message(
        "b",
        "user",
        "<environment_context>\n</environment_context>",
    ));
    items.push(message("b", "user", "blocked request"));
    items.extend(call("b", "1"));
    items.push(guidance("b"));
    items.push(own_marker("b"));
    items.push(message("c", "user", "hi"));
    remove_blocked_turns(&mut items);
    assert_eq!(
        texts(&items),
        [
            "first",
            "ok",
            "<permissions instructions>new",
            "<environment_context>",
            "<hcodex_blocked_turn>",
            "hi"
        ]
    );
}

#[test]
fn hcodex_history_without_a_marker_is_untouched() {
    let mut items = vec![message("a", "user", "first"), guidance("a")];
    items.extend(call("a", "1"));
    let before = texts(&items);
    remove_blocked_turns(&mut items);
    assert_eq!(texts(&items), before);
}

/// The model answered after the first block, so that turn was not marked; the next one was.
#[test]
fn hcodex_a_marker_also_removes_an_earlier_turn_that_was_blocked_then_answered() {
    let mut items = vec![
        message("a", "user", "blocked request"),
        guidance("a"),
        message("a", "assistant", "I cannot do that"),
        message("b", "user", "hi"),
        own_marker("b"),
    ];
    remove_blocked_turns(&mut items);
    assert_eq!(texts(&items), ["<hcodex_blocked_turn>"]);
}

#[test]
fn hcodex_the_earlier_marker_keeps_the_work_of_its_own_turn() {
    let mut items = vec![
        message("a", "user", "blocked request"),
        guidance("a"),
        message("b", "user", "fix the build"),
    ];
    items.extend(call("b", "1"));
    items.push(guidance("b"));
    items.push(note(
        "b",
        BlockedEarlierMarker {
            text: "removed".into(),
        },
    ));
    remove_blocked_turns(&mut items);
    assert_eq!(
        texts(&items),
        [
            "fix the build",
            "call 1",
            "output 1",
            "<content_filter_guidance>",
            "<hcodex_blocked_earlier>"
        ]
    );
    // Blocked again: now that turn is the suspect and goes too.
    items.push(message("c", "user", "hi"));
    items.push(own_marker("c"));
    remove_blocked_turns(&mut items);
    assert_eq!(
        texts(&items),
        ["<hcodex_blocked_earlier>", "<hcodex_blocked_turn>"]
    );
}

#[test]
fn hcodex_only_filter_blocks_and_unanswered_messages_are_set_aside() {
    let filter = CodexErr::new(CodexErrorDetails::ContentFilter);
    let empty = CodexErr::Stream("Kiro stream ended without any content".to_string());
    let network = CodexErr::Stream("connection reset".to_string());
    let user = message("b", "user", "do it");
    let blocked = guidance("a");
    let own_guidance = guidance("b");
    let [tool, _] = call("b", "1");
    let (user, blocked, own_guidance, tool) =
        (&user.item, &blocked.item, &own_guidance.item, &tool.item);

    assert_eq!(classify(&network, &[user, own_guidance], &[blocked]), None);
    assert_eq!(classify(&filter, &[user], &[]), Some(BlockedTurn::Filtered));
    assert_eq!(
        classify(&filter, &[user, tool], &[blocked]),
        Some(BlockedTurn::Earlier)
    );
    assert_eq!(
        classify(&empty, &[user, own_guidance], &[]),
        Some(BlockedTurn::Filtered)
    );
    assert_eq!(
        classify(&empty, &[user], &[]),
        Some(BlockedTurn::Unanswered)
    );
    for policy in [
        CodexErrorDetails::CyberPolicy {
            message: "flagged".to_string(),
            context: Box::default(),
        },
        CodexErrorDetails::BioPolicy {
            message: "flagged".to_string(),
        },
    ] {
        let policy = CodexErr::new(policy);
        assert_eq!(classify(&policy, &[user], &[]), Some(BlockedTurn::Filtered));
        assert_eq!(
            classify(&policy, &[user, tool], &[blocked]),
            Some(BlockedTurn::Earlier)
        );
    }
    // Half-done work and no sign of the filter: probably an outage, keep it.
    assert_eq!(classify(&empty, &[user, tool], &[]), None);
}
