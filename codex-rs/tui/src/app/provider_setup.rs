//! hcodex: `/provider` network + persistence on `App`.
//!
//! 1. `ProviderSetupSubmitted`: probe `GET {base_url}/models` with the draft
//!    credentials (same code path `/model` uses for OpenAI-compatible providers).
//! 2. `ProviderModelsFetched`: hand the list (or the failure) back to the widget.
//! 3. `ProviderSave`: write `[model_providers.<id>]` into config.toml, write the
//!    `<id>.config.toml` profile, optionally flip the top-level default.
//! 4. `ProviderSwitch`: continue the current conversation on another configured
//!    provider by forking the thread with the new provider/model (`thread/fork`
//!    carries the whole history). "Use it now" after setup goes through the
//!    same path, so switching providers no longer means a new session. It leaves
//!    the current thread, so it waits until no turn is running.

use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Context;
use codex_model_provider_info::ModelProviderInfo;
use codex_model_provider_info::WireApi;
use codex_utils_path::write_atomically;
use codex_utils_redacted_string::RedactedString;
use toml_edit::Array;
use toml_edit::Item as TomlItem;
use toml_edit::value;

use crate::app_event::AppEvent;
use crate::app_event::ProviderSetupDraft;
use crate::bottom_pane::provider_setup_view::normalize_base_url;
use crate::bottom_pane::provider_setup_view::provider_id_conflict;
use crate::legacy_core::config::deserialize_config_toml_with_base;
use crate::legacy_core::config::edit::ConfigEdit;
use crate::legacy_core::config::edit::ConfigEditsBuilder;

use super::App;
use super::session_lifecycle::ThreadAttachPresentation;
use crate::app_server_session::AppServerSession;
use crate::app_server_session::ForkGoalContinuation;

impl App {
    pub(super) fn probe_provider_models(&mut self, draft: ProviderSetupDraft) {
        self.chat_widget.add_info_message(
            format!("Checking {}/models …", draft.base_url),
            /*hint*/ None,
        );
        let app_event_tx = self.app_event_tx.clone();
        let http_client_factory = self.config.http_client_factory();
        let info = probe_info(&draft, self.config.model_providers.get(&draft.id));
        tokio::spawn(async move {
            let result = codex_model_provider::list_models_for_provider(info, http_client_factory)
                .await
                .map(|models| {
                    models
                        .into_iter()
                        .map(|model| model.slug)
                        .collect::<Vec<String>>()
                })
                .map_err(|err| err.to_string());
            app_event_tx.send(AppEvent::ProviderModelsFetched { draft, result });
        });
    }

    pub(super) fn handle_provider_models_fetched(
        &mut self,
        draft: ProviderSetupDraft,
        result: Result<Vec<String>, String>,
    ) {
        match result {
            Ok(models) if !models.is_empty() => {
                self.chat_widget.open_provider_model_picker(draft, models);
            }
            Ok(_) => {
                let note = format!("{}/models returned no models.", draft.base_url);
                self.chat_widget.open_provider_model_prompt(draft, note);
            }
            Err(err) => {
                let note = format!("Could not list {}/models: {err}", draft.base_url);
                self.chat_widget.open_provider_model_prompt(draft, note);
            }
        }
    }

    pub(super) async fn save_provider(
        &mut self,
        tui: &mut crate::tui::Tui,
        app_server: &mut AppServerSession,
        draft: ProviderSetupDraft,
        model: String,
        make_default: bool,
        use_now: bool,
    ) {
        let codex_home = self.config.codex_home.clone();
        let key = match persist_provider(&codex_home, &draft, &model, make_default).await {
            Ok(key) => key,
            Err(err) => {
                self.chat_widget
                    .add_error_message(format!("Failed to save provider `{}`: {err:#}", draft.id));
                return;
            }
        };
        self.adopt_saved_providers().await;
        let profile_path = codex_home.join(format!("{}.config.toml", draft.id));
        let saved = format!(
            "Saved provider `{}` ({}) with model `{model}`{}.",
            draft.id,
            draft.base_url,
            key.note()
        );
        if !use_now {
            let hint = if make_default {
                format!(
                    "It is now the default; new hcodex sessions use it. Profile: {}",
                    profile_path.display()
                )
            } else {
                format!(
                    "Use it here with `/provider use {id}` or in a new session with `hcodex -p {id}`. Profile: {}",
                    profile_path.display(),
                    id = draft.id
                )
            };
            self.chat_widget.add_info_message(saved, Some(hint));
            return;
        }
        self.chat_widget
            .add_info_message(saved, Some(format!("Profile: {}", profile_path.display())));
        let info = self
            .config
            .model_providers
            .get(&draft.id)
            .cloned()
            .unwrap_or_else(|| draft_info(&draft));
        self.switch_provider_in_place(tui, app_server, draft.id, info, model)
            .await;
    }

