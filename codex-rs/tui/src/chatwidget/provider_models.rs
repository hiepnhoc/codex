//! hcodex: merged `/model` picker across every configured provider.
//!
//! Providers stay configured separately (`[model_providers.<id>]`); only the
//! picker is merged. Picking a model of another provider forks the thread onto
//! that provider with the whole history (see `app::provider_setup`).

use super::*;
use crate::app_event::OtherProviderModels;
use crate::model_catalog::ModelCatalog;
use codex_model_provider_info::ModelProviderInfo;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;

const OTHER_PROVIDER_MODELS_TTL: Duration = Duration::from_secs(300);
const OTHER_PROVIDER_LIST_TIMEOUT: Duration = Duration::from_secs(3);

impl ChatWidget {
    /// hcodex: swap the `/model` catalog (after an in-place provider switch).
    pub(crate) fn set_model_catalog(&mut self, catalog: Arc<ModelCatalog>) {
        self.model_catalog = catalog;
    }

    /// hcodex: take over the configured providers after one was saved, so the `/model` picker
    /// lists the new one without a restart. A listing under way was asked for with the old set.
    pub(crate) fn set_model_providers(&mut self, providers: HashMap<String, ModelProviderInfo>) {
        self.config.model_providers = providers;
        self.other_provider_models_fetched_at = None;
        self.other_provider_models_request_id = None;
    }

    /// Providers other than the active one whose `/models` can be listed
    /// without an OpenAI/AWS login. `[tui] model_picker_providers` whitelists
    /// ids; unset means every provider except the upstream built-ins.
    /// `capabilities.list_models = false` opts a provider out either way.
    pub(crate) fn other_listable_providers(&self) -> Vec<(String, ModelProviderInfo)> {
        let current = self.config.model_provider_id.as_str();
        let whitelist = self.local_settings.tui.model_picker_providers.as_ref();
        let upstream_built_ins: Vec<String> =
            codex_model_provider_info::built_in_model_providers(/*openai_base_url*/ None)
                .into_keys()
                .filter(|id| id != codex_model_provider_info::LOCAL_PROXY_PROVIDER_ID)
                .collect();
        let mut providers: Vec<(String, ModelProviderInfo)> = self
            .config
            .model_providers
            .iter()
            .filter(|(id, info)| {
                let wanted = match whitelist {
                    Some(ids) => ids.iter().any(|wanted| wanted == *id),
                    None => !upstream_built_ins.contains(id),
                };
                wanted
                    && id.as_str() != current
                    && !info.requires_openai_auth
                    && info.aws.is_none()
                    && info
                        .capabilities
                        .and_then(|capabilities| capabilities.list_models)
                        .unwrap_or(true)
            })
            .map(|(id, info)| (id.clone(), info.clone()))
            .collect();
        providers.sort_by(|a, b| a.0.cmp(&b.0));
        providers
    }

    /// Refreshes the other providers' catalogs in the background (5-minute
    /// cache, 3-second timeout per provider). The open picker is updated when
    /// the reply arrives. A provider that could not be listed is asked again
    /// each time, so starting it is enough to get its models.
    pub(crate) fn refresh_other_provider_models(&mut self) {
        if self.other_provider_models_request_id.is_some() {
            return;
        }
        let failed = self
            .other_provider_models
            .iter()
            .any(|entry| entry.error.is_some());
        if !failed
            && self
                .other_provider_models_fetched_at
                .is_some_and(|at| at.elapsed() < OTHER_PROVIDER_MODELS_TTL)
        {
            return;
        }
        let providers = self.other_listable_providers();
        if providers.is_empty() {
            self.other_provider_models.clear();
            self.other_provider_models_fetched_at = Some(Instant::now());
            return;
        }
        let request_id = uuid::Uuid::new_v4();
        self.other_provider_models_request_id = Some(request_id);
        let app_event_tx = self.app_event_tx.clone();
        let http_client_factory = self.config.http_client_factory();
        let picker_filters = self.local_settings.tui.model_picker_models.clone();
        tokio::spawn(async move {
            let fetches = providers.into_iter().map(|(provider_id, info)| {
                let http_client_factory = http_client_factory.clone();
                let filters = picker_filters
                    .as_ref()
                    .and_then(|filters| filters.get(&provider_id).cloned());
                async move {
                    let listed = tokio::time::timeout(
                        OTHER_PROVIDER_LIST_TIMEOUT,
                        codex_model_provider::list_models_for_provider(info, http_client_factory),
                    )
                    .await;
                    match listed {
                        Ok(Ok(models)) => OtherProviderModels {
                            provider_id,
                            models: models
                                .into_iter()
                                .map(|model| model.slug)
                                .filter(|slug| model_matches_filters(filters.as_deref(), slug))
                                .collect(),
                            error: None,
                        },
                        Ok(Err(err)) => OtherProviderModels {
                            provider_id,
                            models: Vec::new(),
                            error: Some(err.to_string()),
                        },
                        Err(_) => OtherProviderModels {
                            provider_id,
                            models: Vec::new(),
                            error: Some("timed out after 3s".to_string()),
                        },
                    }
                }
            });
            let entries = futures::future::join_all(fetches).await;
            app_event_tx.send(AppEvent::OtherProviderModelsFetched {
                request_id,
                entries,
            });
        });
    }

