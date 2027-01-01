use super::hcodex_leaked_markup::strip_leaked_reasoning_tags;
use super::hcodex_leaked_markup::strip_leaked_tool_markup;
use super::hcodex_nudge::hcodex_line_announces_an_action;
use super::hcodex_nudge::hcodex_unfinished_turn_nudge;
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

/// Last lines of failed attempts in the bench of 2026-12-30 (deepseek-3.2, minimax-m2.1): the
/// line opens with a statement, and the announcement is its last sentence.
#[test]
fn an_announcement_at_the_end_of_a_line_is_unfinished_too() {
    for (text, announced) in [
        (
            "All tests pass. Now let me update `docs/api.md` to include the new function as required by AGENTS.md.",
            "Now let me update `docs/api.md` to include the new function as required by AGENTS.md.",
        ),
        (
            "I need to run the test command. Let me do that now.",
            "Let me do that now.",
        ),
        (
            "All sub-agents have reported. Now I'll write the `slowest.json` file with the results.",
            "Now I'll write the `slowest.json` file with the results.",
        ),
        (
            "It doesn't reject \"1h1h\" which should raise a ValueError. Let me check my implementation and fix this. First, let me see what I implemented.",
            "First, let me see what I implemented.",
        ),
        (
            "Let me apply the fix to the dedupe.py file. I need to convert DEDUPE_WINDOW_S from seconds to milliseconds for proper comparison.",
            "I need to convert DEDUPE_WINDOW_S from seconds to milliseconds for proper comparison.",
        ),
        (
            "The tests are green.\n\n**The docs are stale. Let me start with the money.py file.**",
            "Let me start with the money.py file.",
        ),
    ] {
        assert_eq!(
            hcodex_unfinished_turn_nudge(Some(text)),
            Some(format!(
                "[hcodex] Your last reply ended with \"{announced}\" and no action followed. Continue: make the tool call you announced, or if the task is done, give the final answer."
            )),
            "{text:?}"
        );
    }
}