    /// Makes the provider that was just written known to this session. `/provider use` looks it
    /// up in the app's config and the `/model` picker in the widget's own copy.
    async fn adopt_saved_providers(&mut self) {
        self.refresh_in_memory_config_from_disk_best_effort("saving a provider")
            .await;
        let providers = self.config.model_providers.clone();
        self.chat_widget.set_model_providers(providers);
    }

    /// `/provider use <id> [model]`: validate the provider, pick a model if
    /// none was given, then fork this conversation onto it.
    pub(super) async fn handle_provider_switch(
        &mut self,
        tui: &mut crate::tui::Tui,
        app_server: &mut AppServerSession,
        provider_id: String,
        model: Option<String>,
    ) {
        let Some(info) = self.config.model_providers.get(&provider_id).cloned() else {
            let mut known: Vec<&String> = self.config.model_providers.keys().collect();
            known.sort();
            let known = known
                .iter()
                .map(|id| id.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            self.chat_widget.add_error_message(format!(
                "Unknown provider `{provider_id}`. Configured providers: {known}. Add one with /provider <id> <base_url>."
            ));
            return;
        };
        if self.refuse_switch_while_turn_runs(&provider_id, model.as_deref()) {
            return;
        }
        let Some(model) = model else {
            self.chat_widget.add_info_message(
                format!("Listing models from `{provider_id}` …"),
                /*hint*/ None,
            );
            let app_event_tx = self.app_event_tx.clone();
            let http_client_factory = self.config.http_client_factory();
            tokio::spawn(async move {
                let result =
                    codex_model_provider::list_models_for_provider(info, http_client_factory)
                        .await
                        .map(|models| models.into_iter().map(|m| m.slug).collect::<Vec<_>>())
                        .map_err(|err| err.to_string());
                app_event_tx.send(AppEvent::ProviderSwitchModelsFetched {
                    provider_id,
                    result,
                });
            });
            return;
        };
        self.switch_provider_in_place(tui, app_server, provider_id, info, model)
            .await;
    }

    pub(super) fn handle_provider_switch_models_fetched(
        &mut self,
        provider_id: String,
        result: Result<Vec<String>, String>,
    ) {
        match result {
            Ok(models) if !models.is_empty() => {
                self.chat_widget
                    .open_provider_switch_model_picker(provider_id, models);
            }
            Ok(_) => self.chat_widget.add_error_message(format!(
                "`{provider_id}` returned no models; pass one explicitly: /provider use {provider_id} <model>"
            )),
            Err(err) => self.chat_widget.add_error_message(format!(
                "Could not list models from `{provider_id}`: {err}. Pass one explicitly: /provider use {provider_id} <model>"
            )),
        }
    }

    /// A switch moves the conversation to another thread, which would leave a running turn and
    /// everything queued behind it. Says so and returns `true` when there is one.
    fn refuse_switch_while_turn_runs(&mut self, provider_id: &str, model: Option<&str>) -> bool {
        if !self.chat_widget.is_user_turn_pending_or_running() {
            return false;
        }
        let model = model.map(|model| format!(" {model}")).unwrap_or_default();
        self.chat_widget.add_error_message(format!(
            "Did not switch to `{provider_id}`: a turn is running, and the switch would leave it behind. Press Esc to stop it or wait until it ends, then run `/provider use {provider_id}{model}`."
        ));
        true
    }

    /// Forks the current thread with a new provider/model so the conversation
    /// continues there (same history, new thread id). Without a thread yet,
    /// a fresh one is started on the provider instead. Later `/new` threads in
    /// this process keep the provider too, but only once the switch succeeded.
    pub(super) async fn switch_provider_in_place(
        &mut self,
        tui: &mut crate::tui::Tui,
        app_server: &mut AppServerSession,
        provider_id: String,
        info: ModelProviderInfo,
        model: String,
    ) {
        if self.refuse_switch_while_turn_runs(&provider_id, Some(&model)) {
            return;
        }
        let Some(thread_id) = self.chat_widget.thread_id() else {
            self.start_fresh_on_provider(
                tui,
                app_server,
                &provider_id,
                &info,
                &model,
                /*note*/ "",
            )
            .await;
            return;
        };
        if self
            .threads
            .pending_server_profiles
            .contains_key(&thread_id)
        {
            self.chat_widget.add_error_message(
                "Wait for permissions to update before switching provider.".into(),
            );
            return;
        }
        self.chat_widget.fork_in_progress = true;
        let screen_size = tui.terminal.last_known_screen_size;
        if let Err(err) = self.handle_draw_pre_render(tui, screen_size) {
            tracing::warn!(%err, "pre-render before provider switch failed");
        }
        self.chat_widget.pre_draw_tick();
        if let Err(err) = self.render_chat_widget_frame(tui, screen_size) {
            tracing::warn!(%err, "render before provider switch failed");
        }

        let mut fork_config = self.config.clone();
        fork_config.daybreak_enabled = self.chat_widget.daybreak_enabled;
        fork_config.model_provider_id = provider_id.clone();
        let provider_info = info.clone();
        fork_config.model_provider = info;
        fork_config.model = Some(model.clone());
        // The new model picks its own default effort; `/model` can adjust it.
        fork_config.model_reasoning_effort = None;
        let selected_profile = self.selected_server_profile(thread_id);
        let fork = app_server
            .fork_thread_at(
                &self.local_settings,
                fork_config.clone(),
                self.chat_widget.fork_parent_permissions().as_ref(),
                thread_id,
                /*last_turn_id*/ None,
                /*before_turn_id*/ None,
                ForkGoalContinuation::StartIfIdle,
                selected_profile.as_ref(),
            )
            .await;
        match self.accept_primary_session(app_server, fork).await {
            Ok(forked) => {
                let destination = app_server.backend_id().thread(forked.session.thread_id);
                self.detach_current_thread_for_navigation(app_server, Some(destination))
                    .await;
                let previous_config = std::mem::replace(&mut self.config, fork_config);
                let previous_catalog = Arc::clone(&self.model_catalog);
                // The replacement widget takes its `/model` catalog from
                // `self.model_catalog`, which bootstrap loaded for the startup
                // provider; reload it for the provider we just switched to so the
                // picker does not show the old provider's models under the new id.
                self.refresh_model_catalog_for_provider(&provider_id, &provider_info)
                    .await;
                let input = self.chat_widget.capture_thread_input_state();
                let attached = self
                    .replace_chat_widget_with_app_server_thread(
                        tui,
                        forked,
                        ThreadAttachPresentation::SessionLineage,
                        /*initial_user_message*/ None,
                    )
                    .await;
                if attached.is_err() && self.chat_widget.thread_id() == Some(thread_id) {
                    // Still on the old thread, so the old provider stays in effect.
                    self.config = previous_config;
                    self.model_catalog = previous_catalog;
                } else {
                    self.replace_launch_provider(
                        app_server,
                        LaunchProvider::for_switch(&provider_id, &model),
                    );
                    self.carry_input_to_switched_chat(input);
                }
                match attached {
                    Ok(()) => {
                        if selected_profile.is_some() {
                            self.adopt_inherited_server_selection();
                        }
                        // Belt and braces: the widget must carry the reloaded catalog.
                        let catalog = Arc::clone(&self.model_catalog);
                        self.chat_widget.set_model_catalog(catalog);
                        self.chat_widget.add_info_message(
                            format!("Now using `{model}` via `{provider_id}`; the conversation continues with its full history."),
                            /*hint*/ None,
                        );
                    }
                    Err(err) => {
                        self.chat_widget.add_error_message(format!(
                            "Failed to attach after provider switch: {err}"
                        ));
                    }
                }
            }
            // A thread that has not had a turn yet has no rollout to fork, so there
            // is no history to carry over: start fresh on the new provider instead.
            Err(err) if err.to_string().contains("no rollout found") => {
                self.chat_widget.fork_in_progress = false;
                self.start_fresh_on_provider(
                    tui,
                    app_server,
                    &provider_id,
                    &provider_info,
                    &model,
                    " (new chat: the previous one had no messages to carry over)",
                )
                .await;
            }
            Err(err) => {
                self.chat_widget
                    .add_error_message(format!("Failed to switch to `{provider_id}`: {err}"));
            }
        }
        // The replacement widget inherits `fork_in_progress`; clear it so the
        // composer accepts input again (mirrors the upstream /fork handler).
        self.chat_widget.fork_in_progress = false;
        self.chat_widget.maybe_send_next_queued_input();
        tui.frame_requester().schedule_frame();
    }

    /// Opens a chat without history on the provider. `start_fresh_session` reads the launch
    /// overrides and shows its own errors, but it does not tell whether a chat was opened; the
    /// thread id does.
    async fn start_fresh_on_provider(
        &mut self,
        tui: &mut crate::tui::Tui,
        app_server: &mut AppServerSession,
        provider_id: &str,
        provider_info: &ModelProviderInfo,
        model: &str,
        note: &str,
    ) {
        let previous_thread = self.chat_widget.thread_id();
        let previous = self
            .replace_launch_provider(app_server, LaunchProvider::for_switch(provider_id, model));
        let input = self.chat_widget.capture_thread_input_state();
        self.start_fresh_session(
            tui,
            app_server,
            super::session_lifecycle::FreshSessionStart::PreserveCurrentView(None),
            /*initial_user_message*/ None,
            /*new_thread_name*/ None,
        )
        .await;
        let thread = self.chat_widget.thread_id();
        if thread.is_none() || thread == previous_thread {
            self.replace_launch_provider(app_server, previous);
            self.chat_widget
                .add_error_message(format!("Did not switch to `{provider_id}`."));
            return;
        }
        self.carry_input_to_switched_chat(input);
        self.refresh_model_catalog_for_provider(provider_id, provider_info)
            .await;
        let catalog = Arc::clone(&self.model_catalog);
        self.chat_widget.set_model_catalog(catalog);
        self.chat_widget.add_info_message(
            format!("Now using `{model}` via `{provider_id}`{note}."),
            /*hint*/ None,
        );
    }

    /// Moves what was typed or queued in the old chat to the one that took its place.
    fn carry_input_to_switched_chat(&mut self, input: Option<crate::chatwidget::ThreadInputState>) {
        let input = input.map(|mut input| {
            // An error of the old provider says nothing about the new one.
            input.provider_error = None;
            input
        });
        self.chat_widget
            .restore_reconnected_input(input, /*confirmed_message_ids*/ &[]);
    }

    /// Sets the provider that later chats of this process start with; returns the previous one.
    fn replace_launch_provider(
        &mut self,
        app_server: &mut AppServerSession,
        next: LaunchProvider,
    ) -> LaunchProvider {
        LaunchProvider {
            provider: std::mem::replace(&mut self.harness_overrides.model_provider, next.provider),
            model: std::mem::replace(&mut self.harness_overrides.model, next.model),
            server_provider: std::mem::replace(
                &mut app_server.model_provider_override,
                next.server_provider,
            ),
        }
    }
}

/// The three overrides that pin a provider for the chats this process starts.
struct LaunchProvider {
    provider: Option<String>,
    model: Option<String>,
    server_provider: Option<String>,
}

impl LaunchProvider {
    fn for_switch(provider_id: &str, model: &str) -> Self {
        Self {
            provider: Some(provider_id.to_string()),
            model: Some(model.to_string()),
            server_provider: Some(provider_id.to_string()),
        }
    }
}

impl App {
    /// hcodex: rebuild the shared model catalog from `{base_url}/models` of
    /// `provider_info` (same listing the merged picker uses). Keeps the previous
    /// catalog when the provider cannot be listed, and says so.
    pub(super) async fn refresh_model_catalog_for_provider(
        &mut self,
        provider_id: &str,
        provider_info: &codex_model_provider_info::ModelProviderInfo,
    ) {
        let http_client_factory = self.config.http_client_factory();
        let listed = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            codex_model_provider::list_models_for_provider(
                provider_info.clone(),
                http_client_factory,
            ),
        )
        .await;
        let outcome = match listed {
            Ok(Ok(models)) if !models.is_empty() => {
                let presets: Vec<codex_protocol::openai_models::ModelPreset> =
                    models.into_iter().map(Into::into).collect();
                tracing::info!(
                    provider_id,
                    count = presets.len(),
                    first = presets.first().map(|p| p.model.as_str()),
                    "hcodex: model catalog reloaded for provider switch"
                );
                // Upstream keys the catalog by provider and ties it to a backend; keep
                // both and only swap the list. An unscoped catalog stays unscoped.
                let mut catalog = (*self.model_catalog).clone();
                if catalog.provider().is_some() {
                    catalog.select_provider(provider_id.to_string());
                }
                catalog.set_models(presets);
                self.model_catalog = Arc::new(catalog);
                return;
            }
            Ok(Ok(_)) => "returned no models".to_string(),
            Ok(Err(err)) => err.to_string(),
            Err(_) => "timed out after 10s".to_string(),
        };
        self.chat_widget.add_info_message(
            format!(
                "Could not load the model list of `{provider_id}` ({outcome}); `/model` keeps the previous provider's list."
            ),
            /*hint*/ None,
        );
    }
}

