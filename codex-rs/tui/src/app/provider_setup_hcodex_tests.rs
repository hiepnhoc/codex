//! hcodex: what `/provider` writes to disk, and what a switch leaves behind when it fails.

use super::*;
use crate::app::tests::make_test_app_with_channels;
use crate::app::tests::test_thread_session;
use crate::app::tests::turn_started_notification;
use codex_protocol::ThreadId;
use color_eyre::eyre::Result;
use pretty_assertions::assert_eq;
use std::collections::BTreeMap;
use tempfile::TempDir;
use tempfile::tempdir;
use tokio::sync::mpsc::UnboundedReceiver;

const URL: &str = "https://openrouter.ai/api/v1";

fn draft_for(id: &str, base_url: &str, key: Option<&str>) -> ProviderSetupDraft {
    ProviderSetupDraft {
        id: id.to_string(),
        base_url: base_url.to_string(),
        api_key: key.map(str::to_string),
    }
}

/// A codex home with this config.toml.
fn home_with(config: &str) -> TempDir {
    let home = tempdir().expect("tempdir");
    std::fs::write(home.path().join("config.toml"), config).expect("seed config");
    home
}

/// Every file under `home` with its contents, to compare a home before and after.
fn files(home: &Path) -> BTreeMap<String, String> {
    fn walk(dir: &Path, root: &Path, files: &mut BTreeMap<String, String>) {
        for entry in std::fs::read_dir(dir).expect("read dir") {
            let path = entry.expect("dir entry").path();
            if path.is_dir() {
                walk(&path, root, files);
            } else {
                let name = path.strip_prefix(root).expect("below the home");
                files.insert(
                    name.to_string_lossy().replace('\\', "/"),
                    std::fs::read_to_string(&path).expect("text file"),
                );
            }
        }
    }
    let mut all = BTreeMap::new();
    walk(home, home, &mut all);
    all
}

/// Loads config.toml the way startup does and returns the provider.
fn load_provider(home: &Path, id: &str) -> ModelProviderInfo {
    let text = std::fs::read_to_string(home.join("config.toml")).expect("read config");
    let root: toml::Value = toml::from_str(&text).expect("valid TOML");
    let config = deserialize_config_toml_with_base(root, home)
        .unwrap_or_else(|err| panic!("hcodex could not start with this config: {err}\n{text}"));
    config.model_providers[id].clone()
}

fn token(home: &Path, id: &str) -> Option<String> {
    std::fs::read_to_string(provider_credential_path(home, id)).ok()
}

// ------------------------------------------------------------------ what is written

#[tokio::test]
async fn an_id_hcodex_already_uses_is_refused_before_anything_is_written() {
    for id in ["ollama", "lmstudio", "openai", "amazon-bedrock", "gcp"] {
        let home = home_with("model = \"m\"\n");
        let before = files(home.path());
        let error = persist_provider(home.path(), &draft_for(id, URL, Some("sk-1")), "m", true)
            .await
            .expect_err(id)
            .to_string();
        assert!(error.contains(&format!("`/provider use {id}`")), "{error}");
        assert_eq!(files(home.path()), before, "{id}");
    }

    let home = home_with("");
    let before = files(home.path());
    let error = persist_provider(
        home.path(),
        &draft_for("local-proxy", "http://127.0.0.1:1/v1", None),
        "m",
        false,
    )
    .await
    .expect_err("the built-in entry would win")
    .to_string();
    assert!(error.contains("HCODEX_PROXY_URL"), "{error}");
    assert_eq!(files(home.path()), before);
}

#[tokio::test]
async fn what_is_written_loads_again_with_and_without_a_key() {
    for config in [
        None,
        Some("model = \"m\"\n\n[model_providers.other]\nname = \"other\"\n"),
    ] {
        for key in [None, Some("sk-1")] {
            let home = tempdir().expect("tempdir");
            if let Some(config) = config {
                std::fs::write(home.path().join("config.toml"), config).expect("seed config");
            }
            let outcome = persist_provider(home.path(), &draft_for("router", URL, key), "m1", true)
                .await
                .expect("persist");
            let provider = load_provider(home.path(), "router");
            assert_eq!(provider.base_url.as_deref(), Some(URL));
            assert_eq!(provider.wire_api, WireApi::Responses);
            assert_eq!(provider.auth.is_some(), key.is_some());
            assert_eq!(token(home.path(), "router").as_deref(), key);
            let expected = if key.is_some() {
                KeyOutcome::Stored
            } else {
                KeyOutcome::NoKey
            };
            assert_eq!(outcome, expected);
        }
    }
}