#[test]
fn a_last_sentence_that_closes_the_answer_is_left_alone() {
    for text in [
        "The caller is discount_for. I will not change anything else.",
        "Fixed in parser.py. I'll never touch the generated files.",
        "Both tests pass. Let me know if you want the other variant.",
        "The patch is applied. Should I also update the README?",
        "Done. The function now returns None.",
        "Renamed in v1.2. All callers updated.",
        // No white space after the stop: one sentence, and it opens with a statement.
        "It is in config.py.Let me be exact about the line",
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

#[test]
fn the_patch_nudge_leaves_a_patch_the_user_only_asked_to_see_unapplied() {
    let text = "*** Begin Patch\n*** Update File: a.py\n-x\n+y\n*** End Patch\n";
    let nudge = hcodex_unfinished_turn_nudge(Some(text)).expect("patch as text");
    // The harness cannot tell "apply this" from "show me a patch": the model decides,
    // and the reply the nudge asks for when nothing should be applied ends the turn.
    assert!(nudge.contains("only asked to see a patch"), "{nudge}");
    assert!(nudge.contains("do not apply it"), "{nudge}");
    assert_eq!(
        hcodex_unfinished_turn_nudge(Some("Patch shown above, not applied.")),
        None
    );
}

#[test]
fn a_leaked_tool_call_opener_is_cut_with_everything_after_it() {
    assert_eq!(
        strip_leaked_tool_markup(
            "Running the tests now.\n\n<｜DSML｜function_calls>\n<｜DSML｜invoke name=\"x\">"
        ),
        Some("Running the tests now.".to_string())
    );
    // The ASCII spelling some gateways produce.
    assert_eq!(
        strip_leaked_tool_markup("I will look.  <|DSML|function_calls"),
        Some("I will look.".to_string())
    );
    assert_eq!(
        strip_leaked_tool_markup("ok <｜tool▁calls▁begin｜{\"name\":\"x\"}"),
        Some("ok".to_string())
    );
    assert_eq!(
        strip_leaked_tool_markup("ok <|tool_call_begin|>x"),
        Some("ok".to_string())
    );
}

#[test]
fn the_earliest_leaked_marker_wins_and_a_message_that_is_only_markup_becomes_empty() {
    assert_eq!(
        strip_leaked_tool_markup("a <|DSML|b <｜tool▁call▁begin｜c"),
        Some("a".to_string())
    );
    assert_eq!(
        strip_leaked_tool_markup("<|tool_calls_begin|>x"),
        Some(String::new())
    );
}

#[test]
fn an_answer_that_explains_the_marker_is_kept_whole() {
    for text in [
        "The parser drops `<|DSML|` openers. The second rule trims the text.",
        "It looks for:\n```rust\nconst MARKER: &str = \"<|DSML|\";\n```\nand cuts there.",
        "`<｜tool▁calls▁begin｜` and `<|tool_call_begin|` are the two spellings.",
    ] {
        assert_eq!(strip_leaked_tool_markup(text), None, "{text}");
    }
}

#[test]
fn a_leak_after_code_or_after_an_open_backtick_is_still_cut() {
    assert_eq!(
        strip_leaked_tool_markup("`client.py` drops `<|DSML|` too. <|DSML|function_calls"),
        Some("`client.py` drops `<|DSML|` too.".to_string())
    );
    // A leak ends the message, so nothing closes the backtick before it.
    assert_eq!(
        strip_leaked_tool_markup("Now `foo.py\n<|DSML|function_calls>"),
        Some("Now `foo.py".to_string())
    );
}

#[test]
fn text_without_a_leaked_marker_is_not_touched() {
    assert_eq!(strip_leaked_tool_markup("plain answer"), None);
    assert_eq!(strip_leaked_tool_markup(""), None);
    // Angle brackets and pipes on their own are ordinary text.
    assert_eq!(strip_leaked_tool_markup("use `a | b` and <T>"), None);
}

#[test]
fn every_reasoning_tag_spelling_is_removed() {
    assert_eq!(
        strip_leaked_reasoning_tags("done</thinking>"),
        Some("done".to_string())
    );
    assert_eq!(
        strip_leaked_reasoning_tags("<thinking>"),
        Some(String::new())
    );
    assert_eq!(
        strip_leaked_reasoning_tags("<think>a</think> b </think>"),
        Some("a b".to_string())
    );
}

#[test]
fn a_reasoning_tag_in_code_stays_while_one_in_prose_goes() {
    assert_eq!(
        strip_leaked_reasoning_tags("`<think>` opens it and </think>"),
        Some("`<think>` opens it and".to_string())
    );
    // Only inside code: nothing to remove.
    assert_eq!(strip_leaked_reasoning_tags("the tag is `</think>`"), None);
    assert_eq!(
        strip_leaked_reasoning_tags("```\n<think>\n```\nafter</think>"),
        Some("```\n<think>\n```\nafter".to_string())
    );
}

#[test]
fn a_line_that_ends_in_a_colon_or_an_ellipsis_announces_an_action() {
    for line in [
        "Now let me check the client.py file:",
        "Running the tests...",
        "Đang kiểm tra tiếp…",
        "   Next step:   ",
    ] {
        assert!(hcodex_line_announces_an_action(line), "{line:?}");
    }
}

#[test]
fn an_opening_promise_without_a_second_clause_announces_an_action() {
    for line in [
        "Let me check the test file.",
        "Then, I'll run cargo test.",
        "First I need to read the config.",
        "OK, let's update the function.",
        "ok I will fix it",
        "LET ME CHECK THE FILE.",
        "I'm going to rewrite the parser",
        "We need to rename the key in three files.",
    ] {
        assert!(hcodex_line_announces_an_action(line), "{line:?}");
    }
}

#[test]
fn answers_sign_offs_and_questions_do_not_announce_an_action() {
    for line in [
        "The caller is discount_for.",
        "Nowhere else uses it.",
        "Nextcloud is not involved.",
        "Let me know if you need anything else.",
        "Let me know if you need more:",
        "Should I also update the README?",
        "I'll be honest: this is the only caller.",
        "I will not change it. The tests already pass.",
        "Done.",
        "",
    ] {
        assert!(!hcodex_line_announces_an_action(line), "{line:?}");
    }
}

#[test]
fn the_empty_answer_placeholders_a_model_writes_count_as_empty() {
    for text in ["(no output)", " (none) ", "(empty)\n"] {
        let nudge = hcodex_unfinished_turn_nudge(Some(text)).expect("placeholder is empty");
        assert!(
            nudge.starts_with("[hcodex] Your last reply was empty."),
            "{nudge}"
        );
    }
    // A sentence that merely mentions the word is an answer.
    assert_eq!(
        hcodex_unfinished_turn_nudge(Some("The list is (empty) by design.")),
        None
    );
}

#[test]
fn only_the_last_non_blank_line_decides_and_blank_tails_are_skipped() {
    // An announcement earlier in the message followed by a real answer is finished.
    assert_eq!(
        hcodex_unfinished_turn_nudge(Some(
            "Let me check the file:\n\nIt is fine, nothing to change."
        )),
        None
    );
    let nudge =
        hcodex_unfinished_turn_nudge(Some("It builds.\nNow let me run the tests:\n\n   \n"))
            .expect("the last non-blank line announces");
    assert!(nudge.contains("\"Now let me run the tests:\""), "{nudge}");
}

#[test]
fn half_a_patch_as_text_falls_back_to_the_last_line_rule() {
    // No `*** End Patch`: not the patch-as-text case; the last line is plain, so no nudge.
    assert_eq!(
        hcodex_unfinished_turn_nudge(Some("*** Begin Patch\n*** Update File: a.py\n-x\n+y")),
        None
    );
}

#[test]
fn the_quoted_line_is_capped_by_characters_not_bytes() {
    let long = format!("{}:", "é".repeat(300));
    let nudge = hcodex_unfinished_turn_nudge(Some(&long)).expect("ends with a colon");
    let quoted = nudge.split('"').nth(1).expect("the nudge quotes the line");
    assert_eq!(quoted.chars().count(), 120);
    assert!(quoted.chars().all(|c| c == 'é'));
}

mod promise_without_a_start {
    use super::super::hcodex_nudge::hcodex_nudge_for_reply;
    use super::super::hcodex_nudge::hcodex_promise_without_a_start;
    use codex_protocol::config_types::ModeKind;
    use pretty_assertions::assert_eq;

    const FIRST: &str = "Tao sẽ tạo một file Markdown độc lập ở thư mục gốc, viết theo hướng gửi người khác đọc: kết luận trước, bảng so sánh, bằng chứng. Nội dung sẽ ghi rõ commit đã review.";
    const SECOND: &str = "Chưa, phần đánh giá đã xong nhưng file MD chưa được ghi. Tao tạo ngay `HCODEX-EVALUATION.md` ở thư mục gốc repo.";

    #[test]
    fn the_replies_seen_in_the_session_of_2026_12_31_are_promises() {
        assert_eq!(
            hcodex_promise_without_a_start(SECOND).as_deref(),
            Some(
                "[hcodex] Your last reply said \"Tao tạo ngay `HCODEX-EVALUATION.md` ở thư mục gốc repo.\" but made no tool call, so nothing has been done. Do it now with tool calls. If you are waiting for the user's answer, or there is nothing to do, say so in one line."
            )
        );
        assert!(hcodex_promise_without_a_start(FIRST).is_some());
        assert!(
            hcodex_promise_without_a_start("I'll spawn a third sub-agent as requested.").is_some()
        );
        assert!(hcodex_promise_without_a_start("Let me check the config file first.").is_some());
        // "confirm" and "sau khi" name no one to wait for.
        assert!(hcodex_promise_without_a_start("I'll run the tests to confirm the fix.").is_some());
        assert!(hcodex_promise_without_a_start("Tao sẽ chạy test sau khi sửa file.").is_some());
        assert!(hcodex_promise_without_a_start("Để tao kiểm tra lại file đó.").is_some());
        // Later replies of the same session.
        for text in [
            "Mày nói đúng, tao mới chỉ đưa đánh giá trong chat, **chưa ghi file**. Tao tạo ngay `HCODEX-EVALUATION.md` ở thư mục gốc repo.",
            "Tao dừng ở báo cáo trong chat là thiếu, không biện minh. Tao đang ghi file `HCODEX-EVALUATION.md` ở thư mục gốc repo, nội dung hoàn chỉnh để gửi bạn; không hỏi lại và không đụng code.",
            "Chưa. Lỗi của tao: tao cứ nói “ghi ngay” mà chưa thực sự ghi. Tao tạo file `/Users/x/repo/HCODEX-EVALUATION.md` ngay bây giờ, không hỏi thêm và không đụng vào code.",
        ] {
            assert!(hcodex_promise_without_a_start(text).is_some(), "{text}");
        }
    }

    #[test]
    fn chat_answers_offers_questions_and_reports_are_left_alone() {
        for text in [
            "I'll keep that in mind.",
            "Hi! What would you like to work on today?",
            "I'll create the file if you want.",
            "Tao sẽ tạo file nếu mày muốn.",
            // Work that waits for the user: "do it now" would push the model past the answer
            // it asked for.
            "I'll run `git push --force` once you confirm.",
            "I'll run the migration after you confirm the backup exists.",
            "I will apply the patch as soon as you approve it.",
            "I'll create the release tag, pending your go-ahead.",
            "Tao sẽ chạy lệnh xoá sau khi mày xác nhận.",
            "Tao sẽ ghi file, chờ mày duyệt đã.",
            "Should I run the tests now?",
            "Tao đã tạo file `HCODEX-EVALUATION.md` ở thư mục gốc.",
            "The fix is in `client.py`: the retry loop now stops after three attempts.",
            "Xong rồi.",
            "",
        ] {
            assert_eq!(hcodex_promise_without_a_start(text), None, "{text}");
        }
    }

    #[test]
    fn a_long_answer_that_mentions_a_next_step_is_left_alone() {
        let long = format!(
            "{} I'll write the report next.",
            "This is the answer. ".repeat(40)
        );
        assert_eq!(hcodex_promise_without_a_start(&long), None);
    }

    #[test]
    fn before_a_tool_call_the_turn_is_reminded_once_and_not_in_plan_mode() {
        let ask = |saw_tool_calls, no_nudge_yet, mode| {
            hcodex_nudge_for_reply(saw_tool_calls, no_nudge_yet, mode, Some(SECOND)).is_some()
        };
        assert!(ask(false, true, ModeKind::Default));
        assert!(!ask(false, false, ModeKind::Default));
        assert!(!ask(false, true, ModeKind::Plan));
        // After a tool call the wide rule decides: this reply ends in a full sentence that
        // does not open with a promise, so it is an answer there.
        assert!(!ask(true, true, ModeKind::Default));
        // An empty reply is unfinished only once tools have run.
        assert!(hcodex_nudge_for_reply(true, true, ModeKind::Default, None).is_some());
        assert!(hcodex_nudge_for_reply(false, true, ModeKind::Default, None).is_none());
    }
}

/// The code that tells a harness note from the user's words goes by how the text opens. A
/// reminder that opens another way is kept as a user message when the history is compacted.
#[test]
fn every_reminder_opens_the_way_a_harness_note_is_recognised() {
    let reminders = [
        hcodex_unfinished_turn_nudge(None),
        hcodex_unfinished_turn_nudge(Some("Now let me check x:")),
        hcodex_unfinished_turn_nudge(Some("All tests pass. Now let me update the docs.")),
        hcodex_unfinished_turn_nudge(Some(
            "*** Begin Patch\n*** Update File: a.py\n-x\n+y\n*** End Patch\n",
        )),
        super::hcodex_nudge::hcodex_promise_without_a_start("I'll create the file now."),
    ];
    for reminder in reminders {
        let text = reminder.expect("a reminder");
        assert!(
            crate::context::HcodexNudge::is_in(&[codex_protocol::models::input_text(
                text.clone()
            )]),
            "{text}"
        );
    }
}
