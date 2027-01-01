//! hcodex tests for `config/mod.rs`, kept out of upstream's `config_tests.rs`
//! so a sync does not conflict there.
use super::*;
use core_test_support::TempDirExt;
use pretty_assertions::assert_eq;
use tempfile::TempDir;

#[tokio::test]
async fn model_overrides_load_from_codex_home() -> std::io::Result<()> {
    let codex_home = TempDir::new()?;
    std::fs::write(
        codex_home.path().join("model_overrides.toml"),
        r#"
[models."custom-model"]
context_window = 123456
instructions = "Custom model prompt"
"#,
    )?;

    let config = Config::load_from_base_config_with_overrides(
        ConfigToml::default(),
        ConfigOverrides::default(),
        codex_home.abs(),
    )
    .await?;
    let model_info = codex_models_manager::test_support::construct_model_info_offline_for_tests(
        "custom-model",
        &config.to_models_manager_config(),
    );

    assert_eq!(model_info.context_window, Some(123_456));
    assert_eq!(
        codex_prompts::render_model_instructions(&model_info),
        "Custom model prompt"
    );
    Ok(())
}

async fn load(toml_text: &str) -> std::io::Result<Config> {
    let codex_home = TempDir::new()?;
    let cfg: ConfigToml = toml::from_str(toml_text).expect("the test config parses");
    Config::load_from_base_config_with_overrides(cfg, ConfigOverrides::default(), codex_home.abs())
        .await
}

#[tokio::test]
async fn an_empty_config_selects_the_local_proxy_and_its_default_model() -> std::io::Result<()> {
    let config = load("").await?;
    assert_eq!(
        config.model_provider_id,
        codex_model_provider_info::LOCAL_PROXY_PROVIDER_ID
    );
    assert_eq!(
        config.model.as_deref(),
        Some(codex_model_provider_info::LOCAL_PROXY_DEFAULT_MODEL)
    );
    Ok(())
}

#[tokio::test]
async fn a_configured_model_wins_over_the_local_proxy_default() -> std::io::Result<()> {
    let config = load(r#"model = "my-model""#).await?;
    assert_eq!(config.model.as_deref(), Some("my-model"));
    Ok(())
}

#[tokio::test]
async fn another_provider_gets_no_default_model_from_the_harness() -> std::io::Result<()> {
    let config = load(
        r#"
model_provider = "gateway"
[model_providers.gateway]
name = "Gateway"
base_url = "https://gateway.example.test/v1"
"#,
    )
    .await?;
    assert_eq!(config.model_provider_id, "gateway");
    assert_ne!(
        config.model.as_deref(),
        Some(codex_model_provider_info::LOCAL_PROXY_DEFAULT_MODEL)
    );
    Ok(())
}

#[tokio::test]
async fn the_model_picker_settings_are_unset_by_default() -> std::io::Result<()> {
    let config = load("").await?;
    assert_eq!(config.tui_model_picker_providers, None);
    assert_eq!(config.tui_model_picker_models, None);

    let config = load("[tui]\nanimations = false\n").await?;
    assert_eq!(config.tui_model_picker_providers, None);
    assert_eq!(config.tui_model_picker_models, None);
    Ok(())
}

#[tokio::test]
async fn the_model_picker_settings_are_read_from_the_tui_table() -> std::io::Result<()> {
    let config = load(
        r#"
[tui]
model_picker_providers = ["hibox", "openrouter"]

[tui.model_picker_models]
hibox = ["gpt-6*", "gemini-3.8*"]
openrouter = []
"#,
    )
    .await?;
    assert_eq!(
        config.tui_model_picker_providers,
        Some(vec!["hibox".to_string(), "openrouter".to_string()])
    );
    let filters = config.tui_model_picker_models.expect("filters are set");
    assert_eq!(
        filters.get("hibox"),
        Some(&vec!["gpt-6*".to_string(), "gemini-3.8*".to_string()])
    );
    assert_eq!(filters.get("openrouter"), Some(&Vec::new()));
    assert_eq!(filters.len(), 2);
    Ok(())
}

#[tokio::test]
async fn an_empty_provider_list_is_kept_apart_from_an_unset_one() -> std::io::Result<()> {
    // Unset merges every custom provider into `/model`; an empty list merges none.
    let config = load("[tui]\nmodel_picker_providers = []\n").await?;
    assert_eq!(config.tui_model_picker_providers, Some(Vec::new()));
    Ok(())
}

#[tokio::test]
async fn marketplaces_upgrade_themselves_at_startup_unless_the_feature_is_off()
-> std::io::Result<()> {
    // Default on, like upstream: a session re-clones the configured Git marketplaces.
    let config = load("").await?;
    assert!(config.plugins_config_input().marketplace_auto_upgrade);

    // Off: the plugin cache is frozen until `scripts/hc-update-plugins.sh` upgrades it by
    // hand, so an approved hook is not invalidated behind the user's back.
    let config = load("[features]\nplugin_marketplace_auto_upgrade = false\n").await?;
    assert!(!config.plugins_config_input().marketplace_auto_upgrade);

    let config = load("[features]\nplugin_marketplace_auto_upgrade = true\n").await?;
    assert!(config.plugins_config_input().marketplace_auto_upgrade);
    Ok(())
}

#[tokio::test]
async fn the_verify_gate_is_off_until_it_is_configured() -> std::io::Result<()> {
    assert_eq!(load("").await?.hcodex_verify_gate, None);
    Ok(())
}

#[tokio::test]
async fn the_verify_gate_command_is_a_shell_line_or_a_program_with_arguments() -> std::io::Result<()>
{
    use codex_config::types::VerifyGateCommand;
    use codex_config::types::VerifyGateToml;

    let line = load("[verify_gate]\ncommand = \"npm test && npm run lint\"\n").await?;
    assert_eq!(
        line.hcodex_verify_gate,
        Some(VerifyGateToml {
            command: VerifyGateCommand::Shell("npm test && npm run lint".to_string()),
            max_rounds: None,
            timeout_sec: None,
            strict: None,
        })
    );
    let argv = load(
        "[verify_gate]\ncommand = [\"python3\", \"-m\", \"pytest\", \"-q\"]\nmax_rounds = 3\ntimeout_sec = 90\nstrict = true\n",
    )
    .await?;
    assert_eq!(
        argv.hcodex_verify_gate,
        Some(VerifyGateToml {
            command: VerifyGateCommand::Argv(
                ["python3", "-m", "pytest", "-q"]
                    .map(str::to_string)
                    .to_vec()
            ),
            max_rounds: Some(3),
            timeout_sec: Some(90),
            strict: Some(true),
        })
    );
    Ok(())
}