/// hcodex refuses to start when one of these stands next to `auth`.
#[tokio::test]
async fn an_older_way_to_log_in_does_not_survive_next_to_the_key() {
    for old in [
        "requires_openai_auth = true",
        "env_key = \"ROUTER_KEY\"",
        "experimental_bearer_token = \"sk-old\"",
        "[model_providers.router.aws]\nregion = \"us-east-1\"",
    ] {
        let home = home_with(&format!(
            "[model_providers.router]\nname = \"router\"\nbase_url = \"{URL}\"\nwire_api = \"responses\"\n{old}\n"
        ));
        let outcome = persist_provider(
            home.path(),
            &draft_for("router", URL, Some("sk-new")),
            "m",
            false,
        )
        .await
        .expect(old);
        assert_eq!(outcome, KeyOutcome::Stored, "{old}");
        let provider = load_provider(home.path(), "router");
        assert!(provider.auth.is_some(), "{old}");
        assert!(!provider.requires_openai_auth, "{old}");
        assert!(provider.aws.is_none(), "{old}");
        assert!(provider.env_key.is_none(), "{old}");
        assert!(provider.experimental_bearer_token.is_none(), "{old}");
        assert_eq!(token(home.path(), "router").as_deref(), Some("sk-new"));
    }
}

#[tokio::test]
async fn a_result_hcodex_could_not_start_with_changes_nothing() {
    // The entry that breaks the file is not the one being added.
    let home = home_with(
        "[model_providers.ollama]\nname = \"mine\"\nbase_url = \"http://127.0.0.1:1/v1\"\n",
    );
    write_provider_credential(&provider_credential_path(home.path(), "router"), "sk-old")
        .expect("seed token");
    let before = files(home.path());
    let error = persist_provider(
        home.path(),
        &draft_for("router", URL, Some("sk-new")),
        "m",
        true,
    )
    .await
    .expect_err("config.toml does not load");
    let error = format!("{error:#}");
    assert!(error.contains("nothing was changed"), "{error}");
    assert!(error.contains("ollama"), "{error}");
    assert_eq!(files(home.path()), before);
}

#[tokio::test]
async fn a_profile_that_cannot_be_written_rolls_everything_back() {
    let home = home_with(&format!(
        "[model_providers.router]\nname = \"router\"\nbase_url = \"{URL}\"\n"
    ));
    std::fs::write(home.path().join("router.config.toml"), "not toml [").expect("seed profile");
    write_provider_credential(&provider_credential_path(home.path(), "router"), "sk-old")
        .expect("seed token");
    let before = files(home.path());
    persist_provider(
        home.path(),
        &draft_for("router", URL, Some("sk-new")),
        "m",
        true,
    )
    .await
    .expect_err("the profile is not valid TOML");
    assert_eq!(files(home.path()), before);
}

#[tokio::test]
async fn adding_an_id_again_without_a_key_keeps_the_key_of_the_same_url() {
    let home = home_with("");
    persist_provider(
        home.path(),
        &draft_for("router", URL, Some("sk-1")),
        "m",
        false,
    )
    .await
    .expect("first");
    let first = load_provider(home.path(), "router");

    let outcome = persist_provider(home.path(), &draft_for("router", URL, None), "m2", false)
        .await
        .expect("second");
    assert_eq!(outcome, KeyOutcome::Kept);
    assert!(outcome.note().contains("keeping the key"));
    assert_eq!(token(home.path(), "router").as_deref(), Some("sk-1"));
    assert_eq!(load_provider(home.path(), "router"), first);
}

