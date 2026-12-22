use super::*;
use pretty_assertions::assert_eq;
use std::io::Write;

fn user(text: &str) -> String {
    serde_json::json!({
        "timestamp": "2026-12-22T07:10:46.519Z",
        "type": "response_item",
        "payload": {
            "type": "message",
            "role": "user",
            "content": [{"type": "input_text", "text": text}],
        },
    })
    .to_string()
}

fn assistant(text: &str) -> String {
    serde_json::json!({
        "type": "response_item",
        "payload": {
            "type": "message",
            "role": "assistant",
            "content": [{"type": "output_text", "text": text}],
        },
    })
    .to_string()
}

fn tool_output(bytes: usize) -> String {
    serde_json::json!({
        "type": "response_item",
        "payload": {"type": "function_call_output", "output": "x".repeat(bytes)},
    })
    .to_string()
}

fn rollout(lines: &[String]) -> tempfile::NamedTempFile {
    let mut file = tempfile::NamedTempFile::new().expect("temp file");
    for line in lines {
        writeln!(file, "{line}").expect("write line");
    }
    file.flush().expect("flush");
    file
}

#[test]
fn the_last_user_message_wins_over_the_first() {
    let file = rollout(&[
        user("fix the login bug"),
        assistant("done"),
        user("now add a test for the login bug"),
        assistant("added"),
    ]);
    assert_eq!(
        last_user_message(file.path()),
        Some("now add a test for the login bug".to_string())
    );
}

#[test]
fn a_short_last_message_is_shown_with_the_one_before_it() {
    let file = rollout(&[
        user("write the export to a text file, input and output"),
        assistant("done"),
        user("tiếp tục"),
    ]);
    assert_eq!(
        last_user_message(file.path()),
        Some("tiếp tục ← write the export to a text file, input and output".to_string())
    );

    let file = rollout(&[user("tiếp tục")]);
    assert_eq!(last_user_message(file.path()), Some("tiếp tục".to_string()));
}

#[test]
fn messages_the_harness_wrote_are_skipped() {
    let file = rollout(&[
        user("rename the config key in all three files"),
        user("<environment_context>\n  <cwd>/tmp</cwd>\n</environment_context>"),
        user("<turn_aborted>\nThe user interrupted.\n</turn_aborted>"),
        user("[hcodex] Your last reply was empty."),
        user("# AGENTS.md instructions for /tmp"),
    ]);
    assert_eq!(
        last_user_message(file.path()),
        Some("rename the config key in all three files".to_string())
    );
}

#[test]
fn a_message_that_only_begins_with_an_angle_bracket_is_the_users() {
    let file = rollout(&[user("< 5 ms is the target, why is it 40?")]);
    assert_eq!(
        last_user_message(file.path()),
        Some("< 5 ms is the target, why is it 40?".to_string())
    );
}

#[test]
fn a_message_far_from_the_end_is_found_by_a_larger_tail() {
    let file = rollout(&[
        user("first question"),
        user("the question asked before a long turn"),
        tool_output(300 * 1024),
        tool_output(300 * 1024),
    ]);
    assert_eq!(
        last_user_message(file.path()),
        Some("the question asked before a long turn".to_string())
    );
}

#[test]
fn line_breaks_are_folded_and_a_long_message_is_cut() {
    let file = rollout(&[user("one\n\ntwo\n   three four five six seven")]);
    assert_eq!(
        last_user_message(file.path()),
        Some("one two three four five six seven".to_string())
    );

    let file = rollout(&[user(&"ế".repeat(500))]);
    let message = last_user_message(file.path()).expect("message");
    assert_eq!(message.chars().count(), MAX_CHARS + 1);
    assert!(message.ends_with('…'));
}

#[test]
fn a_session_without_a_user_message_or_without_a_file_gives_nothing() {
    let file = rollout(&[assistant("hello"), "not json".to_string()]);
    assert_eq!(last_user_message(file.path()), None);
    assert_eq!(
        last_user_message(std::path::Path::new("/nonexistent/rollout.jsonl")),
        None
    );
}

#[test]
fn a_search_still_finds_a_session_by_its_first_message() {
    let thread_id = ThreadId::new();
    remember_first_message(thread_id, "Fix The Login Bug");
    assert!(first_message_matches(Some(thread_id), "login"));
    assert!(!first_message_matches(Some(thread_id), "payment"));
    assert!(!first_message_matches(None, "login"));
    assert!(!first_message_matches(Some(ThreadId::new()), "login"));
}

#[tokio::test]
async fn a_page_of_paths_keeps_its_order() {
    let first = rollout(&[user("alpha is the first session here")]);
    let second = rollout(&[user("beta is the second session here")]);
    let messages = last_user_messages(vec![
        Some(first.path().to_path_buf()),
        None,
        Some(second.path().to_path_buf()),
    ])
    .await;
    assert_eq!(
        messages,
        vec![
            Some("alpha is the first session here".to_string()),
            None,
            Some("beta is the second session here".to_string())
        ]
    );
}
