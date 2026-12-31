//! hcodex: a third-party model that ends a turn in the middle of its work is asked to go on.

use anyhow::Result;
use codex_core::config::Config;
use codex_protocol::config_types::CollaborationMode;
use codex_protocol::config_types::ModeKind;
use codex_protocol::config_types::Settings;
use codex_protocol::protocol::EventMsg;
use codex_protocol::protocol::Op;
use codex_protocol::protocol::ThreadSettingsOverrides;
use codex_protocol::turn_input::TurnInputRequest;
use codex_protocol::user_input::UserInput;
use core_test_support::responses;
use core_test_support::responses::ResponsesRequest;
use core_test_support::skip_if_no_network;
use core_test_support::test_codex::TestCodex;
use core_test_support::test_codex::test_codex;
use core_test_support::wait_for_event;
use pretty_assertions::assert_eq;

/// A reply that ends the turn on a promise.
const STALLED: &str = "Now let me check x:";

/// Tool calls and replies as every proxy provider sends them, and local compaction.
fn third_party(config: &mut Config) {
    config.model_provider.name = "Local proxy".to_string();
    config.model_provider.requires_openai_auth = false;
}

/// One turn, in `mode`; returns what the model said in it.
async fn turn(test: &TestCodex, text: &str, mode: ModeKind) -> Result<Vec<String>> {
    let collaboration_mode = CollaborationMode {
        mode,
        settings: Settings {
            model: test.session_configured.model.clone(),
            reasoning_effort: None,
            developer_instructions: None,
        },
    };
    test.codex
        .start_or_steer_turn(
            TurnInputRequest::user_input(vec![UserInput::Text {
                text: text.to_string(),
                text_elements: Vec::new(),
            }])
            .with_thread_settings(ThreadSettingsOverrides {
                collaboration_mode: Some(collaboration_mode),
                ..Default::default()
            }),
        )
        .await?;
    let mut answers = Vec::new();
    loop {
        match wait_for_event(&test.codex, |_| true).await {
            EventMsg::Error(event) => panic!("the turn failed: {}", event.message),
            EventMsg::AgentMessage(event) => answers.push(event.message),
            EventMsg::TurnComplete(_) => return Ok(answers),
            _ => {}
        }
    }
}

/// An unknown tool: its error goes back to the model, so the turn has used a tool and goes on.
fn tool_call(id: &str) -> String {
    responses::sse(vec![
        responses::ev_response_created(id),
        responses::ev_function_call(&format!("call-{id}"), "no_such_tool", "{}"),
        responses::ev_completed(id),
    ])
}

fn answer_with_tokens(id: &str, text: &str, total_tokens: i64) -> String {
    responses::sse(vec![
        responses::ev_response_created(id),
        responses::ev_assistant_message(&format!("msg-{id}"), text),
        responses::ev_completed_with_tokens(id, total_tokens),
    ])
}

fn answer(id: &str, text: &str) -> String {
    answer_with_tokens(id, text, /*total_tokens*/ 0)
}

fn nudges(request: &ResponsesRequest) -> usize {
    request
        .message_input_texts("user")
        .iter()
        .filter(|text| text.starts_with("[hcodex]"))
        .count()
}

/// The history is over the limit when the nudge is about to be sent: the compaction runs first,
/// without it, and the next request has it once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_a_pending_nudge_survives_auto_compaction_exactly_once() -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mock = responses::mount_sse_sequence(
        &server,
        vec![
            tool_call("r1"),
            answer_with_tokens("r2", STALLED, /*total_tokens*/ 500_000),
            answer("r3", "SUMMARY"),
            answer("r4", "done"),
        ],
    )
    .await;
    let test = test_codex()
        .with_config(|config| {
            third_party(config);
            config.model_auto_compact_token_limit = Some(100_000);
        })
        .build_with_auto_env(&server)
        .await?;

    let answers = turn(&test, "FIX THE BUG", ModeKind::Default).await?;
    assert_eq!(answers.last().map(String::as_str), Some("done"));

    let requests = mock.requests();
    assert_eq!(
        requests.iter().map(nudges).collect::<Vec<_>>(),
        [0, 0, 0, 1]
    );
    assert!(requests[3].body_contains_text("no action followed"));
    assert!(requests[3].body_contains_text("SUMMARY"));
    Ok(())
}

