//! hcodex: more unit tests for `model_overrides.toml`: every validation error a user can
//! hit while describing a cheap model (context window, efforts, modalities, prompt), and the
//! precedence between the global table and a provider's table.

use super::*;
use crate::model_info::model_info_from_slug;
use pretty_assertions::assert_eq;
use tempfile::TempDir;
use tempfile::tempdir;

fn write_overrides(contents: &str) -> (TempDir, PathBuf) {
    let directory = tempdir().expect("create temp dir");
    let path = directory.path().join(MODEL_OVERRIDES_FILE);
    std::fs::write(&path, contents).expect("write overrides");
    (directory, path)
}

fn load_error(contents: &str) -> String {
    let (_directory, path) = write_overrides(contents);
    let error = ModelOverrides::load_optional(&path).expect_err("the file is invalid");
    assert_eq!(error.kind(), ErrorKind::InvalidData, "{error}");
    error.to_string()
}

#[test]
fn a_missing_file_means_no_overrides() {
    let directory = tempdir().expect("create temp dir");
    let overrides = ModelOverrides::load_optional(&directory.path().join(MODEL_OVERRIDES_FILE))
        .expect("a missing file is fine");
    assert_eq!(overrides, ModelOverrides::default());

    let untouched = model_info_from_slug("model-a");
    assert_eq!(
        overrides.apply_to_model(Some("hibox"), "model-a", untouched.clone()),
        untouched
    );
}

#[test]
fn an_empty_file_and_a_model_without_an_entry_change_nothing() {
    let (_directory, path) = write_overrides("");
    let overrides = ModelOverrides::load_optional(&path).expect("an empty file parses");
    assert_eq!(overrides, ModelOverrides::default());

    let (_directory, path) = write_overrides("[models.\"model-a\"]\ncontext_window = 5000\n");
    let overrides = ModelOverrides::load_optional(&path).expect("parses");
    let other = model_info_from_slug("model-b");
    assert_eq!(
        overrides.apply_to_model(None, "model-b", other.clone()),
        other
    );
}

#[test]
fn a_context_window_must_be_positive() {
    for value in ["0", "-1"] {
        let message = load_error(&format!("[models.\"m\"]\ncontext_window = {value}\n"));
        assert!(
            message.contains("models.m.context_window must be greater than zero"),
            "{message}"
        );
    }
}

#[test]
fn an_empty_modality_list_is_rejected_and_the_error_names_the_provider_scope() {
    let message = load_error("[providers.hibox.models.\"m\"]\ninput_modalities = []\n");
    assert!(
        message.contains("providers.hibox.models.m.input_modalities must not be empty"),
        "{message}"
    );
}

#[test]
fn a_prompt_comes_from_the_text_or_from_a_file_never_both() {
    let message = load_error(
        "[models.\"m\"]\ninstructions = \"inline\"\ninstructions_file = \"prompt.md\"\n",
    );
    assert!(
        message.contains("models.m cannot set both instructions and instructions_file"),
        "{message}"
    );
}

#[test]
fn a_prompt_file_that_is_missing_or_blank_is_an_error_that_names_the_file() {
    let (_directory, path) = write_overrides("[models.\"m\"]\ninstructions_file = \"nope.md\"\n");
    let error = ModelOverrides::load_optional(&path).expect_err("the prompt file is missing");
    // The I/O kind is kept (NotFound), the message says which entry asked for which file.
    assert_eq!(error.kind(), ErrorKind::NotFound);
    let message = error.to_string();
    assert!(
        message.contains("failed to read models.m.instructions_file"),
        "{message}"
    );
    assert!(message.contains("nope.md"), "{message}");

    let directory = tempdir().expect("create temp dir");
    std::fs::write(directory.path().join("blank.md"), "  \n\n").expect("write prompt");
    let path = directory.path().join(MODEL_OVERRIDES_FILE);
    std::fs::write(&path, "[models.\"m\"]\ninstructions_file = \"blank.md\"\n")
        .expect("write overrides");
    let error = ModelOverrides::load_optional(&path).expect_err("a blank prompt is invalid");
    assert_eq!(error.kind(), ErrorKind::InvalidData);
    assert!(
        error
            .to_string()
            .contains("models.m.instructions_file is empty"),
        "{error}"
    );
}

