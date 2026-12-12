use pretty_assertions::assert_eq;

use super::*;

fn model_with_instructions(slug: &str, instructions: &str) -> ModelInfo {
    let mut model = model_info_from_slug(slug);
    model
        .model_messages
        .as_mut()
        .expect("fallback model messages")
        .instructions_template = Some(instructions.into());
    model
}

#[test]
fn proxy_models_replace_openai_identity_without_changing_guidance() {
    let cases = [
        (
            "gpt-5.2-codex",
            "You are Codex, a coding agent based on GPT-5.",
        ),
        (
            "anthropic/claude-sonnet-5",
            "You are GPT-5 running in the Codex CLI.",
        ),
        ("google/gemini-2.5-pro", "You are Codex, based on GPT-5."),
        (
            "qwen3-coder",
            "You are Codex, a coding agent based on GPT-5.",
        ),
        ("glm-4.7", "You are GPT-5 running in the Codex CLI."),
    ];

    for (slug, opening) in cases {
        let model = model_with_instructions(slug, &format!("{opening}\n\nKeep this guidance."));
        let normalized = normalize_proxy_model_instructions(model);

        assert_eq!(
            codex_prompts::render_model_instructions(&normalized),
            format!("{HCODEX_INSTRUCTIONS_OPENING}\n\nKeep this guidance.")
        );
        let instructions = codex_prompts::render_model_instructions(&normalized);
        assert!(!instructions.contains("OpenAI"));
        assert!(!instructions.contains("Codex CLI"));
        assert!(!instructions.contains("GPT-5"));
    }
}

