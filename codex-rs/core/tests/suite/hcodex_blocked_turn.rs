//! hcodex: a message the provider's content filter blocks ends its own turn, not the session.

use anyhow::Result;
use codex_protocol::protocol::CodexErrorInfo;
use codex_protocol::protocol::EventMsg;
use codex_protocol::protocol::Op;
use codex_protocol::turn_input::TurnInputRequest;
use codex_protocol::user_input::UserInput;
use core_test_support::responses;
use core_test_support::skip_if_no_network;
use core_test_support::test_codex::TestCodex;
use core_test_support::test_codex::test_codex;
use core_test_support::wait_for_event;
use pretty_assertions::assert_eq;

async fn turn(test: &TestCodex, text: &str) -> Result<(Vec<String>, Vec<String>)> {
    test.codex
        .start_or_steer_turn(TurnInputRequest::user_input(vec![UserInput::Text {
            text: text.to_string(),
            text_elements: Vec::new(),
        }]))
        .await?;
    let (mut errors, mut answers) = (Vec::new(), Vec::new());
    loop {
        match wait_for_event(&test.codex, |_| true).await {
            EventMsg::Error(event) => errors.push(event.message),
            EventMsg::AgentMessage(event) => answers.push(event.message),
            EventMsg::TurnComplete(_) => return Ok((errors, answers)),
            _ => {}
        }
    }
}

fn blocked(id: &str) -> String {
    responses::sse(vec![
        responses::ev_response_created(id),
        serde_json::json!({
            "type": "response.incomplete",
            "response": { "incomplete_details": { "reason": "content_filter" } }
        }),
    ])
}

fn answer(id: &str, text: &str) -> String {
    responses::sse(vec![
        responses::ev_response_created(id),
        responses::ev_assistant_message(&format!("msg-{id}"), text),
        responses::ev_completed(id),
    ])
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_blocked_message_leaves_the_session_usable() -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mock = responses::mount_sse_sequence(
        &server,
        vec![
            answer("r1", "first answer"),
            blocked("r2"),
            blocked("r3"),
            answer("r4", "still here"),
        ],
    )
    .await;
    let test = test_codex()
        .with_config(|config| {
            config.model_provider.requires_openai_auth = false;
            config.model_provider.stream_max_retries = Some(5);
        })
        .build_with_auto_env(&server)
        .await?;

    assert_eq!(turn(&test, "FIRST REQUEST").await?.1, ["first answer"]);
    let (errors, _) = turn(&test, "REFUSED REQUEST").await?;
    assert_eq!(errors.len(), 1);
    assert!(
        errors[0].starts_with("The model's content filter blocked this request."),
        "{errors:?}"
    );
    let (errors, answers) = turn(&test, "NEXT REQUEST").await?;
    assert!(errors.is_empty(), "{errors:?}");
    assert_eq!(answers, ["still here"]);

    let requests = mock.requests();
    assert_eq!(requests.len(), 4, "one retry after the first block");
    assert!(requests[2].body_contains_text("REFUSED REQUEST"));
    let last = &requests[3];
    assert!(!last.body_contains_text("REFUSED REQUEST"));
    assert!(last.body_contains_text("hcodex_blocked_turn"));
    assert!(last.body_contains_text("FIRST REQUEST"));
    assert!(last.body_contains_text("first answer"));
    Ok(())
}

/// OpenAI's policy errors end the turn at once and keep their own error; a warning says that the
/// message is gone from the context.
#[test_case::test_case("cyber_policy", CodexErrorInfo::CyberPolicy; "cyber")]
#[test_case::test_case("bio_policy", CodexErrorInfo::BioPolicy; "bio")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_policy_refusal_leaves_the_session_usable(
    code: &str,
    info: CodexErrorInfo,
) -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mock = responses::mount_sse_sequence(
        &server,
        vec![
            answer("r1", "first answer"),
            responses::sse_failed("r2", code, "flagged"),
            answer("r3", "still here"),
        ],
    )
    .await;
    let test = test_codex()
        .with_config(|config| {
            config.model_provider.requires_openai_auth = false;
        })
        .build_with_auto_env(&server)
        .await?;

    turn(&test, "FIRST REQUEST").await?;
    test.codex
        .start_or_steer_turn(TurnInputRequest::user_input(vec![UserInput::Text {
            text: "REFUSED REQUEST".to_string(),
            text_elements: Vec::new(),
        }]))
        .await?;
    let (mut warnings, mut errors) = (Vec::new(), Vec::new());
    loop {
        match wait_for_event(&test.codex, |_| true).await {
            EventMsg::Warning(event) => warnings.push(event.message),
            EventMsg::Error(event) => errors.push((event.message, event.codex_error_info)),
            EventMsg::TurnComplete(_) => break,
            _ => {}
        }
    }
    assert_eq!(errors, [("flagged".to_string(), Some(info))]);
    assert!(
        warnings
            .iter()
            .any(|text| text.contains("removed from the model's context")),
        "{warnings:?}"
    );
    assert_eq!(turn(&test, "NEXT REQUEST").await?.1, ["still here"]);

    let requests = mock.requests();
    assert_eq!(requests.len(), 3, "a policy refusal is not retried");
    assert!(requests[1].body_contains_text("REFUSED REQUEST"));
    assert!(!requests[2].body_contains_text("REFUSED REQUEST"));
    assert!(requests[2].body_contains_text("FIRST REQUEST"));
    Ok(())
}

