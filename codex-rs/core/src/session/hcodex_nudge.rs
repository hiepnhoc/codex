//! hcodex: which replies end a turn in the middle of its work, and what the model is told then.
//!
//! The turn loop in `turn.rs` asks here after every reply; `hcodex_nudge_budget.rs` counts how
//! often it may.

use crate::context::ContextualUserFragment;
use crate::context::HcodexNudge;
use crate::session::InputQueueEntry;
use crate::session::TurnInput;
use crate::session::session::Session;
use crate::session::turn_context::TurnContext;
use crate::stream_events_utils::raw_assistant_output_text_from_item;
use codex_protocol::config_types::ModeKind;
use codex_protocol::models::ResponseItem;
use codex_utils_stream_parser::extract_proposed_plan_text;

/// A model that used tools and then ended its response with no tool call and no
/// answer. Seen in the per-model bench: deepseek-3.2 stops at "Now let me check the client.py
/// file:" (3 of 4 failed runs), minimax-m2.5 ends with an empty message (3 runs). Both are the
/// model giving up the turn by accident, so the turn gets a short user message asking it to
/// go on. Only two shapes count, to stay out of the way of real answers: an empty message,
/// and a last line that announces an action (`hcodex_line_announces_an_action`).
pub(super) fn hcodex_unfinished_turn_nudge(final_answer: Option<&str>) -> Option<String> {
    let text = final_answer.unwrap_or("").trim();
    // minimax-m2.5 answers with the literal word "(empty)" when its answer stayed in reasoning.
    if text.is_empty() || matches!(text, "(empty)" | "(none)" | "(no output)") {
        return Some(
            "[hcodex] Your last reply was empty. If the task is done, give the final answer in plain text now; otherwise continue with the next tool call."
                .to_string(),
        );
    }
    // deepseek-3.2 (bench 2026-12-06): the whole patch written as text, no tool call behind it.
    if text.contains("*** Begin Patch") && text.contains("*** End Patch") {
        return Some(
            "[hcodex] Your last reply contains a patch as plain text; nothing was applied. If the user asked for the files to be changed, call the `apply_patch` tool with that patch as its `input` argument (the text from `*** Begin Patch` to `*** End Patch`). If the user only asked to see a patch, do not apply it: reply with exactly `Patch shown above, not applied.`"
                .to_string(),
        );
    }
    let last_line = text
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())?
        .trim();
    if !hcodex_line_announces_an_action(last_line) {
        return None;
    }
    let shown: String = last_line.chars().take(120).collect();
    Some(format!(
        "[hcodex] Your last reply ended with \"{shown}\" and no action followed. Continue: make the tool call you announced, or if the task is done, give the final answer."
    ))
}

/// Which reminder, if any, the reply that just ended the response gets.
///
/// After a tool call in the turn the wide rule applies (`hcodex_unfinished_turn_nudge`). Before
/// any tool call only a promise of work does (`hcodex_promise_without_a_start`), once per turn
/// and not in Plan mode, where saying what will be done is the answer.
pub(super) fn hcodex_nudge_for_reply(
    saw_tool_calls: bool,
    no_nudge_yet: bool,
    mode: ModeKind,
    final_answer: Option<&str>,
) -> Option<String> {
    if saw_tool_calls {
        hcodex_unfinished_turn_nudge(final_answer)
    } else if no_nudge_yet && mode != ModeKind::Plan {
        hcodex_promise_without_a_start(final_answer?)
    } else {
        None
    }
}

/// A turn whose first reply says the work will be done and makes no tool call. Seen on
/// 2026-12-31 (amazon-ergo through a proxy, rollout read back): the user asked for a file, the
/// reply was "Tao sẽ tạo một file Markdown ... ở thư mục gốc ..." and the turn ended; asked
/// "xong chưa", it answered "... Tao tạo ngay `HCODEX-EVALUATION.md` ở thư mục gốc repo." and
/// ended again. On 2026-12-25 deepseek-3.2 did the same with "I'll spawn a third sub-agent as
/// requested."
///
/// The wide rule is not used here because a turn with no tool call is most often a chat
/// answer ("I'll keep that in mind."). So this one asks for more: a short reply, no question
/// and no offer in it, and a sentence that opens in the first person and the future and names
/// a piece of work (create, write, run, ...). English and Vietnamese are covered.
pub(super) fn hcodex_promise_without_a_start(final_answer: &str) -> Option<String> {
    let text = final_answer.trim();
    if text.is_empty() || text.chars().count() > HCODEX_PROMISE_MAX_CHARS || text.ends_with('?') {
        return None;
    }
    let lower = text.to_lowercase();
    if HCODEX_OFFERS.iter().any(|offer| lower.contains(offer)) {
        return None;
    }
    let promise = text
        .lines()
        .flat_map(|line| line.split_inclusive(". "))
        .map(str::trim)
        .filter(|sentence| !sentence.is_empty())
        .find(|sentence| hcodex_sentence_promises_work(sentence))?;
    let shown: String = promise.chars().take(120).collect();
    Some(format!(
        "[hcodex] Your reply said \"{shown}\" but made no tool call, so nothing has been done. Do it now with tool calls. If there is nothing to do, say so in one line."
    ))
}

/// A reply longer than this is an answer that happens to mention what comes next.
const HCODEX_PROMISE_MAX_CHARS: usize = 600;

