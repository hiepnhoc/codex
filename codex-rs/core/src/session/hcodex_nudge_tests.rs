use super::hcodex_unfinished_turn_nudge;
use pretty_assertions::assert_eq;

#[test]
fn an_empty_or_missing_final_message_asks_for_the_answer() {
    for text in [None, Some(""), Some("  \n ")] {
        let nudge = hcodex_unfinished_turn_nudge(text).expect("empty message is unfinished");
        assert!(
            nudge.starts_with("[hcodex] Your last reply was empty."),
            "{nudge}"
        );
    }
}

#[test]
fn an_announcement_with_nothing_behind_it_is_unfinished() {
    let nudge = hcodex_unfinished_turn_nudge(Some(
        "I found the helper.\n\nNow let me check the client.py file:\n",
    ))
    .expect("ends with a colon");
    assert_eq!(
        nudge,
        "[hcodex] Your last reply ended with \"Now let me check the client.py file:\" and no action followed. Continue: make the tool call you announced, or if the task is done, give the final answer."
    );
    assert!(hcodex_unfinished_turn_nudge(Some("Let me try the correct patch format...")).is_some());
    assert!(hcodex_unfinished_turn_nudge(Some("Đang kiểm tra tiếp…")).is_some());
}

#[test]
fn a_real_answer_is_left_alone() {
    for text in [
        "Done: the file is fine.",
        "orders/pricing.py:discount_for",
        "Let me know if you need anything else.",
        "```\nfoo:\n```",
        "Steps:\n1. a\n2. b",
    ] {
        assert_eq!(hcodex_unfinished_turn_nudge(Some(text)), None, "{text:?}");
    }
}

#[test]
fn the_quoted_line_is_capped() {
    let long = format!("{}:", "x".repeat(500));
    let nudge = hcodex_unfinished_turn_nudge(Some(&long)).expect("ends with a colon");
    assert!(nudge.len() < 400, "{}", nudge.len());
}