/// Local compaction keeps what the user wrote. A nudge was written by nobody.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_a_nudge_is_not_kept_as_a_user_message_by_compaction() -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mock = responses::mount_sse_sequence(
        &server,
        vec![
            tool_call("r1"),
            answer("r2", STALLED),
            answer("r3", "done"),
            // A gateway leaves these in the text now and then; stored, every later prompt has them.
            answer("r4", "</think>THE SUMMARY\n\n<|DSML|function_calls"),
            answer("r5", "still here"),
        ],
    )
    .await;
    let test = test_codex()
        .with_config(third_party)
        .build_with_auto_env(&server)
        .await?;

    turn(&test, "FIX THE BUG", ModeKind::Default).await?;
    test.codex.submit(Op::Compact).await?;
    wait_for_event(&test.codex, |event| {
        assert!(!matches!(event, EventMsg::Error(_)), "{event:?}");
        matches!(event, EventMsg::TurnComplete(_))
    })
    .await;
    let answers = turn(&test, "NEXT REQUEST", ModeKind::Default).await?;
    assert_eq!(answers, ["still here"]);

    let requests = mock.requests();
    assert_eq!(
        requests.iter().map(nudges).collect::<Vec<_>>(),
        [0, 0, 1, 1, 0]
    );
    let after = &requests[4];
    assert!(after.body_contains_text("FIX THE BUG"));
    assert!(after.body_contains_text("THE SUMMARY"));
    assert!(!after.body_contains_text("</think>"));
    assert!(!after.body_contains_text("DSML"));
    Ok(())
}

/// In plan mode the plan is taken out of the reply's text, so a reply that is only a plan looks
/// empty. The user has the plan; there is nothing to go on with. Any other stall is still one.
#[test_case::test_case("<proposed_plan>\n- Step 1\n- Step 2\n</proposed_plan>", 2; "a_plan")]
#[test_case::test_case(STALLED, 3; "a_promise")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_a_reply_that_is_only_a_plan_ends_the_turn(
    reply: &str,
    expected_requests: usize,
) -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mut bodies = vec![
        tool_call("r1"),
        answer("r2", reply),
        answer("r3", "Nothing more to plan."),
    ];
    // The mock server wants every response it is given to be asked for.
    bodies.truncate(expected_requests);
    let mock = responses::mount_sse_sequence(&server, bodies).await;
    let test = test_codex()
        .with_config(third_party)
        .build_with_auto_env(&server)
        .await?;

    turn(&test, "PLAN THE FIX", ModeKind::Plan).await?;

    assert_eq!(mock.requests().len(), expected_requests);
    Ok(())
}

/// OpenAI's own models neither leak markers nor drop tool calls: what they say is left as it is
/// and ends the turn, even when it looks like both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_openai_replies_are_neither_stripped_nor_nudged() -> Result<()> {
    skip_if_no_network!(Ok(()));
    const REPLY: &str = "Now let me check </think><|DSML|function_calls:";
    for (openai, expected) in [
        (true, vec![REPLY]),
        (false, vec!["Now let me check", "done"]),
    ] {
        let server = responses::start_mock_server().await;
        let mut bodies = vec![tool_call("r1"), answer("r2", REPLY), answer("r3", "done")];
        bodies.truncate(1 + expected.len());
        let mock = responses::mount_sse_sequence(&server, bodies).await;
        let test = test_codex()
            .with_config(move |config| {
                if !openai {
                    third_party(config);
                }
            })
            .build_with_auto_env(&server)
            .await?;

        let answers = turn(&test, "FIX THE BUG", ModeKind::Default).await?;

        assert_eq!(answers, expected, "openai: {openai}");
        assert_eq!(mock.requests().len(), 1 + expected.len());
    }
    Ok(())
}

/// The first reply of a turn promises the work and makes no tool call (amazon-ergo, session of
/// 2026-12-31): the turn is reminded once. A second promise ends it, and a chat answer is never
/// reminded.
#[test_case::test_case("Tao tạo ngay `REPORT.md` ở thư mục gốc repo.", 2; "a_promise")]
#[test_case::test_case("I'll keep that in mind.", 1; "a_chat_answer")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_a_first_reply_that_only_promises_work_is_reminded_once(
    reply: &str,
    expected_requests: usize,
) -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mut bodies = vec![answer("r1", reply), answer("r2", reply)];
    bodies.truncate(expected_requests);
    let mock = responses::mount_sse_sequence(&server, bodies).await;
    let test = test_codex()
        .with_config(third_party)
        .build_with_auto_env(&server)
        .await?;

    turn(&test, "WRITE THE REPORT", ModeKind::Default).await?;

    let requests = mock.requests();
    assert_eq!(requests.len(), expected_requests);
    assert_eq!(
        nudges(requests.last().expect("at least one request")),
        expected_requests - 1
    );
    Ok(())
}
