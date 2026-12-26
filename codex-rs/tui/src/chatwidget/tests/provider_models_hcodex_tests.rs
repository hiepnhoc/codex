//! hcodex: which other providers the merged `/model` picker lists, and the rows it builds
//! from what they answered. The glob filters themselves are tested next to the code, in
//! `provider_models.rs`.

use super::*;
use crate::app_event::OtherProviderModels;
use codex_model_provider_info::LOCAL_PROXY_PROVIDER_ID;
use codex_model_provider_info::ModelProviderCapabilities;
use codex_model_provider_info::ModelProviderInfo;
use codex_model_provider_info::WireApi;
use pretty_assertions::assert_eq;

fn provider(name: &str) -> ModelProviderInfo {
    ModelProviderInfo {
        name: name.to_string(),
        base_url: Some(format!("https://{name}.example.test/v1")),
        wire_api: WireApi::Responses,
        ..ModelProviderInfo::default()
    }
}

/// A widget whose active provider is `active`, with `others` configured next to it.
async fn chat_with(active: &str, others: &[(&str, ModelProviderInfo)]) -> ChatWidget {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.config.model_provider_id = active.to_string();
    chat.config
        .model_providers
        .insert(active.to_string(), provider(active));
    for (id, info) in others {
        chat.config
            .model_providers
            .insert((*id).to_string(), info.clone());
    }
    chat
}

fn listed(chat: &ChatWidget) -> Vec<String> {
    chat.other_listable_providers()
        .into_iter()
        .map(|(id, _)| id)
        .collect()
}

fn entry(provider_id: &str, models: &[&str]) -> OtherProviderModels {
    OtherProviderModels {
        provider_id: provider_id.to_string(),
        models: models.iter().map(|m| (*m).to_string()).collect(),
        error: None,
    }
}

fn failed(provider_id: &str) -> OtherProviderModels {
    OtherProviderModels {
        provider_id: provider_id.to_string(),
        models: Vec::new(),
        error: Some("connection refused".to_string()),
    }
}

#[tokio::test]
async fn every_configured_provider_but_the_active_one_is_listed_in_id_order() {
    let chat = chat_with(
        "hibox",
        &[
            ("zeta", provider("zeta")),
            ("openrouter", provider("openrouter")),
            ("alpha", provider("alpha")),
        ],
    )
    .await;
    let ids = listed(&chat);
    let ours: Vec<&str> = ids
        .iter()
        .map(String::as_str)
        .filter(|id| ["alpha", "openrouter", "zeta", "hibox"].contains(id))
        .collect();
    assert_eq!(ours, vec!["alpha", "openrouter", "zeta"]);
    let mut sorted = ids.clone();
    sorted.sort();
    assert_eq!(ids, sorted);
}

#[tokio::test]
async fn the_upstream_built_ins_are_left_out_unless_they_are_asked_for() {
    let chat = chat_with("hibox", &[("openrouter", provider("openrouter"))]).await;
    let ids = listed(&chat);
    for built_in in ["openai", "ollama", "lmstudio", "amazon-bedrock"] {
        assert!(
            !ids.iter().any(|id| id == built_in),
            "{built_in} is listed without a whitelist: {ids:?}"
        );
    }
    assert!(ids.iter().any(|id| id == "openrouter"));
}

#[tokio::test]
async fn the_local_proxy_is_listed_when_another_provider_is_active() {
    let chat = chat_with("hibox", &[]).await;
    assert!(
        chat.config
            .model_providers
            .contains_key(LOCAL_PROXY_PROVIDER_ID),
        "the test relies on local-proxy being a built-in provider"
    );
    assert!(listed(&chat).iter().any(|id| id == LOCAL_PROXY_PROVIDER_ID));
}

#[tokio::test]
async fn the_active_provider_is_never_listed_as_another_one() {
    let mut chat = chat_with("hibox", &[("openrouter", provider("openrouter"))]).await;
    assert!(!listed(&chat).iter().any(|id| id == "hibox"));
    chat.local_settings.tui.model_picker_providers =
        Some(vec!["hibox".to_string(), "openrouter".to_string()]);
    assert_eq!(listed(&chat), vec!["openrouter".to_string()]);
}