#[test]
fn a_typo_in_a_key_or_broken_toml_is_reported_with_the_file_path() {
    for contents in [
        "[models.\"m\"]\ncontext_windw = 5\n",
        "[modls.\"m\"]\ncontext_window = 5\n",
        "[models.\"m\"\ncontext_window = 5\n",
        "[models.\"m\"]\ndefault_reasoning_effort = \"enormous\"\nsupported_reasoning_efforts = 3\n",
    ] {
        let (_directory, path) = write_overrides(contents);
        let error = ModelOverrides::load_optional(&path).expect_err("the file is invalid");
        assert_eq!(error.kind(), ErrorKind::InvalidData, "{contents}");
        let message = error.to_string();
        assert!(
            message.contains("failed to parse model overrides"),
            "{message}"
        );
        assert!(message.contains(MODEL_OVERRIDES_FILE), "{message}");
    }
}

#[test]
fn a_provider_entry_overrides_only_the_fields_it_sets() {
    let (_directory, path) = write_overrides(
        r#"
[models."m"]
context_window = 100000
input_modalities = ["text"]
default_reasoning_effort = "low"
supported_reasoning_efforts = ["low", "high"]

[providers.hibox.models."m"]
context_window = 32000
"#,
    );
    let overrides = ModelOverrides::load_optional(&path).expect("parses");

    let global = overrides.apply_to_model(None, "m", model_info_from_slug("m"));
    assert_eq!(global.context_window, Some(100_000));
    assert_eq!(global.max_context_window, None);
    assert_eq!(global.input_modalities, vec![InputModality::Text]);
    assert_eq!(global.default_reasoning_level, Some(ReasoningEffort::Low));
    assert_eq!(
        global
            .supported_reasoning_levels
            .iter()
            .map(|preset| preset.effort.clone())
            .collect::<Vec<_>>(),
        vec![ReasoningEffort::Low, ReasoningEffort::High]
    );

    let on_provider = overrides.apply_to_model(Some("hibox"), "m", model_info_from_slug("m"));
    assert_eq!(on_provider.context_window, Some(32_000));
    // Everything the provider entry left out still comes from the global entry.
    assert_eq!(on_provider.input_modalities, vec![InputModality::Text]);
    assert_eq!(
        on_provider.default_reasoning_level,
        Some(ReasoningEffort::Low)
    );

    let elsewhere = overrides.apply_to_model(Some("other"), "m", model_info_from_slug("m"));
    assert_eq!(elsewhere.context_window, Some(100_000));
}

#[test]
fn a_provider_only_entry_applies_on_that_provider_and_nowhere_else() {
    let (_directory, path) =
        write_overrides("[providers.hibox.models.\"m\"]\ncontext_window = 64000\n");
    let overrides = ModelOverrides::load_optional(&path).expect("parses");

    assert_eq!(
        overrides
            .apply_to_model(Some("hibox"), "m", model_info_from_slug("m"))
            .context_window,
        Some(64_000)
    );
    let untouched = model_info_from_slug("m");
    assert_eq!(
        overrides.apply_to_model(None, "m", untouched.clone()),
        untouched
    );
    assert_eq!(
        overrides.apply_to_model(Some("other"), "m", untouched.clone()),
        untouched
    );
}