fn draft_info(draft: &ProviderSetupDraft) -> ModelProviderInfo {
    ModelProviderInfo {
        name: draft.id.clone(),
        base_url: Some(draft.base_url.clone()),
        experimental_bearer_token: draft.api_key.clone().map(RedactedString::from),
        wire_api: WireApi::Responses,
        ..ModelProviderInfo::default()
    }
}

/// What to list the models with. Without a typed key, an id already configured for this URL is
/// asked with the key it has, because saving keeps that key.
fn probe_info(
    draft: &ProviderSetupDraft,
    configured: Option<&ModelProviderInfo>,
) -> ModelProviderInfo {
    match configured {
        Some(info)
            if draft.api_key.is_none()
                && is_same_base_url(info.base_url.as_deref(), &draft.base_url) =>
        {
            info.clone()
        }
        _ => draft_info(draft),
    }
}

fn is_same_base_url(configured: Option<&str>, base_url: &str) -> bool {
    let configured = configured.and_then(normalize_base_url);
    configured.is_some() && configured == normalize_base_url(base_url)
}

/// What saving a provider did with its key, for the message that follows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum KeyOutcome {
    /// The typed key was written to the credential file.
    Stored,
    /// No key was typed; the entry was already there for this URL and keeps its key.
    Kept,
    /// No key was typed and the URL changed: the old key must not go to another host.
    RemovedForNewUrl,
    NoKey,
}