/// The model answered after the first block, so the refused message is still in history when the
/// user compacts. Kiro reports that as an empty stream.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_compaction_leaves_out_a_message_that_was_blocked_before() -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mock = responses::mount_sse_sequence(
        &server,
        vec![
            answer("r1", "first answer"),
            blocked("r2"),
            answer("r3", "I cannot do that"),
            responses::sse_failed(
                "r4",
                "server_error",
                "Kiro stream ended without any content",
            ),
            answer("r5", "SUMMARY"),
            answer("r6", "still here"),
        ],
    )
    .await;
    let test = test_codex()
        .with_config(|config| {
            config.model_provider.requires_openai_auth = false;
            config.model_provider.stream_max_retries = Some(1);
            // Local compaction, as for every proxy provider.
            config.model_provider.name = "Local proxy".to_string();
        })
        .build_with_auto_env(&server)
        .await?;

    turn(&test, "FIRST REQUEST").await?;
    assert_eq!(
        turn(&test, "REFUSED REQUEST").await?.1,
        ["I cannot do that"]
    );
    test.codex.submit(Op::Compact).await?;
    wait_for_event(&test.codex, |event| {
        assert!(!matches!(event, EventMsg::Error(_)), "{event:?}");
        matches!(event, EventMsg::TurnComplete(_))
    })
    .await;
    assert_eq!(turn(&test, "NEXT REQUEST").await?.1, ["still here"]);

    let requests = mock.requests();
    assert_eq!(requests.len(), 6);
    assert!(requests[3].body_contains_text("REFUSED REQUEST"));
    for request in &requests[4..] {
        assert!(!request.body_contains_text("REFUSED REQUEST"));
        assert!(request.body_contains_text("FIRST REQUEST"));
    }
    assert!(requests[5].body_contains_text("SUMMARY"));
    Ok(())
}

/// The filter blocks a request once, the retry works and the turn goes on until it has to
/// compact, in the same turn. The guidance of that block belongs to the compacting turn, so no
/// marker removes it: a provider that keeps refusing the compaction used to be asked again
/// without a pause and without an end. Now the marker is tried once and the rest are the
/// ordinary bounded retries.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_compaction_refused_in_the_blocked_turn_itself_gives_up() -> Result<()> {
    skip_if_no_network!(Ok(()));
    // More refusals than any bounded retry asks for: the provider never stops refusing.
    const RUNAWAY: usize = 12;
    let server = responses::start_mock_server().await;
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let mock = responses::mount_response_handler(&server, move |_request| {
        let body = match calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) {
            0 => blocked("r1"),
            // An unknown tool: its error goes back to the model, so the turn needs a
            // follow-up, and the usage puts that follow-up over the compaction limit.
            1 => responses::sse(vec![
                responses::ev_response_created("r2"),
                responses::ev_function_call("call-1", "no_such_tool", "{}"),
                responses::ev_completed_with_tokens("r2", /*total_tokens*/ 500_000),
            ]),
            _ => responses::sse_failed(
                "compact",
                "server_error",
                "Kiro stream ended without any content",
            ),
        };
        responses::sse_response(body)
    })
    .await;
    let test = test_codex()
        .with_config(|config| {
            config.model_provider.requires_openai_auth = false;
            config.model_provider.stream_max_retries = Some(1);
            config.model_provider.name = "Local proxy".to_string();
            config.model_auto_compact_token_limit = Some(100_000);
        })
        .build_with_auto_env(&server)
        .await?;

    let (errors, _) = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        turn(&test, "WORK THAT NEEDS A COMPACTION"),
    )
    .await
    .expect("the turn ends by itself")?;
    assert!(!errors.is_empty(), "the refused compaction is reported");

    let compactions = mock.requests().len() - 2;
    assert!(compactions >= 2, "the marker is tried once: {compactions}");
    assert!(
        compactions < RUNAWAY,
        "compaction stopped asking by itself: {compactions} requests"
    );
    Ok(())
}