#[tokio::test]
async fn a_key_from_the_environment_is_kept_too_and_a_trailing_slash_is_the_same_url() {
    let home = home_with(&format!(
        "[model_providers.router]\nname = \"router\"\nbase_url = \"{URL}/\"\nenv_key = \"ROUTER_KEY\"\nhttp_headers = {{ x-title = \"me\" }}\n"
    ));
    let outcome = persist_provider(home.path(), &draft_for("router", URL, None), "m", false)
        .await
        .expect("persist");
    assert_eq!(outcome, KeyOutcome::Kept);
    let provider = load_provider(home.path(), "router");
    assert_eq!(provider.env_key.as_deref(), Some("ROUTER_KEY"));
    assert!(provider.http_headers.is_some());
}

#[tokio::test]
async fn a_new_url_without_a_key_never_gets_the_old_key() {
    let other = "https://other.example.test/v1";
    let home = home_with("");
    persist_provider(
        home.path(),
        &draft_for("router", URL, Some("sk-1")),
        "m",
        false,
    )
    .await
    .expect("first");
    let outcome = persist_provider(home.path(), &draft_for("router", other, None), "m", false)
        .await
        .expect("second");
    assert_eq!(outcome, KeyOutcome::RemovedForNewUrl);
    assert!(outcome.note().contains("base URL changed"));
    assert!(outcome.note().contains("removed"));
    assert_eq!(token(home.path(), "router"), None);
    let provider = load_provider(home.path(), "router");
    assert_eq!(provider.base_url.as_deref(), Some(other));
    assert!(provider.auth.is_none());

    // A key can also stand in a header, in the query, or be sent to a separate catalog URL.
    let home = home_with(&format!(
        "[model_providers.router]\nname = \"router\"\nbase_url = \"{URL}\"\nhttp_headers = {{ authorization = \"Bearer sk-1\" }}\nenv_http_headers = {{ x-key = \"ROUTER_KEY\" }}\nquery_params = {{ key = \"sk-1\" }}\nmodel_catalog_url = \"{URL}/models\"\n"
    ));
    let outcome = persist_provider(home.path(), &draft_for("router", other, None), "m", false)
        .await
        .expect("persist");
    assert_eq!(outcome, KeyOutcome::RemovedForNewUrl);
    let provider = load_provider(home.path(), "router");
    assert!(provider.http_headers.is_none());
    assert!(provider.env_http_headers.is_none());
    assert!(provider.query_params.is_none());
    assert!(provider.model_catalog_url.is_none());
}

#[tokio::test]
async fn a_provider_that_never_had_a_key_says_so() {
    let home = home_with("");
    for url in [URL, URL, "https://other.example.test/v1"] {
        let outcome = persist_provider(home.path(), &draft_for("router", url, None), "m", false)
            .await
            .expect("persist");
        assert_eq!(outcome, KeyOutcome::NoKey, "{url}");
    }
}

#[test]
fn models_are_listed_with_the_stored_key_only_for_the_url_it_was_given_for() {
    let configured = ModelProviderInfo {
        name: "router".to_string(),
        base_url: Some(format!("{URL}/")),
        env_key: Some("ROUTER_KEY".to_string()),
        ..ModelProviderInfo::default()
    };
    let same = probe_info(&draft_for("router", URL, None), Some(&configured));
    assert_eq!(same.env_key.as_deref(), Some("ROUTER_KEY"));

    for (draft, configured) in [
        (
            draft_for("router", "https://other.example.test/v1", None),
            Some(&configured),
        ),
        (draft_for("router", URL, Some("sk-1")), Some(&configured)),
        (draft_for("router", URL, None), None),
    ] {
        let info = probe_info(&draft, configured);
        assert_eq!(info.env_key, None);
        assert_eq!(info.base_url.as_deref(), Some(draft.base_url.as_str()));
        assert_eq!(
            info.experimental_bearer_token.is_some(),
            draft.api_key.is_some()
        );
    }
}

// ------------------------------------------------------------------ switching

struct Fixture {
    app: Box<App>,
    events: UnboundedReceiver<AppEvent>,
    server: AppServerSession,
    tui: crate::tui::Tui,
    source: ThreadId,
}

fn provider_toml(id: &str, base_url: &str) -> String {
    format!(
        "[model_providers.{id}]\nname = \"{id}\"\nbase_url = \"{base_url}\"\nwire_api = \"responses\"\n"
    )
}

fn provider_info(id: &str, base_url: &str) -> ModelProviderInfo {
    draft_info(&draft_for(id, base_url, /*key*/ None))
}