impl KeyOutcome {
    fn note(self) -> &'static str {
        match self {
            Self::Stored => ", key stored in an owner-only credential file",
            Self::Kept => ", keeping the key it already had",
            Self::RemovedForNewUrl => {
                ". The base URL changed, so the key and headers for the old one were removed; run /provider again to enter a key for the new one"
            }
            Self::NoKey => ", no key",
        }
    }
}

/// Settings of a provider entry that say how to log in to it. They exclude one another, so all
/// of them go before a new key is written.
const AUTH_KEYS: [&str; 6] = [
    "env_key",
    "experimental_bearer_token",
    "auth",
    "gateway_oauth",
    "requires_openai_auth",
    "aws",
];

/// Settings that belong to one host: they can hold a key, or name another place that gets it.
const HOST_KEYS: [&str; 6] = [
    "env_key_instructions",
    "http_headers",
    "env_http_headers",
    "query_params",
    "model_catalog_url",
    "usage_url",
];

/// Write the provider table + profile. Kept free of `App` so it is unit-testable.
pub(crate) async fn persist_provider(
    codex_home: &Path,
    draft: &ProviderSetupDraft,
    model: &str,
    make_default: bool,
) -> anyhow::Result<KeyOutcome> {
    if let Some(conflict) = provider_id_conflict(&draft.id) {
        anyhow::bail!(conflict);
    }
    let config_path = codex_home.join("config.toml");
    let profile_path = codex_home.join(format!("{}.config.toml", draft.id));
    let credential_path = provider_credential_path(codex_home, &draft.id);
    let config = read_optional_file(&config_path)?;
    let credential = read_optional_file(&credential_path)?;

    let entry = configured_entry(config.as_deref(), &draft.id)?;
    let same_url = entry.as_ref().is_some_and(|entry| {
        is_same_base_url(
            entry.get("base_url").and_then(toml::Value::as_str),
            &draft.base_url,
        )
    });
    let key = key_outcome(draft, entry.as_ref(), same_url, credential.is_some());
    let edits = provider_edits(draft, model, make_default, key, same_url)?;
    check_config_loads(codex_home, config.as_deref(), &edits).await?;

    let snapshots = [
        (&config_path, config),
        (&profile_path, read_optional_file(&profile_path)?),
        (&credential_path, credential),
    ];
    let credential_result = match (key, draft.api_key.as_deref()) {
        (_, Some(typed)) => write_provider_credential(&credential_path, typed),
        (KeyOutcome::Kept, None) => Ok(()),
        (_, None) => remove_file_if_exists(&credential_path),
    };

    if let Err(error) = credential_result {
        rollback_provider_files(&snapshots);
        return Err(error.into());
    }

    if let Err(error) = write_provider_config(codex_home, draft, model, edits).await {
        rollback_provider_files(&snapshots);
        return Err(error);
    }
    Ok(key)
}