#[tokio::test]
async fn a_whitelist_lists_only_what_it_names() {
    let mut chat = chat_with(
        "hibox",
        &[
            ("openrouter", provider("openrouter")),
            ("deepseek", provider("deepseek")),
            ("groq", provider("groq")),
        ],
    )
    .await;
    chat.local_settings.tui.model_picker_providers =
        Some(vec!["groq".to_string(), "deepseek".to_string()]);
    assert_eq!(
        listed(&chat),
        vec!["deepseek".to_string(), "groq".to_string()]
    );
}

#[tokio::test]
async fn a_whitelist_ignores_ids_that_are_not_configured() {
    let mut chat = chat_with("hibox", &[("openrouter", provider("openrouter"))]).await;
    chat.local_settings.tui.model_picker_providers =
        Some(vec!["missing".to_string(), "openrouter".to_string()]);
    assert_eq!(listed(&chat), vec!["openrouter".to_string()]);
}

#[tokio::test]
async fn an_empty_whitelist_turns_the_merging_off() {
    let mut chat = chat_with("hibox", &[("openrouter", provider("openrouter"))]).await;
    chat.local_settings.tui.model_picker_providers = Some(Vec::new());
    assert_eq!(listed(&chat), Vec::<String>::new());
}

#[tokio::test]
async fn a_whitelist_matches_ids_exactly() {
    let mut chat = chat_with("hibox", &[("openrouter", provider("openrouter"))]).await;
    chat.local_settings.tui.model_picker_providers = Some(vec!["OpenRouter".to_string()]);
    assert_eq!(listed(&chat), Vec::<String>::new());
}

#[tokio::test]
async fn a_provider_that_needs_an_openai_login_is_not_listed_even_when_named() {
    let mut needs_login = provider("corp");
    needs_login.requires_openai_auth = true;
    let mut chat = chat_with("hibox", &[("corp", needs_login)]).await;
    assert!(!listed(&chat).iter().any(|id| id == "corp"));
    chat.local_settings.tui.model_picker_providers = Some(vec!["corp".to_string()]);
    assert_eq!(listed(&chat), Vec::<String>::new());
}

#[tokio::test]
async fn a_provider_can_opt_out_of_the_list_and_a_whitelist_does_not_bring_it_back() {
    let mut hidden = provider("hidden");
    hidden.capabilities = Some(ModelProviderCapabilities {
        list_models: Some(false),
        ..ModelProviderCapabilities::default()
    });
    let mut shown = provider("shown");
    shown.capabilities = Some(ModelProviderCapabilities {
        list_models: Some(true),
        ..ModelProviderCapabilities::default()
    });
    let mut unset = provider("unset");
    unset.capabilities = Some(ModelProviderCapabilities::default());
    let mut chat = chat_with(
        "hibox",
        &[("hidden", hidden), ("shown", shown), ("unset", unset)],
    )
    .await;
    let ids = listed(&chat);
    assert!(!ids.iter().any(|id| id == "hidden"));
    assert!(ids.iter().any(|id| id == "shown"));
    assert!(ids.iter().any(|id| id == "unset"));

    chat.local_settings.tui.model_picker_providers = Some(vec!["hidden".to_string()]);
    assert_eq!(listed(&chat), Vec::<String>::new());
}

#[tokio::test]
async fn the_listed_provider_carries_its_own_definition() {
    let chat = chat_with("hibox", &[("openrouter", provider("openrouter"))]).await;
    let (_, info) = chat
        .other_listable_providers()
        .into_iter()
        .find(|(id, _)| id == "openrouter")
        .expect("openrouter is listed");
    assert_eq!(
        info.base_url.as_deref(),
        Some("https://openrouter.example.test/v1")
    );
}

// ------------------------------------------------------------------ rows of the picker

