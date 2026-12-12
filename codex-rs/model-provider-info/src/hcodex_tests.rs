//! hcodex: unit tests for what the fork adds to provider definitions: the built-in
//! `local-proxy` provider, the "does this provider speak OpenAI's own dialect" flags that
//! decide tool flattening, and retrying 429 for third-party providers.

use super::*;
use pretty_assertions::assert_eq;

fn custom_provider() -> ModelProviderInfo {
    ModelProviderInfo {
        name: "hibox".to_string(),
        base_url: Some("https://example.test/v1".to_string()),
        wire_api: WireApi::Responses,
        ..ModelProviderInfo::default()
    }
}

fn with_extensions(mut info: ModelProviderInfo, value: Option<bool>) -> ModelProviderInfo {
    info.capabilities = Some(ModelProviderCapabilities {
        responses_extensions: value,
        ..ModelProviderCapabilities::default()
    });
    info
}

#[test]
fn local_proxy_defaults_to_the_loopback_responses_endpoint_without_a_key() {
    let provider = local_proxy_provider_from(/*url*/ None, /*api_key*/ None);

    assert_eq!(provider.name, LOCAL_PROXY_PROVIDER_NAME);
    assert_eq!(
        provider.base_url.as_deref(),
        Some(LOCAL_PROXY_DEFAULT_BASE_URL)
    );
    assert_eq!(provider.env_key, None);
    assert_eq!(provider.wire_api, WireApi::Responses);
    assert!(!provider.requires_openai_auth);
    assert!(!provider.is_openai());
}

#[test]
fn local_proxy_url_and_key_come_from_the_environment_values_when_they_are_not_blank() {
    let provider = local_proxy_provider_from(Some("http://127.0.0.1:8317/v1"), Some("k"));
    assert_eq!(
        provider.base_url.as_deref(),
        Some("http://127.0.0.1:8317/v1")
    );
    // The key itself is never copied into the provider: only the variable's name is.
    assert_eq!(provider.env_key.as_deref(), Some("HCODEX_PROXY_API_KEY"));

    let blank = local_proxy_provider_from(Some("   "), Some("  "));
    assert_eq!(
        blank.base_url.as_deref(),
        Some(LOCAL_PROXY_DEFAULT_BASE_URL)
    );
    assert_eq!(blank.env_key, None);
}

#[test]
fn local_proxy_is_a_built_in_provider_under_its_own_id() {
    let providers = built_in_model_providers(/*openai_base_url*/ None);
    let local = providers
        .get(LOCAL_PROXY_PROVIDER_ID)
        .expect("local-proxy is built in");
    assert_eq!(local.name, LOCAL_PROXY_PROVIDER_NAME);
    assert!(providers.contains_key(OPENAI_PROVIDER_ID));
    assert_eq!(LOCAL_PROXY_PROVIDER_ID, "local-proxy");
    assert_eq!(LOCAL_PROXY_DEFAULT_BASE_URL, "http://127.0.0.1:8181/v1");
}

#[test]
fn a_third_party_provider_gets_flat_tools_and_plain_agent_messages_by_default() {
    let provider = custom_provider();
    assert!(!provider.supports_responses_extensions());
    assert!(provider.flattens_tool_namespaces());

    let local = local_proxy_provider_from(None, None);
    assert!(!local.supports_responses_extensions());
    assert!(local.flattens_tool_namespaces());
}

#[test]
fn openai_and_bedrock_keep_the_full_responses_dialect() {
    let openai = ModelProviderInfo::create_openai_provider(/*base_url*/ None);
    assert!(openai.supports_responses_extensions());
    assert!(!openai.flattens_tool_namespaces());

    let mut chatgpt_auth = custom_provider();
    chatgpt_auth.requires_openai_auth = true;
    assert!(chatgpt_auth.supports_responses_extensions());

    let mut bedrock = custom_provider();
    bedrock.aws = Some(ModelProviderAwsAuthInfo {
        profile: None,
        region: Some("us-east-1".to_string()),
        credential_export: None,
        auth_refresh: None,
    });
    assert!(bedrock.supports_responses_extensions());
    assert!(!bedrock.flattens_tool_namespaces());
}

#[test]
fn the_capability_switch_overrides_the_default_in_both_directions() {
    let opted_in = with_extensions(custom_provider(), Some(true));
    assert!(opted_in.supports_responses_extensions());
    assert!(!opted_in.flattens_tool_namespaces());

    let openai = ModelProviderInfo::create_openai_provider(/*base_url*/ None);
    let opted_out = with_extensions(openai, Some(false));
    assert!(!opted_out.supports_responses_extensions());
    assert!(opted_out.flattens_tool_namespaces());

    // A capabilities table that does not mention the switch leaves the default alone.
    let unspecified = with_extensions(custom_provider(), None);
    assert!(unspecified.flattens_tool_namespaces());
}

#[test]
fn responses_extensions_and_list_models_parse_from_the_provider_table() {
    let provider: ModelProviderInfo = toml::from_str(
        r#"
name = "full"
base_url = "https://example.test/v1"

[capabilities]
responses_extensions = true
list_models = false
"#,
    )
    .expect("provider parses");
    let capabilities = provider.capabilities.expect("capabilities table");
    assert_eq!(capabilities.responses_extensions, Some(true));
    assert_eq!(capabilities.list_models, Some(false));
    assert!(provider.supports_responses_extensions());

    let bare: ModelProviderInfo =
        toml::from_str("name = \"bare\"\nbase_url = \"https://example.test/v1\"\n")
            .expect("provider parses");
    assert_eq!(bare.capabilities, None);
    assert!(bare.flattens_tool_namespaces());
}

#[test]
fn http_429_is_retried_for_third_party_providers_and_terminal_for_openai_auth() {
    let third_party = custom_provider()
        .to_api_provider(/*auth_mode*/ None)
        .expect("provider resolves");
    assert!(third_party.retry.retry_429);
    assert!(third_party.retry.retry_5xx);

    let mut openai_auth = custom_provider();
    openai_auth.requires_openai_auth = true;
    let openai_auth = openai_auth
        .to_api_provider(/*auth_mode*/ None)
        .expect("provider resolves");
    assert!(!openai_auth.retry.retry_429);
}