/// An app that shows a thread, with a real embedded server behind it. With `with_history` the
/// thread has a rollout on disk, so it can be forked.
async fn fixture(config: &str, with_history: bool) -> Result<Fixture> {
    let (mut app, mut events, _ops) = make_test_app_with_channels().await;
    std::fs::write(app.config.codex_home.join("config.toml"), config)?;
    let source = if with_history {
        let id = app_test_support::create_fake_rollout(
            app.config.codex_home.as_path(),
            "2026-01-02T00-00-00",
            "2026-01-02T00:00:00Z",
            "original",
            Some(app.config.model_provider_id.as_str()),
            /*git_info*/ None,
        )
        .map_err(|err| color_eyre::eyre::eyre!("failed to create the rollout: {err}"))?;
        ThreadId::from_string(&id)?
    } else {
        ThreadId::new()
    };
    let server = Box::pin(crate::start_embedded_app_server_for_picker(&app.config)).await?;
    app.bind_test_backend(server.backend_id());
    let session = test_thread_session(source, app.config.cwd.to_path_buf());
    Box::pin(app.enqueue_primary_thread_session(session, vec![])).await?;
    while events.try_recv().is_ok() {}
    Ok(Fixture {
        app,
        events,
        server,
        tui: crate::tui::test_support::make_test_tui()?,
        source,
    })
}

impl Fixture {
    async fn switch(&mut self, id: &str, info: ModelProviderInfo, model: &str) {
        Box::pin(self.app.switch_provider_in_place(
            &mut self.tui,
            &mut self.server,
            id.to_string(),
            info,
            model.to_string(),
        ))
        .await;
    }

    async fn start_turn(&mut self) -> Result<()> {
        self.app
            .enqueue_thread_notification(
                self.source,
                turn_started_notification(self.source, "turn"),
            )
            .await?;
        Box::pin(self.app.drain_active_thread_events(&mut self.tui)).await?;
        assert!(self.app.chat_widget.is_user_turn_pending_or_running());
        Ok(())
    }

    /// Everything said in the chat since the last call.
    fn said(&mut self) -> String {
        fn collect(event: AppEvent, said: &mut String) {
            match event {
                AppEvent::InsertHistoryCell(cell) => {
                    for line in cell.display_lines(/*width*/ 600) {
                        said.push_str(&line.to_string());
                        said.push('\n');
                    }
                }
                AppEvent::ThreadViewEvent { event, .. }
                | AppEvent::BackendCompletion { event, .. } => collect(*event, said),
                _ => {}
            }
        }
        let mut said = String::new();
        while let Ok(event) = self.events.try_recv() {
            collect(event, &mut said);
        }
        said
    }

    /// The provider that `/new` would start with.
    fn launch_provider(&self) -> [Option<&str>; 3] {
        [
            self.app.harness_overrides.model_provider.as_deref(),
            self.app.harness_overrides.model.as_deref(),
            self.server.model_provider_override.as_deref(),
        ]
    }
}

#[tokio::test]
async fn a_switch_is_refused_while_a_turn_is_running_and_nothing_is_lost() -> Result<()> {
    let mut fixture = fixture("", /*with_history*/ true).await?;
    let info = provider_info("router", "http://127.0.0.1:9/v1");
    fixture
        .app
        .config
        .model_providers
        .insert("router".to_string(), info.clone());
    fixture.start_turn().await?;
    fixture
        .app
        .chat_widget
        .apply_external_edit("half a sentence".into());
    let source = fixture.source;

    // From the picker or after saving a provider.
    fixture.switch("router", info, "m1").await;
    let said = fixture.said();
    assert!(said.contains("a turn is running"), "{said}");
    assert!(said.contains("Esc"), "{said}");
    assert!(said.contains("`/provider use router m1`"), "{said}");

    // From `/provider use`, before the provider is asked for its models.
    for model in [None, Some("m1".to_string())] {
        Box::pin(fixture.app.handle_provider_switch(
            &mut fixture.tui,
            &mut fixture.server,
            "router".to_string(),
            model,
        ))
        .await;
        let said = fixture.said();
        assert!(said.contains("a turn is running"), "{said}");
        assert!(!said.contains("Listing models"), "{said}");
    }

    assert_eq!(fixture.app.chat_widget.thread_id(), Some(source));
    assert!(fixture.app.chat_widget.is_user_turn_pending_or_running());
    assert_eq!(
        fixture.app.chat_widget.composer_text_with_pending(),
        "half a sentence"
    );
    assert_eq!(fixture.launch_provider(), [None, None, None]);
    fixture.server.shutdown().await?;
    Ok(())
}

