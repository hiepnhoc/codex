//! hcodex tests for `provider.rs`, kept out of upstream's `provider_tests.rs`
//! so a sync does not conflict there.
use super::*;
use codex_http_client::HttpClientFactory;
use codex_http_client::OutboundProxyPolicy;
use codex_login::auth::BedrockApiKeyAuth;
use codex_model_provider_info::WireApi;
use codex_models_manager::ModelOrigin;
use codex_models_manager::ModelsManagerConfig;
use codex_models_manager::manager::RefreshStrategy;
use codex_protocol::openai_models::ApplyPatchToolType;
use codex_protocol::openai_models::ModelsResponse;
use pretty_assertions::assert_eq;
use serde_json::json;
use std::collections::HashMap;
use wiremock::Mock;
use wiremock::MockServer;
use wiremock::ResponseTemplate;
use wiremock::matchers::method;
use wiremock::matchers::path;

#[tokio::test]
async fn proxy_provider_normalizes_static_model_catalog_instructions() {
    let provider = create_model_provider(
        ModelProviderInfo {
            name: "Proxy".to_string(),
            base_url: Some("http://localhost:1234/v1".to_string()),
            wire_api: WireApi::Responses,
            requires_openai_auth: false,
            ..Default::default()
        },
        /*auth_manager*/ None,
    );
    let mut model = codex_models_manager::model_info::model_info_from_slug("qwen3-coder");
    model
        .model_messages
        .as_mut()
        .expect("fallback model messages")
        .instructions_template =
        Some("You are Codex, a coding agent based on GPT-5.\n\nKeep proxy guidance.".into());

    let manager = provider.models_manager_without_cache(Some(ModelsResponse {
        models: vec![model],
    }));
    let catalog = manager
        .raw_model_catalog(
            RefreshStrategy::Offline,
            HttpClientFactory::new(OutboundProxyPolicy::ReqwestDefault),
        )
        .await;
    let instructions = codex_prompts::render_model_instructions(&catalog.models[0]);
    assert_eq!(
        instructions,
        format!(
            "{}\n\nKeep proxy guidance.",
            crate::local_proxy_models::HCODEX_INSTRUCTIONS_OPENING
        )
    );
}

/// A provider at `server` that asks for no login of its own.
fn proxy_at(server: &MockServer) -> ModelProviderInfo {
    ModelProviderInfo {
        name: "Proxy".to_string(),
        base_url: Some(format!("{}/v1", server.uri())),
        wire_api: WireApi::Responses,
        requires_openai_auth: false,
        ..Default::default()
    }
}

async fn server_that_lists(slug: &str) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/v1/models"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({"object": "list", "data": [{"id": slug}]})),
        )
        .mount(&server)
        .await;
    server
}

/// The slugs `info` has after a refresh, for a user who is logged in with `login`.
async fn listed_slugs(info: ModelProviderInfo, login: Option<CodexAuth>) -> Vec<String> {
    create_model_provider(info, login.map(AuthManager::from_auth_for_testing))
        .models_manager_without_cache(/*config_model_catalog*/ None)
        .raw_model_catalog(
            RefreshStrategy::Online,
            HttpClientFactory::new(OutboundProxyPolicy::ReqwestDefault),
        )
        .await
        .models
        .into_iter()
        .map(|model| model.slug)
        .collect()
}

#[tokio::test]
async fn the_login_is_never_sent_to_a_provider_that_did_not_ask_for_it() {
    for login in [
        CodexAuth::create_dummy_chatgpt_auth_for_testing(),
        CodexAuth::from_api_key("login-key"),
        CodexAuth::BedrockApiKey(BedrockApiKeyAuth {
            api_key: "login-key".to_string(),
            region: "us-east-1".to_string(),
        }),
    ] {
        // Without a key of its own, and with one that is not set on this machine.
        for env_key in [None, Some("HCODEX_TEST_UNSET_PROXY_KEY".to_string())] {
            let server = server_that_lists("proxy-model").await;
            let info = ModelProviderInfo {
                env_key,
                ..proxy_at(&server)
            };
            assert_eq!(
                listed_slugs(info, Some(login.clone())).await,
                ["proxy-model"]
            );
            let requests = server.received_requests().await.expect("requests");
            assert!(!requests.is_empty());
            for request in requests {
                assert!(request.headers.get("authorization").is_none());
                assert!(request.headers.get("chatgpt-account-id").is_none());
            }
        }
    }
}