fn rollback_provider_files(snapshots: &[(&PathBuf, Option<String>)]) {
    for (path, contents) in snapshots {
        if let Err(error) = restore_optional_file(path, contents.as_deref()) {
            tracing::error!(
                path = %path.display(),
                error = %error,
                "failed to roll back provider persistence"
            );
        }
    }
}

/// The `[model_providers.<id>]` table as it stands on disk.
fn configured_entry(config: Option<&str>, id: &str) -> anyhow::Result<Option<toml::Table>> {
    let Some(config) = config else {
        return Ok(None);
    };
    let root: toml::Table = toml::from_str(config).context("config.toml is not valid TOML")?;
    Ok(root
        .get("model_providers")
        .and_then(|providers| providers.get(id))
        .and_then(toml::Value::as_table)
        .cloned())
}

fn key_outcome(
    draft: &ProviderSetupDraft,
    entry: Option<&toml::Table>,
    same_url: bool,
    has_credential_file: bool,
) -> KeyOutcome {
    if draft.api_key.is_some() {
        return KeyOutcome::Stored;
    }
    let Some(entry) = entry else {
        return KeyOutcome::NoKey;
    };
    let has_any = |keys: &[&str]| {
        keys.iter().any(|key| {
            entry
                .get(*key)
                .is_some_and(|value| value.as_bool() != Some(false))
        })
    };
    if same_url && has_any(&AUTH_KEYS) {
        KeyOutcome::Kept
    } else if !same_url && (has_credential_file || has_any(&AUTH_KEYS) || has_any(&HOST_KEYS)) {
        KeyOutcome::RemovedForNewUrl
    } else {
        KeyOutcome::NoKey
    }
}