#[tokio::test]
async fn a_switch_that_fails_leaves_the_old_provider_for_new_chats() -> Result<()> {
    for with_history in [true, false] {
        // The server reads config.toml, which does not have this provider.
        let mut fixture = fixture("", with_history).await?;
        fixture.app.harness_overrides.model_provider = Some("chosen-at-launch".to_string());
        fixture.app.harness_overrides.model = Some("launch-model".to_string());
        fixture.server.model_provider_override = Some("chosen-at-launch".to_string());
        fixture
            .app
            .chat_widget
            .apply_external_edit("half a sentence".into());
        let source = fixture.source;
        let config_provider = fixture.app.config.model_provider_id.clone();

        fixture
            .switch(
                "ghost",
                provider_info("ghost", "http://127.0.0.1:9/v1"),
                "m1",
            )
            .await;
        let said = fixture.said();
        assert!(!said.contains("Now using"), "{said}");
        assert!(
            said.contains("Failed to switch to `ghost`")
                || said.contains("Did not switch to `ghost`"),
            "{said}"
        );
        assert_eq!(
            fixture.launch_provider(),
            [
                Some("chosen-at-launch"),
                Some("launch-model"),
                Some("chosen-at-launch")
            ],
            "with_history={with_history}"
        );
        assert_eq!(fixture.app.config.model_provider_id, config_provider);
        assert_eq!(fixture.app.chat_widget.thread_id(), Some(source));
        assert!(!fixture.app.chat_widget.fork_in_progress);
        assert_eq!(
            fixture.app.chat_widget.composer_text_with_pending(),
            "half a sentence"
        );
        fixture.server.shutdown().await?;
    }
    Ok(())
}

async fn gateway(models: &[&str]) -> wiremock::MockServer {
    let gateway = wiremock::MockServer::start().await;
    let data: Vec<_> = models
        .iter()
        .map(|id| serde_json::json!({ "id": id }))
        .collect();
    wiremock::Mock::given(wiremock::matchers::path("/v1/models"))
        .respond_with(
            wiremock::ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "object": "list", "data": data })),
        )
        .mount(&gateway)
        .await;
    gateway
}

#[tokio::test]
async fn a_switch_carries_the_typed_text_over_and_new_chats_follow_it() -> Result<()> {
    for with_history in [true, false] {
        let gateway = gateway(&["router-model"]).await;
        let url = format!("{}/v1", gateway.uri());
        let mut fixture = fixture(&provider_toml("router", &url), with_history).await?;
        fixture
            .app
            .chat_widget
            .apply_external_edit("half a sentence".into());
        let source = fixture.source;

        fixture
            .switch("router", provider_info("router", &url), "router-model")
            .await;
        let said = fixture.said();
        assert!(
            said.contains("Now using `router-model` via `router`"),
            "with_history={with_history}: {said}"
        );
        assert_ne!(fixture.app.chat_widget.thread_id(), Some(source));
        assert!(fixture.app.chat_widget.thread_id().is_some());
        assert_eq!(
            fixture.app.chat_widget.config_ref().model_provider_id,
            "router"
        );
        assert_eq!(fixture.app.chat_widget.current_model(), "router-model");
        assert_eq!(
            fixture.launch_provider(),
            [Some("router"), Some("router-model"), Some("router")]
        );
        assert_eq!(
            fixture.app.chat_widget.composer_text_with_pending(),
            "half a sentence",
            "with_history={with_history}"
        );
        fixture.server.shutdown().await?;
    }
    Ok(())
}

#[tokio::test]
async fn an_unknown_provider_is_named_together_with_the_known_ones() -> Result<()> {
    let mut fixture = fixture("", /*with_history*/ false).await?;
    Box::pin(fixture.app.handle_provider_switch(
        &mut fixture.tui,
        &mut fixture.server,
        "nope".to_string(),
        Some("m1".to_string()),
    ))
    .await;
    let said = fixture.said();
    assert!(said.contains("Unknown provider `nope`"), "{said}");
    assert!(said.contains("local-proxy"), "{said}");
    assert_eq!(fixture.launch_provider(), [None, None, None]);
    fixture.server.shutdown().await?;
    Ok(())
}