/// The bundled prompt's guidance as a proxy model gets it: LF line endings, and without
/// upstream's note on what "Codex" means (the one paragraph the harness drops).
fn expected_guidance(guidance: &str) -> String {
    guidance
        .split("\n\n")
        .filter(|paragraph| !paragraph.starts_with("Within this context, Codex refers to"))
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The prompt a proxy model gets when the proxy sends no instructions of its own.
#[test]
fn proxy_models_replace_the_fallback_prompt_opening() {
    let fallback = model_info_from_slug("gemini-3.8-flash-high");
    // A Windows checkout may hold the bundled prompt with CRLF; what is sent is always LF.
    let original = codex_prompts::render_model_instructions(&fallback).replace("\r\n", "\n");
    let (original_opening, guidance) = original
        .split_once("\n\n")
        .expect("fallback prompt has an opening paragraph");
    assert!(original_opening.contains("Codex CLI"));
    assert!(original_opening.contains("OpenAI"));

    let normalized = normalize_proxy_model_instructions(fallback);

    assert_eq!(
        codex_prompts::render_model_instructions(&normalized),
        format!(
            "{HCODEX_INSTRUCTIONS_OPENING}\n\n{}",
            expected_guidance(guidance)
        )
    );
}

#[test]
fn command_auth_identity_hides_the_command_line() {
    use codex_protocol::config_types::ModelProviderAuthInfo;
    use std::num::NonZeroU64;

    let endpoint = LocalProxyModelsEndpoint::new(
        ModelProviderInfo {
            name: "Proxy".to_string(),
            base_url: Some("https://proxy.example/v1".to_string()),
            auth: Some(ModelProviderAuthInfo {
                command: "token-fetcher".to_string(),
                args: vec!["account-a".into()],
                timeout_ms: NonZeroU64::new(5_000).expect("non-zero timeout"),
                refresh_interval_ms: 300_000,
                cwd: std::env::current_dir()
                    .expect("current directory")
                    .try_into()
                    .expect("absolute current directory"),
            }),
            ..Default::default()
        },
        /*auth_manager*/ None,
    );

    let identity = endpoint
        .identity()
        .expect("command-auth providers keep a catalog identity");
    assert!(identity.starts_with("Proxy|https://proxy.example/v1|command:"));
    assert!(!identity.contains("token-fetcher"));
    assert!(!identity.contains("account-a"));
}

#[test]
fn cache_key_separates_auth_scopes_without_exposing_tokens() {
    let endpoint = |token: &str| {
        LocalProxyModelsEndpoint::new(
            ModelProviderInfo {
                name: "Proxy".to_string(),
                base_url: Some("https://proxy.example/v1".to_string()),
                experimental_bearer_token: Some(token.into()),
                ..Default::default()
            },
            /*auth_manager*/ None,
        )
    };
    let first = endpoint("secret-one").identity().expect("identity");
    let second = endpoint("secret-two").identity().expect("identity");

    assert_ne!(first, second);
    assert!(!first.contains("secret-one"));
    assert!(!second.contains("secret-two"));
}

#[test]
fn command_auth_keeps_persistent_model_cache() {
    use codex_protocol::config_types::ModelProviderAuthInfo;
    use std::num::NonZeroU64;

    let endpoint = LocalProxyModelsEndpoint::new(
        ModelProviderInfo {
            name: "Proxy".to_string(),
            base_url: Some("https://proxy.example/v1".to_string()),
            auth: Some(ModelProviderAuthInfo {
                command: "hcodex".to_string(),
                args: vec!["provider-credential".into(), "proxy".into()],
                timeout_ms: NonZeroU64::new(5_000).expect("non-zero timeout"),
                refresh_interval_ms: 300_000,
                cwd: std::env::current_dir()
                    .expect("current directory")
                    .try_into()
                    .expect("absolute current directory"),
            }),
            ..Default::default()
        },
        /*auth_manager*/ None,
    );

    // Without an identity the manager could not tell "never fetched" from
    // "fetched for this provider" and `model/list` came back empty.
    let identity = endpoint.identity().expect("identity");
    assert!(identity.contains("|command:"));
    assert!(!identity.contains("provider-credential"));
}

#[test]
fn external_model_preserves_provider_neutral_catalog_instructions() {
    let instructions = "You are a coding agent.\n\nProvider guidance.";
    let model = model_with_instructions("gemini-2.5-pro", instructions);

    let normalized = normalize_proxy_model_instructions(model);

    assert_eq!(
        codex_prompts::render_model_instructions(&normalized),
        instructions
    );
}

fn openai_model(id: &str) -> OpenAiModel {
    OpenAiModel {
        id: id.to_string(),
        ..Default::default()
    }
}

#[test]
fn effort_variant_ids_fold_into_base_model_and_hide_from_picker() {
    let mut list = vec![
        openai_model("claude-opus-5"),
        openai_model("claude-opus-5-thinking"),
        openai_model("gpt-4o"),
    ];
    for level in ["low", "medium", "high", "xhigh", "max"] {
        list.push(openai_model(&format!("claude-opus-5-effort-{level}")));
        list.push(openai_model(&format!(
            "claude-opus-5-thinking-effort-{level}"
        )));
    }
    list.push(openai_model("gpt-4o-effort-none"));
    // Orphan variant: its base is not listed, so it stays a regular model.
    list.push(openai_model("mystery-effort-high"));

    let models = models_from_openai_list(list, "Local Proxy");
    let ids: Vec<&str> = models.iter().map(|m| m.slug.as_str()).collect();
    assert_eq!(
        ids,
        vec![
            "claude-opus-5",
            "claude-opus-5-thinking",
            "gpt-4o",
            "mystery-effort-high"
        ]
    );

    let opus = models.iter().find(|m| m.slug == "claude-opus-5").unwrap();
    let efforts: Vec<ReasoningEffort> = opus
        .supported_reasoning_levels
        .iter()
        .map(|preset| preset.effort.clone())
        .collect();
    assert_eq!(
        efforts,
        vec![
            ReasoningEffort::Low,
            ReasoningEffort::Medium,
            ReasoningEffort::High,
            ReasoningEffort::XHigh,
            ReasoningEffort::Max,
        ]
    );
    assert_eq!(opus.default_reasoning_level, Some(ReasoningEffort::Medium));

    let gpt4o = models.iter().find(|m| m.slug == "gpt-4o").unwrap();
    assert_eq!(gpt4o.supported_reasoning_levels.len(), 1);
    assert_eq!(gpt4o.default_reasoning_level, Some(ReasoningEffort::None));

    // No advertised ladder: the standard one applies.
    let mystery = models
        .iter()
        .find(|m| m.slug == "mystery-effort-high")
        .unwrap();
    assert_eq!(mystery.supported_reasoning_levels.len(), 4);
}

#[test]
fn provider_metadata_sets_modalities_and_context_window() {
    let mut text_only = openai_model("qwen3-coder");
    text_only.input_modalities = Some(vec!["text".to_string()]);
    text_only.context_window = Some(131_072);
    let mut vision = openai_model("claude-sonnet-5");
    vision.modalities = Some(OpenAiModelModalities {
        input: Some(vec!["text".to_string(), "image".to_string()]),
    });
    let mut bogus = openai_model("bogus");
    bogus.context_window = Some(0);
    let plain = openai_model("plain");

    let models = models_from_openai_list(vec![text_only, vision, bogus, plain], "Local Proxy");
    let by_slug = |slug: &str| models.iter().find(|m| m.slug == slug).unwrap();

    assert_eq!(
        by_slug("qwen3-coder").input_modalities,
        vec![InputModality::Text]
    );
    assert_eq!(by_slug("qwen3-coder").context_window, Some(131_072));
    assert_eq!(
        by_slug("claude-sonnet-5").input_modalities,
        vec![InputModality::Text, InputModality::Image]
    );
    // Zero/absent limits fall back to the harness default; absent modalities keep the fallback.
    assert_eq!(
        by_slug("bogus").context_window,
        Some(DEFAULT_CONTEXT_WINDOW)
    );
    assert_eq!(
        by_slug("plain").context_window,
        Some(DEFAULT_CONTEXT_WINDOW)
    );
    assert!(!by_slug("plain").input_modalities.is_empty());
}

fn strings(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_string()).collect()
}