/// The changes to config.toml.
fn provider_edits(
    draft: &ProviderSetupDraft,
    model: &str,
    make_default: bool,
    key: KeyOutcome,
    same_url: bool,
) -> anyhow::Result<Vec<ConfigEdit>> {
    let seg = |key: &str| {
        vec![
            "model_providers".to_string(),
            draft.id.clone(),
            key.to_string(),
        ]
    };
    let auth_seg = |key: &str| {
        vec![
            "model_providers".to_string(),
            draft.id.clone(),
            "auth".to_string(),
            key.to_string(),
        ]
    };
    let mut edits = vec![
        ConfigEdit::SetPath {
            segments: seg("name"),
            value: value(draft.id.clone()),
        },
        ConfigEdit::SetPath {
            segments: seg("base_url"),
            value: value(draft.base_url.clone()),
        },
        ConfigEdit::SetPath {
            segments: seg("wire_api"),
            value: value("responses"),
        },
    ];
    if key != KeyOutcome::Kept {
        edits.extend(
            AUTH_KEYS
                .iter()
                .map(|key| ConfigEdit::ClearPath { segments: seg(key) }),
        );
    }
    if !same_url {
        edits.extend(
            HOST_KEYS
                .iter()
                .map(|key| ConfigEdit::ClearPath { segments: seg(key) }),
        );
    }
    if draft.api_key.is_some() {
        let credential_reader = std::env::current_exe()?;
        let args = ["provider-credential".to_string(), draft.id.clone()]
            .into_iter()
            .collect::<Array>();
        edits.extend([
            ConfigEdit::SetPath {
                segments: auth_seg("command"),
                value: value(credential_reader.to_string_lossy().to_string()),
            },
            ConfigEdit::SetPath {
                segments: auth_seg("args"),
                value: TomlItem::Value(args.into()),
            },
        ]);
    }
    if make_default {
        edits.push(ConfigEdit::SetPath {
            segments: vec!["model_provider".to_string()],
            value: value(draft.id.clone()),
        });
        edits.push(ConfigEdit::SetPath {
            segments: vec!["model".to_string()],
            value: value(model.to_string()),
        });
    }
    Ok(edits)
}