#[tokio::test]
async fn use_without_a_model_asks_the_provider_and_offers_its_list() -> Result<()> {
    let gateway = gateway(&["router-model-a", "router-model-b"]).await;
    let mut fixture = fixture("", /*with_history*/ false).await?;
    fixture.app.config.model_providers.insert(
        "router".to_string(),
        provider_info("router", &format!("{}/v1", gateway.uri())),
    );
    Box::pin(fixture.app.handle_provider_switch(
        &mut fixture.tui,
        &mut fixture.server,
        "router".to_string(),
        /*model*/ None,
    ))
    .await;
    let (provider_id, result) =
        tokio::time::timeout(std::time::Duration::from_secs(/*secs*/ 20), async {
            loop {
                if let AppEvent::ProviderSwitchModelsFetched {
                    provider_id,
                    result,
                } = fixture.events.recv().await.expect("open channel")
                {
                    return (provider_id, result);
                }
            }
        })
        .await?;
    fixture
        .app
        .handle_provider_switch_models_fetched(provider_id, result);
    let popup =
        crate::chatwidget::tests::render_bottom_popup(&fixture.app.chat_widget, /*width*/ 120);
    assert!(popup.contains("router-model-a"), "{popup}");
    assert!(popup.contains("router-model-b"), "{popup}");
    assert_eq!(fixture.launch_provider(), [None, None, None]);
    fixture.server.shutdown().await?;
    Ok(())
}

// ------------------------------------------------------------------ saving

#[tokio::test]
async fn saving_only_makes_the_provider_known_without_leaving_the_chat() -> Result<()> {
    let mut fixture = fixture("", /*with_history*/ false).await?;
    let source = fixture.source;
    assert!(
        !fixture
            .app
            .config
            .model_providers
            .contains_key("openrouter")
    );
    Box::pin(fixture.app.save_provider(
        &mut fixture.tui,
        &mut fixture.server,
        draft_for("openrouter", URL, Some("sk-1")),
        "m1".to_string(),
        /*make_default*/ false,
        /*use_now*/ false,
    ))
    .await;
    let said = fixture.said();
    assert!(said.contains("Saved provider `openrouter`"), "{said}");
    assert!(said.contains("`/provider use openrouter`"), "{said}");
    assert!(!said.contains("sk-1"), "{said}");
    assert!(
        fixture
            .app
            .config
            .model_providers
            .contains_key("openrouter")
    );
    assert!(
        fixture
            .app
            .chat_widget
            .other_listable_providers()
            .iter()
            .any(|(id, _)| id == "openrouter"),
        "the /model picker of this session lists it"
    );
    assert_eq!(fixture.app.chat_widget.thread_id(), Some(source));
    assert_eq!(fixture.launch_provider(), [None, None, None]);
    fixture.server.shutdown().await?;
    Ok(())
}

#[tokio::test]
async fn use_it_now_during_a_turn_saves_the_provider_and_keeps_the_turn() -> Result<()> {
    let mut fixture = fixture("", /*with_history*/ true).await?;
    let source = fixture.source;
    fixture.start_turn().await?;
    Box::pin(fixture.app.save_provider(
        &mut fixture.tui,
        &mut fixture.server,
        draft_for("openrouter", URL, /*key*/ None),
        "m1".to_string(),
        /*make_default*/ false,
        /*use_now*/ true,
    ))
    .await;
    let said = fixture.said();
    assert!(said.contains("Saved provider `openrouter`"), "{said}");
    assert!(said.contains("a turn is running"), "{said}");
    assert!(said.contains("`/provider use openrouter m1`"), "{said}");
    assert!(
        fixture
            .app
            .config
            .model_providers
            .contains_key("openrouter")
    );
    assert_eq!(fixture.app.chat_widget.thread_id(), Some(source));
    assert!(fixture.app.chat_widget.is_user_turn_pending_or_running());
    assert_eq!(fixture.launch_provider(), [None, None, None]);
    fixture.server.shutdown().await?;
    Ok(())
}