#[tokio::test]
async fn there_are_no_rows_before_any_provider_answered() {
    let chat = chat_with("hibox", &[]).await;
    let (ids, items) = chat.other_provider_model_items();
    assert_eq!(ids, Vec::<String>::new());
    assert!(items.is_empty());
}

#[tokio::test]
async fn each_model_of_another_provider_is_a_row_tagged_with_its_provider() {
    let mut chat = chat_with("hibox", &[]).await;
    chat.other_provider_models = vec![
        entry("deepseek", &["deepseek-chat"]),
        entry("openrouter", &["model-a", "model-b"]),
    ];
    let (ids, items) = chat.other_provider_model_items();
    assert_eq!(
        ids,
        vec![
            "deepseek:deepseek-chat".to_string(),
            "openrouter:model-a".to_string(),
            "openrouter:model-b".to_string(),
        ]
    );
    assert_eq!(items.len(), 3);
    assert_eq!(items[1].name, "model-a");
    assert_eq!(items[1].category_tag.as_deref(), Some("openrouter"));
    // Searching for the provider's name finds its models.
    assert_eq!(items[1].search_value.as_deref(), Some("model-a openrouter"));
    assert_eq!(
        items[1].description.as_deref(),
        Some("via openrouter — switches this conversation to that provider")
    );
    assert!(!items[1].is_disabled);
    assert!(items[1].dismiss_on_select);
}

#[tokio::test]
async fn choosing_a_row_switches_the_conversation_to_that_provider_and_model() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.other_provider_models = vec![entry("openrouter", &["model-a", "model-b"])];
    let (_, items) = chat.other_provider_model_items();
    assert_eq!(items[1].actions.len(), 1);
    (items[1].actions[0])(&chat.app_event_tx);
    assert_matches!(
        rx.try_recv(),
        Ok(AppEvent::ProviderSwitch { provider_id, model })
            if provider_id == "openrouter" && model.as_deref() == Some("model-b")
    );
}

#[tokio::test]
async fn a_provider_that_could_not_be_listed_is_one_disabled_row_with_the_reason() {
    let mut chat = chat_with("hibox", &[]).await;
    chat.other_provider_models = vec![
        OtherProviderModels {
            provider_id: "offline".to_string(),
            models: vec!["never-shown".to_string()],
            error: Some("timed out after 3s".to_string()),
        },
        entry("openrouter", &["model-a"]),
    ];
    let (ids, items) = chat.other_provider_model_items();
    assert_eq!(
        ids,
        vec!["offline:".to_string(), "openrouter:model-a".to_string()]
    );
    assert_eq!(items[0].name, "offline unavailable");
    assert_eq!(items[0].description.as_deref(), Some("timed out after 3s"));
    assert!(items[0].is_disabled);
    assert!(items[0].actions.is_empty());
}

#[tokio::test]
async fn a_provider_with_no_models_adds_no_row() {
    let mut chat = chat_with("hibox", &[]).await;
    chat.other_provider_models = vec![entry("empty", &[]), entry("openrouter", &["model-a"])];
    let (ids, _) = chat.other_provider_model_items();
    assert_eq!(ids, vec!["openrouter:model-a".to_string()]);
}

#[tokio::test]
async fn a_loading_row_shows_only_while_the_first_listing_is_under_way() {
    let mut chat = chat_with("hibox", &[]).await;
    chat.other_provider_models_request_id = Some(uuid::Uuid::new_v4());
    let (ids, items) = chat.other_provider_model_items();
    assert_eq!(ids, vec![":loading".to_string()]);
    assert_eq!(items[0].name, "Listing other providers…");
    assert!(items[0].is_disabled);

    // A refresh with rows already on screen keeps them and adds no loading row.
    chat.other_provider_models = vec![entry("openrouter", &["model-a"])];
    let (ids, _) = chat.other_provider_model_items();
    assert_eq!(ids, vec!["openrouter:model-a".to_string()]);
}

// ------------------------------------------------------------------ replies