#[test]
fn modality_names_are_case_insensitive_and_vision_means_image() {
    assert_eq!(
        input_modalities_from_strings(&strings(&["Text", "VISION", "audio"])),
        Some(vec![
            InputModality::Text,
            InputModality::Image,
            InputModality::Audio
        ])
    );
    assert_eq!(
        input_modalities_from_strings(&strings(&["image"])),
        Some(vec![InputModality::Image])
    );
}

#[test]
fn repeated_modalities_are_listed_once_in_first_seen_order() {
    assert_eq!(
        input_modalities_from_strings(&strings(&["text", "image", "text", "vision"])),
        Some(vec![InputModality::Text, InputModality::Image])
    );
}

#[test]
fn unknown_or_missing_modalities_leave_the_harness_default_in_place() {
    assert_eq!(
        input_modalities_from_strings(&strings(&["video", "pdf"])),
        None
    );
    assert_eq!(input_modalities_from_strings(&[]), None);
    // One known name among unknown ones is enough.
    assert_eq!(
        input_modalities_from_strings(&strings(&["video", "text"])),
        Some(vec![InputModality::Text])
    );
}

#[test]
fn effort_variant_ids_split_only_on_a_known_trailing_level() {
    assert_eq!(
        split_effort_variant("claude-opus-5-effort-high"),
        Some(("claude-opus-5", ReasoningEffort::High))
    );
    assert_eq!(
        split_effort_variant("m-effort-xhigh"),
        Some(("m", ReasoningEffort::XHigh))
    );
    // The last marker wins, so a slug that itself contains the marker still splits.
    assert_eq!(
        split_effort_variant("a-effort-low-effort-medium"),
        Some(("a-effort-low", ReasoningEffort::Medium))
    );
    // A level the harness does not know is the provider's own level, not an error.
    assert_eq!(
        split_effort_variant("m-effort-banana"),
        Some(("m", ReasoningEffort::Custom("banana".to_string())))
    );
    for id in ["claude-opus-5", "-effort-high", "m-effort-very-high"] {
        assert_eq!(split_effort_variant(id), None, "{id}");
    }
}