    pub(crate) fn on_other_provider_models_fetched(
        &mut self,
        request_id: uuid::Uuid,
        entries: Vec<OtherProviderModels>,
    ) {
        if self.other_provider_models_request_id != Some(request_id) {
            return;
        }
        self.other_provider_models_request_id = None;
        self.other_provider_models_fetched_at = Some(Instant::now());
        if self.other_provider_models != entries {
            self.other_provider_models = entries;
            self.refresh_open_model_picker();
        }
    }

    /// Picker rows for the other providers' models: selecting one switches the
    /// conversation to that provider. Returns `(model ids, items)`.
    pub(super) fn other_provider_model_items(&self) -> (Vec<String>, Vec<SelectionItem>) {
        let mut model_ids = Vec::new();
        let mut items = Vec::new();
        for entry in &self.other_provider_models {
            if let Some(error) = &entry.error {
                model_ids.push(format!("{}:", entry.provider_id));
                items.push(SelectionItem {
                    name: format!("{} unavailable", entry.provider_id),
                    description: Some(error.clone()),
                    is_disabled: true,
                    shown_while_filtering: true,
                    ..Default::default()
                });
                continue;
            }
            for model in &entry.models {
                let provider_id = entry.provider_id.clone();
                let chosen = model.clone();
                model_ids.push(format!("{provider_id}:{model}"));
                items.push(SelectionItem {
                    name: model.clone(),
                    search_value: Some(format!("{model} {provider_id}")),
                    category_tag: Some(provider_id.clone()),
                    description: Some(format!(
                        "via {provider_id} — switches this conversation to that provider"
                    )),
                    actions: vec![Box::new(move |tx: &AppEventSender| {
                        tx.send(AppEvent::ProviderSwitch {
                            provider_id: provider_id.clone(),
                            model: Some(chosen.clone()),
                        });
                    })],
                    dismiss_on_select: true,
                    ..Default::default()
                });
            }
        }
        if self.other_provider_models_request_id.is_some() && self.other_provider_models.is_empty()
        {
            model_ids.push(String::from(":loading"));
            items.push(SelectionItem {
                name: "Listing other providers…".to_string(),
                is_disabled: true,
                shown_while_filtering: true,
                ..Default::default()
            });
        }
        (model_ids, items)
    }
}

/// `*` matches any run of characters; matching is case-insensitive. No
/// filters (or an empty list) keeps every model.
pub(crate) fn model_matches_filters(filters: Option<&[String]>, slug: &str) -> bool {
    let Some(filters) = filters.filter(|filters| !filters.is_empty()) else {
        return true;
    };
    let slug = slug.to_ascii_lowercase();
    filters
        .iter()
        .any(|pattern| glob_match(&pattern.to_ascii_lowercase(), &slug))
}