#[tokio::test]
async fn a_reply_to_the_current_request_replaces_the_rows() {
    let mut chat = chat_with("hibox", &[]).await;
    let request = uuid::Uuid::new_v4();
    chat.other_provider_models_request_id = Some(request);
    chat.on_other_provider_models_fetched(request, vec![entry("openrouter", &["model-a"])]);
    assert_eq!(
        chat.other_provider_models,
        vec![entry("openrouter", &["model-a"])]
    );
    assert_eq!(chat.other_provider_models_request_id, None);
    assert!(chat.other_provider_models_fetched_at.is_some());
}

#[tokio::test]
async fn a_late_reply_to_an_older_request_is_dropped() {
    let mut chat = chat_with("hibox", &[]).await;
    let current = uuid::Uuid::new_v4();
    chat.other_provider_models_request_id = Some(current);
    chat.other_provider_models = vec![entry("openrouter", &["kept"])];
    chat.on_other_provider_models_fetched(uuid::Uuid::new_v4(), vec![entry("stale", &["x"])]);
    assert_eq!(
        chat.other_provider_models,
        vec![entry("openrouter", &["kept"])]
    );
    assert_eq!(chat.other_provider_models_request_id, Some(current));
}

#[tokio::test]
async fn a_reply_that_nobody_asked_for_is_dropped() {
    let mut chat = chat_with("hibox", &[]).await;
    chat.on_other_provider_models_fetched(uuid::Uuid::new_v4(), vec![entry("stray", &["x"])]);
    assert!(chat.other_provider_models.is_empty());
    assert!(chat.other_provider_models_fetched_at.is_none());
}

#[tokio::test]
async fn nothing_is_fetched_when_no_other_provider_can_be_listed() {
    let mut chat = chat_with("hibox", &[("openrouter", provider("openrouter"))]).await;
    chat.local_settings.tui.model_picker_providers = Some(Vec::new());
    chat.other_provider_models = vec![entry("openrouter", &["left over"])];
    chat.refresh_other_provider_models();
    assert_eq!(chat.other_provider_models_request_id, None);
    assert!(chat.other_provider_models.is_empty());
    assert!(chat.other_provider_models_fetched_at.is_some());
}

#[tokio::test]
async fn a_listing_under_way_is_not_started_twice() {
    let mut chat = chat_with("hibox", &[("openrouter", provider("openrouter"))]).await;
    let under_way = uuid::Uuid::new_v4();
    chat.other_provider_models_request_id = Some(under_way);
    chat.refresh_other_provider_models();
    assert_eq!(chat.other_provider_models_request_id, Some(under_way));
}

#[tokio::test]
async fn a_fresh_listing_is_reused_instead_of_asked_for_again() {
    let mut chat = chat_with("hibox", &[("openrouter", provider("openrouter"))]).await;
    chat.other_provider_models_fetched_at = Some(std::time::Instant::now());
    chat.refresh_other_provider_models();
    assert_eq!(chat.other_provider_models_request_id, None);
}

/// A widget whose only listable provider is one that refuses every connection.
async fn chat_with_unreachable_provider() -> ChatWidget {
    let mut unreachable = provider("offline");
    unreachable.base_url = Some("http://127.0.0.1:9/v1".to_string());
    let mut chat = chat_with("hibox", &[("offline", unreachable)]).await;
    chat.local_settings.tui.model_picker_providers = Some(vec!["offline".to_string()]);
    chat
}

#[tokio::test]
async fn a_provider_that_could_not_be_listed_is_asked_again_on_the_next_open() {
    let mut chat = chat_with_unreachable_provider().await;
    chat.other_provider_models = vec![entry("openrouter", &["model-a"]), failed("offline")];
    chat.other_provider_models_fetched_at = Some(std::time::Instant::now());
    chat.refresh_other_provider_models();
    assert!(chat.other_provider_models_request_id.is_some());
    // What is known stays on screen until the new answer is there.
    assert_eq!(chat.other_provider_models.len(), 2);
}