#[test]
fn a_variant_is_folded_only_when_its_base_model_is_listed() {
    // `deep-effort-v2` looks like an effort variant of `deep`; without `deep` in the list it
    // is an ordinary model and must stay visible.
    let alone = models_from_openai_list(vec![openai_model("deep-effort-v2")], "P");
    assert_eq!(
        alone.iter().map(|m| m.slug.as_str()).collect::<Vec<_>>(),
        ["deep-effort-v2"]
    );

    let with_base = models_from_openai_list(
        vec![
            openai_model("deep"),
            openai_model("deep-effort-low"),
            openai_model("deep-effort-high"),
        ],
        "P",
    );
    assert_eq!(
        with_base
            .iter()
            .map(|m| m.slug.as_str())
            .collect::<Vec<_>>(),
        ["deep"]
    );
    assert_eq!(
        with_base[0]
            .supported_reasoning_levels
            .iter()
            .map(|preset| preset.effort.clone())
            .collect::<Vec<_>>(),
        vec![ReasoningEffort::Low, ReasoningEffort::High]
    );
}

#[test]
fn a_prompt_with_windows_line_endings_keeps_its_guidance_and_goes_out_with_lf() {
    let crlf = "You are Codex, a coding agent based on GPT-5.\r\n\r\nKeep this guidance.\r\n\r\n## Editing\r\n- use apply_patch\r\n";
    let normalized = normalize_proxy_model_instructions(model_with_instructions("glm-5", crlf));
    let instructions = codex_prompts::render_model_instructions(&normalized);

    assert_eq!(
        instructions,
        format!(
            "{HCODEX_INSTRUCTIONS_OPENING}\n\nKeep this guidance.\n\n## Editing\n- use apply_patch\n"
        )
    );
    assert!(!instructions.contains('\r'));
}

#[test]
fn a_neutral_prompt_with_windows_line_endings_is_only_converted_to_lf() {
    let crlf = "You are a careful reviewer.\r\n\r\nRead before you answer.\r\n";
    let normalized = normalize_proxy_model_instructions(model_with_instructions("glm-5", crlf));
    assert_eq!(
        codex_prompts::render_model_instructions(&normalized),
        "You are a careful reviewer.\n\nRead before you answer.\n"
    );
}

#[test]
fn the_bundled_fallback_prompt_keeps_all_of_its_guidance_for_a_proxy_model() {
    // Whatever line endings this checkout gave the bundled prompt, a proxy model must get
    // the hcodex opening followed by the whole rest of it.
    let fallback = model_info_from_slug("glm-5");
    let original = codex_prompts::render_model_instructions(&fallback).replace("\r\n", "\n");
    let (_, guidance) = original
        .split_once("\n\n")
        .expect("the bundled prompt has more than one paragraph");
    assert!(
        guidance.len() > 2000,
        "the bundled prompt is {} chars",
        guidance.len()
    );

    let info = model_info_for("glm-5", None, 0, "P", &ProxyModelMetadata::default());
    let sent = codex_prompts::render_model_instructions(&info);

    assert_eq!(
        sent,
        format!(
            "{HCODEX_INSTRUCTIONS_OPENING}\n\n{}",
            expected_guidance(guidance)
        )
    );
    assert!(!sent.contains('\r'));
    // Nothing in what a proxy model reads names another vendor's product as the agent.
    for name in ["OpenAI", "Codex", "GPT"] {
        assert!(!sent.contains(name), "the prompt still says {name}");
    }
    assert!(sent.contains("# How you work"));
}

#[test]
fn the_note_on_what_codex_means_is_dropped_and_its_neighbours_stay() {
    let prompt = "You are Codex, based on GPT-5.\n\nFirst rule.\n\nWithin this context, Codex refers to the open-source agentic coding interface (not the old Codex language model built by OpenAI).\n\n# How you work\n\nSecond rule.";
    let normalized = normalize_proxy_model_instructions(model_with_instructions("glm-5", prompt));
    assert_eq!(
        codex_prompts::render_model_instructions(&normalized),
        format!("{HCODEX_INSTRUCTIONS_OPENING}\n\nFirst rule.\n\n# How you work\n\nSecond rule.")
    );
}

