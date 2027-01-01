use pretty_assertions::assert_eq;
use serde_json::json;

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

/// A proxy can list a model and say nothing about its size (seen 2026-12-31: 20 of the 34 text
/// models one proxy could serve). Planned as a million tokens, a smaller model's conversation is
/// compacted far too late and the provider refuses the request first, which ends the turn.
#[test]
fn a_model_whose_size_the_provider_does_not_report_is_planned_as_a_small_one() {
    let info = model_info_for(
        "deepseek-3.2",
        Some("kiro"),
        /*priority*/ 0,
        "Local Proxy",
        &ProxyModelMetadata::default(),
    );
    assert_eq!(info.context_window, Some(200_000));
    // Compaction starts at nine tenths of the window.
    assert_eq!(info.auto_compact_token_limit(), Some(180_000));
    // Upstream's own figure for a model it knows nothing about is the ceiling for a guess.
    assert!(info.context_window <= Some(272_000));

    // A size the provider did report stands, larger or smaller than the guess.
    let told = |size: i64| {
        model_info_for(
            "told",
            /*owned_by*/ None,
            /*priority*/ 0,
            "Local Proxy",
            &ProxyModelMetadata {
                context_window: Some(size),
                ..ProxyModelMetadata::default()
            },
        )
        .context_window
    };
    assert_eq!(told(1_000_000), Some(1_000_000));
    assert_eq!(told(131_072), Some(131_072));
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

fn slugs(models: &[ModelInfo]) -> Vec<&str> {
    models.iter().map(|model| model.slug.as_str()).collect()
}

/// A row of a Codex catalog with every field that has no default.
fn native_row(slug: &str) -> Value {
    json!({
        "slug": slug,
        "base_instructions": "You are a coding agent.",
        "display_name": slug,
        "description": null,
        "supported_reasoning_levels": [],
        "shell_type": "shell_command",
        "visibility": "list",
        "supported_in_api": true,
        "priority": 0,
        "upgrade": null,
        "support_verbosity": false,
        "default_verbosity": null,
        "apply_patch_tool_type": null,
        "truncation_policy": {"mode": "bytes", "limit": 10_000},
        "context_window": 64_000,
        "experimental_supported_tools": [],
    })
}

#[test]
fn one_odd_row_does_not_cost_the_rest_of_the_list() {
    let body = json!({"object": "list", "data": [
        {"id": "plain"},
        {"id": "text-size", "context_window": "131072"},
        {"id": "odd-fields", "owned_by": 7, "context_window": {}, "input_modalities": "text",
         "modalities": ["text", "image"]},
        {"name": "no-id"},
        {"id": ""},
        "just-text",
        null,
        {"id": "last", "owned_by": "lab", "modalities": {"input": ["text"]}},
    ]});
    let models = models_from_body(&body, "P").expect("the list is read");

    assert_eq!(slugs(&models), ["plain", "text-size", "odd-fields", "last"]);
    assert_eq!(models[1].context_window, Some(131_072));
    // A field in an unknown shape counts as absent.
    assert_eq!(models[2].context_window, models[0].context_window);
    assert_eq!(models[2].input_modalities, models[0].input_modalities);
    assert_eq!(models[2].description.as_deref(), Some("via P"));
    assert_eq!(models[3].description.as_deref(), Some("via P (lab)"));
    assert_eq!(models[3].input_modalities, vec![InputModality::Text]);
}

#[test]
fn a_bare_array_and_an_empty_provider_are_lists_too() {
    let bare = models_from_body(&json!([{"id": "a"}, {"id": "b"}]), "P").expect("a bare array");
    assert_eq!(slugs(&bare), ["a", "b"]);
    for body in [
        json!({"object": "list", "data": null}),
        json!({"data": []}),
        json!({"models": []}),
        json!([]),
    ] {
        let models = models_from_body(&body, "P").expect("no models is not an error");
        assert!(models.is_empty(), "{body}");
    }
    // An answer that is no list at all is still an error, not an empty provider.
    for body in [
        json!({"error": {"message": "who are you"}}),
        json!({"data": "soon"}),
        json!("ok"),
    ] {
        assert!(models_from_body(&body, "P").is_err(), "{body}");
    }
}

#[test]
fn a_codex_catalog_is_taken_row_by_row() {
    let body = json!({"models": [native_row("a"), {"slug": "half"}, native_row("b")]});
    let models = models_from_body(&body, "P").expect("a Codex catalog");
    assert_eq!(slugs(&models), ["a", "b"]);
    // The provider's own metadata stays.
    assert_eq!(models[0].context_window, Some(64_000));
    assert_eq!(models[0].apply_patch_tool_type, None);

    // `models` with OpenAI-style rows: an ordinary list under another name.
    let models = models_from_body(&json!({"models": [{"id": "c"}]}), "P").expect("a list");
    assert_eq!(slugs(&models), ["c"]);
}

#[test]
fn a_codex_catalog_without_prompts_still_lists_its_models() {
    let mut row = native_row("a");
    row.as_object_mut()
        .expect("an object")
        .remove("base_instructions");
    let models = models_from_body(&json!({"models": [row]}), "P").expect("a list");
    assert_eq!(slugs(&models), ["a"]);
    // Treated as any other listed model: the harness's own prompt and tools, its context size.
    assert_eq!(models[0].context_window, Some(64_000));
    assert_eq!(
        models[0].apply_patch_tool_type,
        models_from_body(&json!([{"id": "a"}]), "P").expect("a list")[0].apply_patch_tool_type
    );
}

#[test]
fn a_list_that_names_no_model_is_an_error_and_an_empty_one_is_not() {
    let error = models_from_body(&json!({"data": [{"name": "x"}, 7]}), "P")
        .expect_err("rows without an id")
        .to_string();
    assert!(error.contains("none of the 2 rows"), "{error}");
    assert!(
        models_from_body(&json!({"data": []}), "P")
            .expect("a provider without models")
            .is_empty()
    );
}

#[test]
fn the_context_size_is_read_under_each_name_in_use() {
    for (row, expected) in [
        (json!({"context_window": 200_000}), Some(200_000)),
        (json!({"context_length": 131_072}), Some(131_072)),
        (json!({"max_model_len": 32_768}), Some(32_768)),
        (json!({"max_context_length": 8_192}), Some(8_192)),
        (
            json!({"top_provider": {"context_length": 163_840}}),
            Some(163_840),
        ),
        (json!({"context_length": " 65536 "}), Some(65_536)),
        (json!({"context_length": 128_000.0}), Some(128_000)),
        // The first name that has a usable size wins.
        (
            json!({"context_length": 2, "context_window": 1, "max_model_len": 40_000,
                   "top_provider": {"context_length": 50_000}}),
            Some(40_000),
        ),
        (
            json!({"context_window": 100_000, "context_length": 200_000}),
            Some(100_000),
        ),
        // Placeholders, not limits.
        (json!({"context_window": 0}), None),
        (json!({"context_window": -1}), None),
        (json!({"context_window": 1e300}), None),
        (json!({"context_window": i64::MAX}), None),
        (json!({"context_window": "big"}), None),
        (json!({"context_window": null, "top_provider": null}), None),
        (json!({}), None),
    ] {
        assert_eq!(context_window_from_row(&row), expected, "{row}");
    }
}

fn endpoint_for(info: ModelProviderInfo) -> LocalProxyModelsEndpoint {
    LocalProxyModelsEndpoint::new(
        ModelProviderInfo {
            name: "Proxy".to_string(),
            ..info
        },
        /*auth_manager*/ None,
    )
}

#[test]
fn a_provider_without_a_base_url_is_listed_where_its_requests_go() {
    let endpoint = endpoint_for(ModelProviderInfo::default());
    assert_eq!(
        endpoint
            .api_provider()
            .expect("provider")
            .url_for_path("models"),
        "https://api.openai.com/v1/models"
    );
    // The list of the local proxy, cached earlier, is not its list.
    let local = endpoint_for(ModelProviderInfo {
        base_url: Some(codex_model_provider_info::LOCAL_PROXY_DEFAULT_BASE_URL.to_string()),
        ..Default::default()
    });
    assert_ne!(endpoint.catalog_identity(), local.catalog_identity());
}

#[test]
fn everything_that_can_change_the_list_changes_the_cache_identity() {
    use codex_protocol::config_types::ModelProviderAuthInfo;
    use std::collections::HashMap;
    use std::num::NonZeroU64;

    let base = || ModelProviderInfo {
        base_url: Some("https://proxy.example/v1".to_string()),
        ..Default::default()
    };
    let command = |arg: &str| ModelProviderInfo {
        auth: Some(ModelProviderAuthInfo {
            command: "token-fetcher".to_string(),
            args: vec![arg.into()],
            timeout_ms: NonZeroU64::new(5_000).expect("non-zero timeout"),
            refresh_interval_ms: 300_000,
            cwd: std::env::current_dir()
                .expect("current directory")
                .try_into()
                .expect("absolute current directory"),
        }),
        ..base()
    };
    let env_key = |name: &str| ModelProviderInfo {
        env_key: Some(name.to_string()),
        ..base()
    };
    let header = |name: &str, value: &str| ModelProviderInfo {
        http_headers: Some(HashMap::from([(name.to_string(), value.into())])),
        ..base()
    };
    let env_header = |variable: &str| ModelProviderInfo {
        env_http_headers: Some(HashMap::from([(
            "x-team".to_string(),
            variable.to_string(),
        )])),
        ..base()
    };
    let query = |value: &str| ModelProviderInfo {
        query_params: Some(HashMap::from([("key".to_string(), value.into())])),
        ..base()
    };

    let identities: Vec<String> = [
        base(),
        ModelProviderInfo {
            base_url: Some("https://proxy.example/v2".to_string()),
            ..Default::default()
        },
        env_key("HCODEX_TEST_UNSET_KEY_A"),
        env_key("HCODEX_TEST_UNSET_KEY_B"),
        command("account-a"),
        command("account-b"),
        header("x-api-key", "secret-one"),
        header("x-api-key", "secret-two"),
        header("x-other", "secret-one"),
        env_header("HCODEX_TEST_UNSET_HEADER_A"),
        env_header("HCODEX_TEST_UNSET_HEADER_B"),
        query("secret-one"),
        query("secret-two"),
    ]
    .into_iter()
    .map(|info| endpoint_for(info).catalog_identity())
    .collect();

    let distinct: std::collections::HashSet<&String> = identities.iter().collect();
    assert_eq!(distinct.len(), identities.len(), "{identities:#?}");
    for identity in &identities {
        assert!(!identity.contains("secret"), "{identity}");
    }
}

#[test]
fn the_cache_identity_does_not_depend_on_the_order_of_the_headers() {
    let identity = || {
        // Each map has its own iteration order.
        let headers = (0..16)
            .map(|index| (format!("x-header-{index}"), format!("{index}").into()))
            .collect();
        endpoint_for(ModelProviderInfo {
            http_headers: Some(headers),
            ..Default::default()
        })
        .catalog_identity()
    };
    let first = identity();
    for _ in 0..8 {
        assert_eq!(identity(), first);
    }
}

#[test]
fn an_unlisted_model_is_treated_like_a_listed_one() {
    let endpoint = endpoint_for(ModelProviderInfo::default());
    let unlisted = endpoint.unlisted_model_info("glm-5").expect("metadata");
    let listed = model_info_for("glm-5", None, 99, "Proxy", &ProxyModelMetadata::default());
    assert_eq!(unlisted, listed);

    // An id that names its effort: asking it for another one would contradict the name.
    let folded = endpoint
        .unlisted_model_info("claude-opus-5-effort-high")
        .expect("metadata");
    assert_eq!(folded.default_reasoning_level, Some(ReasoningEffort::High));
    assert_eq!(folded.supported_reasoning_levels.len(), 1);
    // `v2` is not an effort, only a name that looks like one.
    let named = endpoint
        .unlisted_model_info("deep-effort-v2")
        .expect("metadata");
    assert_eq!(named.default_reasoning_level, Some(ReasoningEffort::Medium));
}