#[tokio::test]
async fn a_listing_older_than_five_minutes_is_asked_for_again() {
    let mut chat = chat_with_unreachable_provider().await;
    chat.other_provider_models = vec![entry("openrouter", &["model-a"])];
    chat.other_provider_models_fetched_at =
        std::time::Instant::now().checked_sub(std::time::Duration::from_secs(/*secs*/ 301));
    assert!(
        chat.other_provider_models_fetched_at.is_some(),
        "the machine has been up for less than five minutes"
    );
    chat.refresh_other_provider_models();
    assert!(chat.other_provider_models_request_id.is_some());
}

#[tokio::test]
async fn a_saved_provider_is_listed_at_once_and_older_answers_no_longer_count() {
    let mut chat = chat_with("hibox", &[]).await;
    chat.other_provider_models_fetched_at = Some(std::time::Instant::now());
    let asked_before = uuid::Uuid::new_v4();
    chat.other_provider_models_request_id = Some(asked_before);
    assert!(!listed(&chat).iter().any(|id| id == "openrouter"));

    let mut providers = chat.config.model_providers.clone();
    providers.insert("openrouter".to_string(), provider("openrouter"));
    chat.set_model_providers(providers);
    assert!(listed(&chat).iter().any(|id| id == "openrouter"));
    // Neither the cache nor a reply that was asked for without it may hide it.
    assert!(chat.other_provider_models_fetched_at.is_none());
    chat.on_other_provider_models_fetched(asked_before, vec![entry("alpha", &["x"])]);
    assert!(chat.other_provider_models_fetched_at.is_none());
}

// ------------------------------------------------------------------ the picker on screen

/// The models `Enter` asks to switch to, as `provider:model`.
fn enter_switches_to(
    chat: &mut ChatWidget,
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<AppEvent>,
) -> Vec<String> {
    while rx.try_recv().is_ok() {}
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    std::iter::from_fn(|| rx.try_recv().ok())
        .filter_map(|event| match event {
            AppEvent::ProviderSwitch { provider_id, model } => {
                Some(format!("{provider_id}:{}", model.unwrap_or_default()))
            }
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn a_list_that_arrives_while_typing_keeps_the_filter_and_the_selected_row() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let request = uuid::Uuid::new_v4();
    chat.other_provider_models = vec![entry("openrouter", &["zz-one", "zz-two", "zz-three"])];
    chat.other_provider_models_request_id = Some(request);
    chat.open_all_models_popup();
    type_text(&mut chat, "zz-");
    chat.handle_key_event(KeyEvent::from(KeyCode::Down));
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    let selected = ["zz-one", "zz-two", "zz-three"]
        .into_iter()
        .find(|model| {
            popup
                .lines()
                .any(|line| line.contains('›') && line.contains(model))
        })
        .expect("a row is selected");

    chat.on_other_provider_models_fetched(
        request,
        vec![
            entry("alpha", &["zz-zero", "other-model"]),
            entry("openrouter", &["zz-one", "zz-two", "zz-three"]),
        ],
    );
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    assert!(popup.contains("zz-zero"), "the new list is shown: {popup}");
    assert!(!popup.contains("other-model"), "still filtered: {popup}");
    assert_eq!(
        enter_switches_to(&mut chat, &mut rx),
        vec![format!("openrouter:{selected}")]
    );
}

#[tokio::test]
async fn a_list_reaches_a_picker_whose_filter_matches_nothing_yet() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let request = uuid::Uuid::new_v4();
    chat.other_provider_models = vec![entry("openrouter", &["model-a"])];
    chat.other_provider_models_request_id = Some(request);
    chat.open_all_models_popup();
    type_text(&mut chat, "zz-");
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    assert!(!popup.contains("model-a"), "{popup}");

    chat.on_other_provider_models_fetched(
        request,
        vec![entry("openrouter", &["model-a", "zz-late"])],
    );
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    assert!(popup.contains("zz-late"), "{popup}");
    assert!(!popup.contains("model-a"), "still filtered: {popup}");
    assert_eq!(
        enter_switches_to(&mut chat, &mut rx),
        vec!["openrouter:zz-late".to_string()]
    );
    assert!(
        chat.no_modal_or_popup_active(),
        "the list was refreshed in place, not opened a second time"
    );
}

#[tokio::test]
async fn rows_about_the_listing_itself_stay_while_filtering() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    let request = uuid::Uuid::new_v4();
    chat.other_provider_models_request_id = Some(request);
    chat.open_all_models_popup();
    type_text(&mut chat, "zz-");
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    assert!(popup.contains("Listing other providers…"), "{popup}");

    chat.on_other_provider_models_fetched(
        request,
        vec![entry("openrouter", &["zz-one"]), failed("offline")],
    );
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    assert!(!popup.contains("Listing other providers…"), "{popup}");
    assert!(popup.contains("zz-one"), "{popup}");
    assert!(popup.contains("offline unavailable"), "{popup}");
    assert!(popup.contains("connection refused"), "{popup}");
    // Such a row reports something; it is never the one Enter takes.
    assert_eq!(
        enter_switches_to(&mut chat, &mut rx),
        vec!["openrouter:zz-one".to_string()]
    );
}