/// How Fusebox reports a Kiro model that closed the stream with nothing in it.
fn unanswered(id: &str) -> String {
    responses::sse_failed(id, "server_error", "Kiro stream ended without any content")
}

/// No filter is named here: the provider kept answering this one message with nothing. The
/// message is set aside all the same, or "hi" would get the same nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_a_message_that_only_gets_empty_answers_is_set_aside() -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mock = responses::mount_sse_sequence(
        &server,
        vec![
            answer("r1", "first answer"),
            unanswered("r2"),
            unanswered("r3"),
            answer("r4", "still here"),
        ],
    )
    .await;
    let test = test_codex()
        .with_config(|config| {
            config.model_provider.requires_openai_auth = false;
            config.model_provider.stream_max_retries = Some(1);
        })
        .build_with_auto_env(&server)
        .await?;

    turn(&test, "FIRST REQUEST").await?;
    let (errors, answers) = turn(&test, "UNANSWERED REQUEST").await?;
    assert!(answers.is_empty(), "{answers:?}");
    assert_eq!(errors.len(), 1, "{errors:?}");
    assert!(
        errors[0].starts_with("The provider returned only empty responses to this message"),
        "{errors:?}"
    );
    let (errors, answers) = turn(&test, "NEXT REQUEST").await?;
    assert!(errors.is_empty(), "{errors:?}");
    assert_eq!(answers, ["still here"]);

    let requests = mock.requests();
    assert!(requests[2].body_contains_text("UNANSWERED REQUEST"));
    let last = &requests[3];
    assert!(!last.body_contains_text("UNANSWERED REQUEST"));
    assert!(last.body_contains_text("hcodex_blocked_turn"));
    assert!(last.body_contains_text("FIRST REQUEST"));
    Ok(())
}

/// The same after a tool call: that is more likely an outage, and the work is worth more than
/// the guess. Nothing is removed; the error says what to do if it goes on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_empty_answers_after_some_work_keep_the_turn_and_say_what_to_do() -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mock = responses::mount_sse_sequence(
        &server,
        vec![
            responses::sse(vec![
                responses::ev_response_created("r1"),
                responses::ev_function_call("call-1", "no_such_tool", "{}"),
                responses::ev_completed("r1"),
            ]),
            unanswered("r2"),
            unanswered("r3"),
            answer("r4", "still here"),
        ],
    )
    .await;
    let test = test_codex()
        .with_config(|config| {
            config.model_provider.requires_openai_auth = false;
            config.model_provider.stream_max_retries = Some(1);
        })
        .build_with_auto_env(&server)
        .await?;

    let (errors, _) = turn(&test, "WORK REQUEST").await?;
    assert_eq!(errors.len(), 1, "{errors:?}");
    assert!(
        errors[0].contains("The provider returned an empty response several times."),
        "{errors:?}"
    );
    assert_eq!(turn(&test, "NEXT REQUEST").await?.1, ["still here"]);

    let last = &mock.requests()[3];
    assert!(last.body_contains_text("WORK REQUEST"));
    assert!(last.body_contains_text("no_such_tool"));
    assert!(!last.body_contains_text("hcodex_blocked_turn"));
    Ok(())
}

/// A dropped stream before the block is a retry of its own. It must not use up the one attempt
/// the model gets with the guidance.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hcodex_a_dropped_stream_does_not_cost_the_retry_with_guidance() -> Result<()> {
    skip_if_no_network!(Ok(()));
    let server = responses::start_mock_server().await;
    let mock = responses::mount_sse_sequence(
        &server,
        vec![
            responses::sse_failed("r1", "server_error", "connection reset by the upstream"),
            blocked("r2"),
            answer("r3", "I can offer something else"),
        ],
    )
    .await;
    let test = test_codex()
        .with_config(|config| {
            config.model_provider.requires_openai_auth = false;
            config.model_provider.stream_max_retries = Some(5);
        })
        .build_with_auto_env(&server)
        .await?;

    let (errors, answers) = turn(&test, "A REQUEST").await?;
    assert!(errors.is_empty(), "{errors:?}");
    assert_eq!(answers, ["I can offer something else"]);

    let requests = mock.requests();
    assert!(!requests[1].body_contains_text("content_filter_guidance"));
    assert!(requests[2].body_contains_text("content_filter_guidance"));
    Ok(())
}