#[test]
fn every_proxy_model_is_listed_with_apply_patch_and_the_provider_in_its_description() {
    let info = model_info_for(
        "glm-5",
        Some("zhipu"),
        /*priority*/ 7,
        "HiBox",
        &ProxyModelMetadata::default(),
    );

    assert_eq!(info.slug, "glm-5");
    assert_eq!(info.display_name, "glm-5");
    assert_eq!(info.description.as_deref(), Some("via HiBox (zhipu)"));
    assert_eq!(info.priority, 7);
    assert_eq!(info.visibility, ModelVisibility::List);
    assert!(info.supported_in_api);
    // The reason cheap models can edit files at all: apply_patch is always offered.
    assert_eq!(
        info.apply_patch_tool_type,
        Some(ApplyPatchToolType::Freeform)
    );
    assert_eq!(info.context_window, Some(DEFAULT_CONTEXT_WINDOW));
    assert_eq!(info.max_context_window, None);

    let unowned = model_info_for("glm-5", None, 0, "HiBox", &ProxyModelMetadata::default());
    assert_eq!(unowned.description.as_deref(), Some("via HiBox"));
}

#[test]
fn the_harness_default_model_sorts_first_whatever_its_position_in_the_list() {
    let info = model_info_for(
        codex_model_provider_info::LOCAL_PROXY_DEFAULT_MODEL,
        None,
        /*priority*/ 42,
        "Local Proxy",
        &ProxyModelMetadata::default(),
    );
    assert_eq!(info.priority, -1);
}

#[test]
fn the_effort_ladder_defaults_to_medium_or_to_the_first_level_a_provider_offers() {
    let efforts = |info: &ModelInfo| -> Vec<ReasoningEffort> {
        info.supported_reasoning_levels
            .iter()
            .map(|preset| preset.effort.clone())
            .collect()
    };

    let standard = model_info_for("m", None, 0, "P", &ProxyModelMetadata::default());
    assert_eq!(
        efforts(&standard),
        vec![
            ReasoningEffort::Low,
            ReasoningEffort::Medium,
            ReasoningEffort::High,
            ReasoningEffort::XHigh
        ]
    );
    assert_eq!(
        standard.default_reasoning_level,
        Some(ReasoningEffort::Medium)
    );
    assert!(
        standard
            .supported_reasoning_levels
            .iter()
            .all(|preset| !preset.description.is_empty())
    );

    let high_only = model_info_for(
        "m",
        None,
        0,
        "P",
        &ProxyModelMetadata {
            reasoning_efforts: Some(vec![ReasoningEffort::High, ReasoningEffort::XHigh]),
            ..ProxyModelMetadata::default()
        },
    );
    assert_eq!(
        efforts(&high_only),
        vec![ReasoningEffort::High, ReasoningEffort::XHigh]
    );
    assert_eq!(
        high_only.default_reasoning_level,
        Some(ReasoningEffort::High)
    );
}

#[test]
fn provider_metadata_overrides_modalities_and_context_window_per_model() {
    let info = model_info_for(
        "qwen3-coder",
        None,
        0,
        "P",
        &ProxyModelMetadata {
            input_modalities: Some(vec![InputModality::Text]),
            context_window: Some(131_072),
            reasoning_efforts: None,
        },
    );
    assert_eq!(info.input_modalities, vec![InputModality::Text]);
    assert_eq!(info.context_window, Some(131_072));
}

#[test]
fn a_provider_list_with_duplicate_ids_yields_each_model_once() {
    let models = models_from_openai_list(
        vec![openai_model("a"), openai_model("b"), openai_model("a")],
        "P",
    );
    let slugs: Vec<&str> = models.iter().map(|m| m.slug.as_str()).collect();
    assert_eq!(slugs.iter().filter(|slug| **slug == "a").count(), 1);
    assert_eq!(slugs.len(), 2);
    assert!(models_from_openai_list(Vec::new(), "P").is_empty());
}