fn type_text(chat: &mut ChatWidget, text: &str) {
    for c in text.chars() {
        chat.handle_key_event(KeyEvent::from(KeyCode::Char(c)));
    }
}

#[tokio::test]
async fn the_picker_filters_as_you_type_and_finds_another_providers_model() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.other_provider_models = vec![entry("openrouter", &["zz-remote-model"])];
    chat.other_provider_models_fetched_at = Some(std::time::Instant::now());
    chat.open_all_models_popup();
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    assert!(popup.contains("Type to filter models"), "{popup}");

    type_text(&mut chat, "zz-remote");
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    assert!(popup.contains("zz-remote-model"), "{popup}");
    assert!(popup.contains("openrouter"), "{popup}");
}

#[tokio::test]
async fn typing_a_providers_name_finds_its_models() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.other_provider_models = vec![
        entry("deepseek", &["chat-one"]),
        entry("zzprovider", &["first-model", "second-model"]),
    ];
    chat.other_provider_models_fetched_at = Some(std::time::Instant::now());
    chat.open_all_models_popup();
    type_text(&mut chat, "zzprovider");
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    assert!(popup.contains("first-model"), "{popup}");
    assert!(popup.contains("second-model"), "{popup}");
    assert!(!popup.contains("chat-one"), "{popup}");
}

#[tokio::test]
async fn choosing_another_providers_model_in_the_picker_asks_for_a_provider_switch() {
    let (mut chat, mut rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.other_provider_models = vec![entry("openrouter", &["zz-remote-model"])];
    chat.other_provider_models_fetched_at = Some(std::time::Instant::now());
    chat.open_all_models_popup();
    type_text(&mut chat, "zz-remote");
    while rx.try_recv().is_ok() {}
    chat.handle_key_event(KeyEvent::from(KeyCode::Enter));
    let switched = std::iter::from_fn(|| rx.try_recv().ok()).any(|event| {
        matches!(
            event,
            AppEvent::ProviderSwitch { ref provider_id, ref model }
                if provider_id == "openrouter" && model.as_deref() == Some("zz-remote-model")
        )
    });
    assert!(
        switched,
        "Enter on the row did not ask for a provider switch"
    );
    assert!(chat.no_modal_or_popup_active());
}

#[tokio::test]
async fn cached_models_of_other_providers_open_the_picker_while_the_own_catalog_loads() {
    let (mut chat, _rx, _op_rx) = make_chatwidget_manual(Some("gpt-5.5")).await;
    chat.thread_id = Some(ThreadId::new());
    Arc::make_mut(&mut chat.model_catalog).set_models(Vec::new());
    chat.other_provider_models = vec![entry("openrouter", &["zz-remote-model"])];
    chat.other_provider_models_fetched_at = Some(std::time::Instant::now());
    chat.open_model_popup();
    let popup = render_bottom_popup(&chat, /*width*/ 100);
    assert!(!popup.contains("Loading models"), "{popup}");
    assert!(popup.contains("zz-remote-model"), "{popup}");
}
