//! hcodex: the extraction request on a provider that is not OpenAI's. `hcodex_tests.rs` tests
//! how the model is chosen; this tests that the request is sent with that choice.

use super::*;
use pretty_assertions::assert_eq;

#[tokio::test]
async fn extraction_uses_the_session_model_when_the_provider_does_not_list_the_default()
-> anyhow::Result<()> {
    let server = start_mock_server().await;
    let home = Arc::new(TempDir::new()?);
    let test = memory_test_codex(Arc::clone(&home), startup_test_memories_config())
        .with_model("proxy.session-model")
        .build(&server)
        .await?;
    let db = test
        .codex
        .state_db()
        .ok_or_else(|| anyhow::anyhow!("state db should be enabled for memory startup test"))?;
    seed_stage1_candidate(
        db.as_ref(),
        home.path(),
        chrono::Utc::now() - chrono::Duration::hours(2),
        "startup-third-party",
    )
    .await?;
    let output = json!({
        "raw_memory": "raw memory",
        "rollout_summary": "summary",
        "rollout_slug": "startup-third-party",
    });
    let response = mount_sse_once(
        &server,
        sse(vec![
            ev_response_created("resp-phase1"),
            ev_assistant_message("msg-phase1", &output.to_string()),
            ev_completed("resp-phase1"),
        ]),
    )
    .await;

    let provider = create_model_provider(
        ModelProviderInfo {
            name: "Proxy".to_string(),
            requires_openai_auth: false,
            ..test.config.model_provider.clone()
        },
        /*auth_manager*/ None,
    );
    let (context, config) = memory_startup_context_with_provider(&test, provider).await;
    phase1::run(context, config).await;

    let request = wait_for_single_request(&response).await;
    assert_eq!(
        request.body_json()["model"].as_str(),
        Some("proxy.session-model")
    );

    shutdown_test_codex(&test).await?;
    Ok(())
}