#[test]
fn apply_to_models_looks_each_model_up_by_its_own_slug() {
    let (_directory, path) = write_overrides(
        "[models.\"a\"]\ncontext_window = 1000\n\n[models.\"c\"]\ncontext_window = 3000\n",
    );
    let overrides = ModelOverrides::load_optional(&path).expect("parses");
    let before_b = model_info_from_slug("b");

    let models = overrides.apply_to_models(
        Some("hibox"),
        vec![
            model_info_from_slug("a"),
            before_b.clone(),
            model_info_from_slug("c"),
        ],
    );

    assert_eq!(
        models
            .iter()
            .map(|model| model.slug.as_str())
            .collect::<Vec<_>>(),
        ["a", "b", "c"]
    );
    assert_eq!(models[0].context_window, Some(1000));
    assert_eq!(models[1], before_b);
    assert_eq!(models[2].context_window, Some(3000));
    assert!(overrides.apply_to_models(None, Vec::new()).is_empty());
}

#[test]
fn inline_instructions_replace_the_model_prompt() {
    let (_directory, path) =
        write_overrides("[models.\"m\"]\ninstructions = \"Answer in one line.\"\n");
    let overrides = ModelOverrides::load_optional(&path).expect("parses");
    let model = overrides.apply_to_model(None, "m", model_info_from_slug("m"));
    assert_eq!(
        codex_prompts::render_model_instructions(&model),
        "Answer in one line."
    );
}

/// What the model sends by default once the overrides of `contents` are applied for `hibox` to
/// a model whose catalogue entry has `default` and the usual ladder.
fn default_on_hibox(contents: &str, default: ReasoningEffort) -> Option<ReasoningEffort> {
    let (_directory, path) = write_overrides(contents);
    let overrides = ModelOverrides::load_optional(&path).expect("parses");
    let mut model = model_info_from_slug("m");
    model.default_reasoning_level = Some(default);
    model.supported_reasoning_levels = [
        ReasoningEffort::Low,
        ReasoningEffort::Medium,
        ReasoningEffort::High,
        ReasoningEffort::XHigh,
    ]
    .into_iter()
    .map(|effort| ReasoningEffortPreset {
        description: effort.to_string(),
        effort,
    })
    .collect();
    overrides
        .apply_to_model(Some("hibox"), "m", model)
        .default_reasoning_level
}

#[test]
fn a_default_the_list_does_not_have_becomes_the_nearest_one_it_has() {
    for (list, expected) in [
        (r#"["high"]"#, ReasoningEffort::High),
        (r#"["xhigh", "high"]"#, ReasoningEffort::High),
        // Two are equally close: the one that costs less.
        (r#"["high", "low"]"#, ReasoningEffort::Low),
        // A level without a place on the scale is the last resort.
        (r#"["turbo", "max"]"#, ReasoningEffort::Max),
        (r#"["turbo"]"#, ReasoningEffort::Custom("turbo".to_string())),
        // It is in the list: nothing to change.
        (r#"["low", "medium"]"#, ReasoningEffort::Medium),
    ] {
        assert_eq!(
            default_on_hibox(
                &format!("[models.\"m\"]\nsupported_reasoning_efforts = {list}\n"),
                ReasoningEffort::Medium
            ),
            Some(expected),
            "{list}"
        );
    }
}

#[test]
fn the_default_is_checked_against_the_list_after_the_two_tables_are_merged() {
    // Each table is consistent; together they made `low` the default of a model with `high` only.
    let contents = r#"
[models."m"]
default_reasoning_effort = "low"
supported_reasoning_efforts = ["low", "high"]

[providers.hibox.models."m"]
supported_reasoning_efforts = ["high"]
"#;
    assert_eq!(
        default_on_hibox(contents, ReasoningEffort::Medium),
        Some(ReasoningEffort::High)
    );
}

#[test]
fn a_default_given_without_a_list_is_kept_whatever_the_catalogue_says() {
    // The catalogue's ladder for a proxy model is the harness's guess; the user's word is not.
    assert_eq!(
        default_on_hibox(
            "[models.\"m\"]\ndefault_reasoning_effort = \"max\"\n",
            ReasoningEffort::Medium
        ),
        Some(ReasoningEffort::Max)
    );
}