/// Applies the edits to a copy and loads it the way startup does. A combination hcodex cannot
/// start with must never reach config.toml, because then hcodex cannot be used to undo it.
async fn check_config_loads(
    codex_home: &Path,
    config: Option<&str>,
    edits: &[ConfigEdit],
) -> anyhow::Result<()> {
    let stage = tempfile::Builder::new()
        .prefix(".provider-check-")
        .tempdir_in(codex_home)?;
    let staged = stage.path().join("config.toml");
    if let Some(config) = config {
        std::fs::write(&staged, config)?;
    }
    ConfigEditsBuilder::new(stage.path())
        .with_edits(edits.to_vec())
        .apply()
        .await?;
    let root: toml::Value = toml::from_str(&std::fs::read_to_string(&staged)?)?;
    deserialize_config_toml_with_base(root, codex_home)
        .context("config.toml would not load with this provider, so nothing was changed")?;
    Ok(())
}

async fn write_provider_config(
    codex_home: &Path,
    draft: &ProviderSetupDraft,
    model: &str,
    edits: Vec<ConfigEdit>,
) -> anyhow::Result<()> {
    ConfigEditsBuilder::new(codex_home)
        .with_edits(edits)
        .apply()
        .await?;

    // Profile file (`hcodex -p <id>`): merge into an existing one rather than
    // clobbering user edits.
    let profile_path = codex_home.join(format!("{}.config.toml", draft.id));
    ConfigEditsBuilder::for_config_path(&profile_path)
        .with_edits([
            ConfigEdit::SetPath {
                segments: vec!["model_provider".to_string()],
                value: value(draft.id.clone()),
            },
            ConfigEdit::SetPath {
                segments: vec!["model".to_string()],
                value: value(model.to_string()),
            },
        ])
        .apply()
        .await?;
    Ok(())
}

const PROVIDER_CREDENTIALS_DIR: &str = "provider-credentials";

fn provider_credential_path(codex_home: &Path, provider_id: &str) -> PathBuf {
    codex_home
        .join(PROVIDER_CREDENTIALS_DIR)
        .join(format!("{provider_id}.token"))
}