/// Words that turn "I'll do X" into an offer the user has yet to accept.
const HCODEX_OFFERS: &[&str] = &[
    "let me know",
    "if you want",
    "if you'd like",
    "if you would like",
    "would you like",
    "do you want",
    "shall i",
    "should i",
    "nếu mày",
    "nếu bạn",
    "nếu anh",
    "nếu muốn",
    "nếu cần",
    "có muốn",
    "mày muốn",
    "bạn muốn",
];

fn hcodex_sentence_promises_work(sentence: &str) -> bool {
    const FUTURE: &[&str] = &[
        "i'll ",
        "i will ",
        "i am going to ",
        "i'm going to ",
        "let me ",
        "tao sẽ ",
        "tôi sẽ ",
        "mình sẽ ",
        "em sẽ ",
        "tao đang ",
        "tôi đang ",
        "mình đang ",
        "em đang ",
        "để tao ",
        "để tôi ",
        "để mình ",
        "để em ",
    ];
    // "Tao tạo ngay ...": the present tense with "ngay" (right now) is the same promise.
    const NOW: &[&str] = &["tao ", "tôi ", "mình ", "em "];
    const WORK: &[&str] = &[
        "create",
        "write",
        "add",
        "update",
        "fix",
        "run",
        "check",
        "read",
        "spawn",
        "implement",
        "generate",
        "edit",
        "open",
        "look",
        "search",
        "inspect",
        "review",
        "apply",
        "make",
        "save",
        "build",
        "start",
        "tạo",
        "ghi",
        "viết",
        "sửa",
        "chạy",
        "kiểm",
        "đọc",
        "thêm",
        "cập",
        "xem",
        "mở",
        "tìm",
        "làm",
        "lưu",
    ];
    let lower = sentence.to_lowercase();
    let rest = if let Some(rest) = FUTURE.iter().find_map(|lead| lower.strip_prefix(lead)) {
        rest
    } else if let Some(rest) = NOW.iter().find_map(|lead| lower.strip_prefix(lead))
        && rest.split_whitespace().take(4).any(|word| word == "ngay")
    {
        rest
    } else {
        return false;
    };
    rest.split(|c: char| !c.is_alphanumeric())
        .take(4)
        .any(|word| WORK.contains(&word))
}

/// A line that promises an action instead of giving an answer: it ends in `:` or `...`, or it
/// opens with "let me" / "I'll" / "I need to" and the like (deepseek-3.2, bench 2026-12-06:
/// "Let me check the test file to understand what needs to remain working."). "Let me know
/// if ..." is a sign-off, not a promise, and a question is left alone.
pub(super) fn hcodex_line_announces_an_action(line: &str) -> bool {
    let line = line.trim();
    let lower = line.to_lowercase();
    // A sign-off stays a sign-off whatever it ends with ("Let me know if you need more:").
    if lower.contains("let me know") {
        return false;
    }
    if line.ends_with(':') || line.ends_with("...") || line.ends_with('…') {
        return true;
    }
    if line.ends_with('?') {
        return false;
    }
    let mut rest = lower.as_str();
    for lead in [
        "now,", "now", "next,", "next", "then,", "then", "first,", "first", "okay,", "ok,", "okay",
        "ok",
    ] {
        if let Some(after) = rest.strip_prefix(lead)
            && after.starts_with(' ')
        {
            rest = after.trim_start();
            break;
        }
    }
    const OPENERS: &[&str] = &[
        "let me ",
        "let's ",
        "i'll ",
        "i will ",
        "i am going to ",
        "i'm going to ",
        "i need to ",
        "i should ",
        "we need to ",
        "going to ",
    ];
    // A second clause after the opener ("I'll be honest: ...") carries an answer; a bare
    // announcement does not.
    OPENERS.iter().any(|opener| rest.starts_with(opener))
        && !rest.contains(". ")
        && !rest.contains(": ")
}

/// Whether the reply that just ended was a proposed plan. Plan mode takes the plan out of the
/// text the turn keeps as its answer, so a reply with nothing else in it looks empty, while the
/// user has the plan on screen. The history has the message as it came.
pub(super) async fn hcodex_reply_held_a_plan(sess: &Session, turn_context: &TurnContext) -> bool {
    if turn_context.mode() != ModeKind::Plan {
        return false;
    }
    let history = sess.clone_history().await;
    history
        .raw_items()
        .rev()
        .take_while(|item| !hcodex_is_model_input(item))
        .filter_map(raw_assistant_output_text_from_item)
        .any(|text| extract_proposed_plan_text(&text).is_some())
}

/// What a request puts in front of the model: a reply is everything after the last of these.
fn hcodex_is_model_input(item: &ResponseItem) -> bool {
    match item {
        ResponseItem::Message { role, .. } => role == "user",
        ResponseItem::FunctionCallOutput { .. }
        | ResponseItem::CustomToolCallOutput { .. }
        | ResponseItem::ToolSearchOutput { .. } => true,
        _ => false,
    }
}

/// The nudge as the next request's first input item. It is kept in the turn loop itself,
/// not in the session's pending-input queue: after a final answer the turn no longer admits
/// queued input (it is deferred to the next turn), which is exactly the case here.
pub(super) fn hcodex_nudge_entry(turn_context: &TurnContext, text: String) -> InputQueueEntry {
    tracing::warn!(
        provider = %turn_context.provider.info().name,
        "turn ended mid-work after tool use; asking the model to continue"
    );
    let item: ResponseItem = ContextualUserFragment::into(HcodexNudge { text });
    InputQueueEntry::from(TurnInput::ResponseItem(item.into()))
}
