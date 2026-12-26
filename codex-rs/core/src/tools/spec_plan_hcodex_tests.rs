//! hcodex tests for `spec_plan.rs`, kept out of upstream's `spec_plan_tests.rs`.

use std::sync::Arc;

use codex_features::Feature;

use super::agent_type_description;
use crate::config::AgentRoleConfig;
use crate::session::tests::make_session_and_context;

#[tokio::test]
async fn a_roles_provider_is_named_only_while_it_would_be_used() {
    let dir = tempfile::tempdir().expect("temp dir");
    let config_file = dir.path().join("cheap.toml");
    std::fs::write(&config_file, "model = \"gpt-5\"\nmodel_provider = \"b\"\n")
        .expect("write role config");
    let (_session, mut turn_context) = make_session_and_context().await;
    Arc::make_mut(&mut turn_context.config).agent_roles.insert(
        "cheap".to_string(),
        AgentRoleConfig {
            description: Some("Small jobs.".to_string()),
            config_file: Some(config_file),
            nickname_candidates: None,
        },
    );

    for (enabled, note) in [
        (
            false,
            "This role's model is set to `gpt-5` and cannot be changed.",
        ),
        (
            true,
            "This role's model is set to `gpt-5 (provider `b`)` and cannot be changed.",
        ),
    ] {
        Arc::make_mut(&mut turn_context.config)
            .features
            .set_enabled(Feature::AgentRoleProvider, enabled)
            .expect("set the feature");
        let description = agent_type_description(&turn_context, "no roles");
        assert!(description.contains(note), "{enabled}: {description}");
    }
}