fn read_optional_file(path: &Path) -> std::io::Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(contents) => Ok(Some(contents)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn remove_file_if_exists(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn restore_optional_file(path: &Path, contents: Option<&str>) -> std::io::Result<()> {
    match contents {
        Some(contents) => write_atomically(path, contents),
        None => remove_file_if_exists(path),
    }
}

fn write_provider_credential(path: &Path, key: &str) -> std::io::Result<()> {
    write_atomically(path, key)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "provider_setup_hcodex_tests.rs"]
mod hcodex_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use tempfile::tempdir;

    fn draft(key: Option<&str>) -> ProviderSetupDraft {
        ProviderSetupDraft {
            id: "openrouter".to_string(),
            base_url: "https://openrouter.ai/api/v1".to_string(),
            api_key: key.map(str::to_string),
        }
    }

    #[test]
    fn the_api_key_of_a_provider_draft_never_shows_up_in_debug_output() {
        let with_key = format!("{:?}", draft(Some("sk-very-secret-123")));
        assert!(!with_key.contains("sk-very-secret-123"), "{with_key}");
        assert!(with_key.contains("<redacted>"), "{with_key}");
        assert!(with_key.contains("openrouter"), "{with_key}");
        assert!(
            with_key.contains("https://openrouter.ai/api/v1"),
            "{with_key}"
        );

        let without_key = format!("{:#?}", draft(None));
        assert!(without_key.contains("api_key: None"), "{without_key}");
        assert!(!without_key.contains("<redacted>"), "{without_key}");
    }

    #[tokio::test]
    async fn writes_provider_table_and_profile() {
        let home = tempdir().expect("tempdir");
        std::fs::write(
            home.path().join("config.toml"),
            "model = \"claude-sonnet-5\"\n\n[model_providers.openrouter]\nname = \"old\"\nenv_key = \"OPENROUTER_API_KEY\"\n",
        )
        .expect("seed config");

        persist_provider(
            home.path(),
            &draft(Some("sk-or-test")),
            "anthropic/claude-fable-5.1",
            false,
        )
        .await
        .expect("persist");

        let config = std::fs::read_to_string(home.path().join("config.toml")).expect("read");
        assert!(
            config.contains("model = \"claude-sonnet-5\""),
            "default untouched: {config}"
        );
        assert!(config.contains("[model_providers.openrouter]"));
        assert!(config.contains("base_url = \"https://openrouter.ai/api/v1\""));
        assert!(config.contains("wire_api = \"responses\""));
        assert!(!config.contains("sk-or-test"));
        assert!(!config.contains("experimental_bearer_token"));
        assert!(config.contains("[model_providers.openrouter.auth]"));
        assert!(config.contains("command = "));
        assert!(config.contains("provider-credential"));
        toml::from_str::<toml::Value>(&config).expect("generated config should parse");
        assert!(
            !config.contains("env_key"),
            "stale env_key must be removed: {config}"
        );
        assert!(!config.contains("model_provider = \"openrouter\""));

        let credential_path = provider_credential_path(home.path(), "openrouter");
        assert_eq!(
            std::fs::read_to_string(&credential_path).expect("credential file"),
            "sk-or-test"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&credential_path)
                    .expect("credential metadata")
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }

        let profile = std::fs::read_to_string(home.path().join("openrouter.config.toml"))
            .expect("profile written");
        assert_eq!(
            profile.trim(),
            "model_provider = \"openrouter\"\nmodel = \"anthropic/claude-fable-5.1\""
        );
    }

    #[tokio::test]
    async fn make_default_sets_top_level_keys_and_keeps_profile_extras() {
        let home = tempdir().expect("tempdir");
        std::fs::write(home.path().join("config.toml"), "").expect("seed config");
        std::fs::write(
            home.path().join("openrouter.config.toml"),
            "model_reasoning_effort = \"low\"\n",
        )
        .expect("seed profile");

        persist_provider(home.path(), &draft(None), "google/gemini-3.8-pro", true)
            .await
            .expect("persist");

        let config = std::fs::read_to_string(home.path().join("config.toml")).expect("read");
        assert!(config.contains("model_provider = \"openrouter\""));
        assert!(config.contains("model = \"google/gemini-3.8-pro\""));
        assert!(!config.contains("experimental_bearer_token"));
        assert!(!config.contains("[model_providers.openrouter.auth]"));

        let profile =
            std::fs::read_to_string(home.path().join("openrouter.config.toml")).expect("profile");
        assert!(
            profile.contains("model_reasoning_effort = \"low\""),
            "{profile}"
        );
        assert!(profile.contains("model_provider = \"openrouter\""));
        assert!(profile.contains("model = \"google/gemini-3.8-pro\""));
    }
}
