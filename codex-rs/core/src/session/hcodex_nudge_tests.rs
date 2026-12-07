use super::hcodex_unfinished_turn_nudge;
use super::strip_leaked_reasoning_tags;
use pretty_assertions::assert_eq;

#[test]
fn an_empty_or_missing_final_message_asks_for_the_answer() {
    for text in [
        None,
        Some(""),
        Some("  \n "),
        Some("  (empty)"),
        Some("(none)"),
    ] {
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
    // An announcement that ends in a period (deepseek-3.2, bench 2026-12-06).
    for text in [
        "Let me check the test file to understand what needs to remain working.",
        "Now let me update the function.",
        "I'll read client.py next.",
        "Okay, I need to look at the tests first.",
    ] {
        assert!(
            hcodex_unfinished_turn_nudge(Some(text)).is_some(),
            "{text:?}"
        );
    }
}

#[test]
fn a_real_answer_is_left_alone() {
    for text in [
        "Done: the file is fine.",
        "orders/pricing.py:discount_for",
        "Let me know if you need anything else.",
        "Let me know if you want the other variant.",
        "I'll be honest: this is the only caller.",
        "Should I also update the README?",
        "The caller is discount_for. I will not change anything else.",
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

#[test]
fn leaked_reasoning_tags_are_removed_and_clean_text_is_untouched() {
    assert_eq!(
        strip_leaked_reasoning_tags("Now let's run the tests again:</think>"),
        Some("Now let's run the tests again:".to_string())
    );
    assert_eq!(
        strip_leaked_reasoning_tags("<think>hm</think>The caller is discount_for."),
        Some("hmThe caller is discount_for.".to_string())
    );
    assert_eq!(strip_leaked_reasoning_tags("plain answer"), None);
    // Written about, not leaked: inline code and a fenced block keep their tags.
    assert_eq!(
        strip_leaked_reasoning_tags("The proxy drops `<think>` blocks."),
        None
    );
    assert_eq!(
        strip_leaked_reasoning_tags("Send:\n```\n<think>plan</think>\n```\nand it is cut.</think>"),
        Some("Send:\n```\n<think>plan</think>\n```\nand it is cut.".to_string())
    );
}

#[test]
fn a_patch_written_as_text_is_sent_back_to_the_tool() {
    let text =
        "Here is the change:\n*** Begin Patch\n*** Update File: a.py\n-x\n+y\n*** End Patch\n";
    let nudge = hcodex_unfinished_turn_nudge(Some(text)).expect("patch as text");
    assert!(nudge.contains("apply_patch"), "{nudge}");
    assert!(nudge.contains("nothing was applied"), "{nudge}");
}