fn glob_match(pattern: &str, text: &str) -> bool {
    let parts: Vec<&str> = pattern.split('*').collect();
    let [first, middle @ .., last] = parts.as_slice() else {
        // No `*` in the pattern: exact match only.
        return pattern == text;
    };
    // The text must begin with the first segment and end with the last one, without the
    // two overlapping (`a*a` does not match `a`). Anchoring the last segment at the end
    // matters: looking for its first occurrence made `*-sol` miss `gpt-sol-6-sol`.
    if text.len() < first.len() + last.len() || !text.starts_with(first) || !text.ends_with(last) {
        return false;
    }
    let mut rest = &text[first.len()..text.len() - last.len()];
    for part in middle {
        match rest.find(part) {
            Some(idx) => rest = &rest[idx + part.len()..],
            None => return false,
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::model_matches_filters;

    #[test]
    fn picker_filters_use_simple_globs() {
        let f = |patterns: &[&str], slug: &str| {
            let patterns: Vec<String> = patterns.iter().map(|p| p.to_string()).collect();
            model_matches_filters(Some(&patterns), slug)
        };
        assert!(model_matches_filters(None, "anything"));
        assert!(f(&[], "anything"));
        assert!(f(&["gpt-6*"], "gpt-6-sol"));
        assert!(f(&["GPT-6*"], "gpt-6-sol-thinking"));
        assert!(!f(&["gpt-6*"], "gpt-5.6-sol"));
        assert!(f(&["*flash*"], "gemini-3.8-flash-high"));
        assert!(f(&["gemini-3.8-flash-high"], "gemini-3.8-flash-high"));
        assert!(!f(&["gemini-3.8-flash-high"], "gemini-3.8-flash-high-x"));
        assert!(f(&["*-sol"], "gpt-6-sol"));
        assert!(!f(&["*-sol"], "gpt-6-sol-thinking"));
    }

    fn matches(patterns: &[&str], slug: &str) -> bool {
        let patterns: Vec<String> = patterns.iter().map(|p| p.to_string()).collect();
        model_matches_filters(Some(&patterns), slug)
    }

    #[test]
    fn a_suffix_pattern_matches_the_end_of_the_slug_even_when_the_suffix_repeats() {
        // The suffix used to be searched from the left, so its first occurrence hid the last.
        assert!(matches(&["*-sol"], "gpt-sol-6-sol"));
        assert!(matches(&["*-high"], "gemini-high-flash-high"));
        assert!(!matches(&["*-sol"], "gpt-sol-6-luna"));
    }

    #[test]
    fn a_pattern_with_a_star_in_the_middle_needs_both_ends() {
        assert!(matches(&["gpt*mini"], "gpt-5-mini"));
        assert!(matches(&["gpt*mini"], "gptmini"));
        assert!(!matches(&["gpt*mini"], "gpt-5-mini-high"));
        assert!(!matches(&["gpt*mini"], "x-gpt-5-mini"));
        // The two ends may not share characters.
        assert!(!matches(&["a*a"], "a"));
        assert!(matches(&["a*a"], "aa"));
        assert!(matches(&["claude-*-5*"], "claude-sonnet-5-5"));
        assert!(matches(&["*a*b*c*"], "xxaxxbxxcxx"));
        assert!(!matches(&["*a*b*c*"], "xxcxxbxxaxx"));
    }

    #[test]
    fn a_lone_star_matches_everything_and_several_patterns_are_alternatives() {
        assert!(matches(&["*"], ""));
        assert!(matches(&["*"], "anything"));
        assert!(matches(&["**"], "anything"));
        assert!(matches(&["gpt-6*", "*flash*"], "gemini-3.8-flash"));
        assert!(!matches(&["gpt-6*", "*flash*"], "claude-opus-5-5"));
        // An exact pattern is not a prefix match.
        assert!(!matches(&["gpt-6"], "gpt-6-sol"));
        assert!(matches(&[""], ""));
        assert!(!matches(&[""], "x"));
    }

    #[test]
    fn patterns_and_slugs_compare_without_regard_to_case() {
        assert!(matches(&["*FLASH*"], "Gemini-3.8-Flash"));
        assert!(matches(&["KIMI-K3"], "kimi-k3"));
    }
}