#[tokio::test]
async fn the_model_list_is_asked_for_like_a_turn_is() {
    let server = server_that_lists("gateway-model").await;
    let info = ModelProviderInfo {
        // A trailing slash is common in what users paste.
        base_url: Some(format!("{}/v1/", server.uri())),
        experimental_bearer_token: Some("provider-token".into()),
        http_headers: Some(HashMap::from([(
            "x-api-key".to_string(),
            "header-key".into(),
        )])),
        // Cargo sets this variable for the tests it runs.
        env_http_headers: Some(HashMap::from([(
            "x-from-env".to_string(),
            "CARGO_PKG_NAME".to_string(),
        )])),
        query_params: Some(HashMap::from([(
            "api-version".to_string(),
            "2026-01-01".into(),
        )])),
        ..proxy_at(&server)
    };
    assert_eq!(listed_slugs(info, /*login*/ None).await, ["gateway-model"]);

    let requests = server.received_requests().await.expect("requests");
    let request = requests.first().expect("a request for the list");
    assert_eq!(request.url.path(), "/v1/models");
    assert_eq!(request.url.query(), Some("api-version=2026-01-01"));
    assert_eq!(request.headers["authorization"], "Bearer provider-token");
    assert_eq!(request.headers["x-api-key"], "header-key");
    assert_eq!(
        request.headers["x-from-env"],
        std::env::var("CARGO_PKG_NAME").expect("set by cargo")
    );
}

#[tokio::test]
async fn a_model_the_list_does_not_have_gets_the_harness_treatment() {
    let listing = server_that_lists("listed-model").await;
    let failing = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&failing)
        .await;

    for server in [&listing, &failing] {
        let manager = create_model_provider(proxy_at(server), /*auth_manager*/ None)
            .models_manager_without_cache(/*config_model_catalog*/ None);
        manager
            .raw_model_catalog(
                RefreshStrategy::Online,
                HttpClientFactory::new(OutboundProxyPolicy::ReqwestDefault),
            )
            .await;
        let config = ModelsManagerConfig::default();
        let model = manager.get_model_info("hidden-model", &config).await;

        assert_eq!(model.slug, "hidden-model");
        assert_eq!(
            model.apply_patch_tool_type,
            Some(ApplyPatchToolType::Freeform)
        );
        let instructions = codex_prompts::render_model_instructions(&model);
        assert!(
            instructions.starts_with(crate::local_proxy_models::HCODEX_INSTRUCTIONS_OPENING),
            "{instructions}"
        );
        // Still a guess: nothing said that this model exists.
        assert_eq!(model.origin, ModelOrigin::Synthetic);
    }
}

#[tokio::test]
async fn the_catalog_of_openai_itself_keeps_its_instructions() {
    let mut model = codex_models_manager::model_info::model_info_from_slug("gpt-test");
    model
        .model_messages
        .as_mut()
        .expect("fallback model messages")
        .instructions_template =
        Some("You are Codex, a coding agent based on GPT-5.\n\nKeep this.".into());
    let catalog = ModelsResponse {
        models: vec![model],
    };
    let manager = create_model_provider(
        ModelProviderInfo::create_openai_provider(/*base_url*/ None),
        /*auth_manager*/ None,
    )
    .models_manager_without_cache(Some(catalog.clone()));

    assert_eq!(
        manager
            .raw_model_catalog(
                RefreshStrategy::Offline,
                HttpClientFactory::new(OutboundProxyPolicy::ReqwestDefault),
            )
            .await,
        catalog
    );
}
