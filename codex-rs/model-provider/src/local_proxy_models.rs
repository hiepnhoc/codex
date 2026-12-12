//! hcodex harness: model discovery for OpenAI-compatible providers (local proxy,
//! Ollama, LM Studio, custom `model_providers.*`).
//!
//! Most such providers speak the plain OpenAI `GET /v1/models` shape
//! (`{"data":[{"id":..}]}`); we map every id onto a fallback `ModelInfo` and let
//! the manager use that list as the whole catalog. A provider that already
//! returns Codex's `ModelsResponse` catalog (`{"models":[..]}`) is passed through.

use std::sync::Arc;
use std::time::Duration;

use codex_http_client::ClientRouteClass;
use codex_http_client::HttpClientFactory;
use codex_login::AuthManager;
use codex_login::default_client::ClientRedirectPolicy;
use codex_login::default_client::create_client_for_route_async;
use codex_model_provider_info::ModelProviderInfo;
use codex_models_manager::manager::ModelsEndpointClient;
use codex_models_manager::manager::ModelsEndpointFuture;
use codex_models_manager::manager::ModelsEndpointResponse;
use codex_models_manager::model_info::model_info_from_slug;
use codex_protocol::error::CodexErr;
use codex_protocol::error::Result as CoreResult;
use codex_protocol::openai_models::ApplyPatchToolType;
use codex_protocol::openai_models::InputModality;
use codex_protocol::openai_models::ModelInfo;
use codex_protocol::openai_models::ModelVisibility;
use codex_protocol::openai_models::ModelsResponse;
use codex_protocol::openai_models::ReasoningEffort;
use codex_protocol::openai_models::ReasoningEffortPreset;
use codex_utils_redacted_string::RedactedString;
use serde::Deserialize;
use sha2::Digest;
use sha2::Sha256;
use tokio::time::timeout;

const MODELS_REFRESH_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_CONTEXT_WINDOW: i64 = 1_000_000;
pub(crate) const HCODEX_INSTRUCTIONS_OPENING: &str = "You are a coding agent running in hcodex, a terminal-based development harness. You are expected to be precise, safe, and helpful.";

#[derive(Debug)]
pub(crate) struct LocalProxyModelsEndpoint {
    provider_info: ModelProviderInfo,
    auth_manager: Option<Arc<AuthManager>>,
}

#[derive(Deserialize)]
struct OpenAiModelList {
    data: Vec<OpenAiModel>,
}

#[derive(Deserialize, Default, Clone)]
struct OpenAiModel {
    id: String,
    #[serde(default)]
    owned_by: Option<String>,
    /// hcodex: optional per-model metadata some proxies (Kiro-Go) publish.
    #[serde(default)]
    input_modalities: Option<Vec<String>>,
    #[serde(default)]
    modalities: Option<OpenAiModelModalities>,
    #[serde(default)]
    context_window: Option<i64>,
}

#[derive(Deserialize, Default, Clone)]
struct OpenAiModelModalities {
    #[serde(default)]
    input: Option<Vec<String>>,
}

/// hcodex: metadata derived from the provider's `/models` payload for one model.
#[derive(Debug, Default, Clone, PartialEq)]
pub(crate) struct ProxyModelMetadata {
    pub input_modalities: Option<Vec<InputModality>>,
    pub context_window: Option<i64>,
    /// Effort levels advertised through `<slug>-effort-<level>` sibling ids.
    pub reasoning_efforts: Option<Vec<ReasoningEffort>>,
}

const EFFORT_VARIANT_MARKER: &str = "-effort-";

/// Split `claude-opus-5-effort-high` into (`claude-opus-5`, High).
fn split_effort_variant(id: &str) -> Option<(&str, ReasoningEffort)> {
    let idx = id.rfind(EFFORT_VARIANT_MARKER)?;
    let base = &id[..idx];
    let level = &id[idx + EFFORT_VARIANT_MARKER.len()..];
    if base.is_empty() || level.contains('-') {
        return None;
    }
    let effort = level.parse::<ReasoningEffort>().ok()?;
    Some((base, effort))
}

fn input_modalities_from_strings(values: &[String]) -> Option<Vec<InputModality>> {
    let mut modalities: Vec<InputModality> = values
        .iter()
        .filter_map(|value| match value.to_ascii_lowercase().as_str() {
            "text" => Some(InputModality::Text),
            "image" | "vision" => Some(InputModality::Image),
            "audio" => Some(InputModality::Audio),
            _ => None,
        })
        .collect();
    // Keep the first occurrence of each modality (`dedup` alone only drops neighbours, so
    // `["text", "image", "text"]` kept three entries).
    let mut seen = Vec::with_capacity(modalities.len());
    modalities.retain(|modality| {
        let first = !seen.contains(modality);
        if first {
            seen.push(*modality);
        }
        first
    });
    (!modalities.is_empty()).then_some(modalities)
}

/// hcodex: turn a plain OpenAI `/models` list into the harness catalog.
///
/// `<slug>-effort-<level>` ids (Kiro-Go publishes one per accepted level) are
/// folded into their base model's effort ladder and hidden from the picker;
/// `input_modalities`/`modalities.input` and `context_window` are honored when
/// present, otherwise the harness defaults apply.
fn models_from_openai_list(list: Vec<OpenAiModel>, provider_name: &str) -> Vec<ModelInfo> {
    let mut seen = std::collections::HashSet::new();
    let list: Vec<OpenAiModel> = list
        .into_iter()
        .filter(|m| seen.insert(m.id.clone()))
        .collect();
    let ids: std::collections::HashSet<String> = list.iter().map(|m| m.id.clone()).collect();

    // Effort ladders advertised as sibling ids, keyed by base model.
    let mut efforts: std::collections::HashMap<String, Vec<ReasoningEffort>> =
        std::collections::HashMap::new();
    for m in &list {
        if let Some((base, effort)) = split_effort_variant(&m.id)
            && ids.contains(base)
        {
            let ladder = efforts.entry(base.to_string()).or_default();
            if !ladder.contains(&effort) {
                ladder.push(effort);
            }
        }
    }

    list.into_iter()
        .filter(|m| {
            // Hide a variant only when its base model is listed; otherwise keep it
            // as a regular model so nothing the provider offers disappears.
            !split_effort_variant(&m.id).is_some_and(|(base, _)| ids.contains(base))
        })
        .enumerate()
        .map(|(index, m)| {
            let modalities = m
                .input_modalities
                .as_deref()
                .or(m.modalities.as_ref().and_then(|mods| mods.input.as_deref()))
                .and_then(input_modalities_from_strings);
            let metadata = ProxyModelMetadata {
                input_modalities: modalities,
                context_window: m.context_window.filter(|window| *window > 0),
                reasoning_efforts: efforts.remove(&m.id),
            };
            model_info_for(
                &m.id,
                m.owned_by.as_deref(),
                index as i32,
                provider_name,
                &metadata,
            )
        })
        .collect()
}

impl LocalProxyModelsEndpoint {
    pub(crate) fn new(
        provider_info: ModelProviderInfo,
        auth_manager: Option<Arc<AuthManager>>,
    ) -> Self {
        Self {
            provider_info,
            auth_manager,
        }
    }

    fn models_url(&self) -> String {
        let base =
            self.provider_info.base_url.clone().unwrap_or_else(|| {
                codex_model_provider_info::LOCAL_PROXY_DEFAULT_BASE_URL.to_string()
            });
        // Fail fast on typos instead of guessing a URL.
        format!("{}/models", base.trim_end_matches('/'))
    }

    async fn fetch(&self, http_client_factory: HttpClientFactory) -> CoreResult<Vec<ModelInfo>> {
        let url = self.models_url();
        let client = create_client_for_route_async(
            http_client_factory,
            url.clone(),
            ClientRouteClass::Api,
            ClientRedirectPolicy::Default,
        )
        .await
        .map_err(|err| CodexErr::Stream(format!("local-proxy models client: {err}")))?;
        let mut request = client.get(&url);
        let configured_bearer = self
            .provider_info
            .experimental_bearer_token
            .clone()
            .map(RedactedString::into_inner)
            .or_else(|| self.provider_info.api_key().ok().flatten());
        match configured_bearer {
            Some(key) => request = request.bearer_auth(key),
            None => {
                // Fall back to the auth manager. Command-backed provider auth
                // (`[model_providers.x.auth] command = ...`) resolves to a header
                // map rather than a plain token, so apply the provider's auth
                // headers the same way the Responses request path does.
                if let Some(auth_manager) = self.auth_manager.as_ref()
                    && let Some(auth) = auth_manager.auth().await
                {
                    let headers = crate::auth::auth_provider_from_auth(&auth)
                        .to_auth_headers()
                        .map_err(|err| {
                            CodexErr::Stream(format!("local-proxy models auth: {err}"))
                        })?;
                    request = request.headers(headers);
                }
            }
        }
        let response = request
            .send()
            .await
            .map_err(|err| CodexErr::Stream(format!("local-proxy GET {url}: {err}")))?;
        if !response.status().is_success() {
            return Err(CodexErr::Stream(format!(
                "local-proxy GET {url} returned {}",
                response.status()
            )));
        }
        let body: serde_json::Value = response
            .json()
            .await
            .map_err(|err| CodexErr::Stream(format!("local-proxy models decode: {err}")))?;

        // Codex-native catalog: preserve metadata while removing incompatible model identities.
        if body.get("models").is_some()
            && let Ok(catalog) = serde_json::from_value::<ModelsResponse>(body.clone())
        {
            return Ok(catalog
                .models
                .into_iter()
                .map(normalize_proxy_model_instructions)
                .collect());
        }

        let list: OpenAiModelList = serde_json::from_value(body)
            .map_err(|err| CodexErr::Stream(format!("local-proxy models decode: {err}")))?;
        Ok(models_from_openai_list(list.data, &self.provider_info.name))
    }
}

pub(crate) fn model_info_for(
    slug: &str,
    owned_by: Option<&str>,
    priority: i32,
    provider_name: &str,
    metadata: &ProxyModelMetadata,
) -> ModelInfo {
    let mut info = model_info_from_slug(slug);
    info.display_name = slug.to_string();
    info.description = Some(match owned_by {
        Some(o) => format!("via {provider_name} ({o})"),
        None => format!("via {provider_name}"),
    });
    info.visibility = ModelVisibility::List;
    info.supported_in_api = true;
    // The harness default model sorts first so the picker marks it as default.
    info.priority = if slug == codex_model_provider_info::LOCAL_PROXY_DEFAULT_MODEL {
        -1
    } else {
        priority
    };
    // Effort ladder: what the provider advertised (`<slug>-effort-<level>` ids)
    // or the standard ladder; the proxy forwards `reasoning.effort`.
    let efforts: Vec<ReasoningEffort> = metadata.reasoning_efforts.clone().unwrap_or_else(|| {
        vec![
            ReasoningEffort::Low,
            ReasoningEffort::Medium,
            ReasoningEffort::High,
            ReasoningEffort::XHigh,
        ]
    });
    info.supported_reasoning_levels = efforts
        .iter()
        .map(|effort| ReasoningEffortPreset {
            effort: effort.clone(),
            description: effort_description(effort).to_string(),
        })
        .collect();
    info.default_reasoning_level = Some(if efforts.contains(&ReasoningEffort::Medium) {
        ReasoningEffort::Medium
    } else {
        efforts.first().cloned().unwrap_or(ReasoningEffort::Medium)
    });
    if let Some(modalities) = &metadata.input_modalities {
        info.input_modalities = modalities.clone();
    }
    info.context_window = Some(metadata.context_window.unwrap_or(DEFAULT_CONTEXT_WINDOW));
    info.max_context_window = None;
    // hcodex: every proxy model gets `apply_patch`. Providers that do not speak the
    // Responses extensions receive it as a plain function (tools::flat_namespaces),
    // so file edits come back as structured changes instead of shell commands that
    // a weaker model gets wrong and Windows cannot run at all.
    info.apply_patch_tool_type = Some(ApplyPatchToolType::Freeform);
    // These entries are authoritative for the proxy, not a guess.
    // Upstream now tracks metadata provenance as `ModelOrigin` on the catalog entry
    // (dc40446064); proxy catalog entries are `Provider` origin by construction.
    normalize_proxy_model_instructions(info)
}

fn effort_description(effort: &ReasoningEffort) -> &'static str {
    match effort {
        ReasoningEffort::None => "No extended reasoning",
        ReasoningEffort::Minimal => "Minimal reasoning",
        ReasoningEffort::Low => "Fast, lighter reasoning",
        ReasoningEffort::Medium => "Balanced",
        ReasoningEffort::High => "Deeper reasoning",
        ReasoningEffort::XHigh => "Very deep reasoning",
        ReasoningEffort::Max => "Maximum reasoning",
        _ => "Provider-defined reasoning level",
    }
}

fn normalize_proxy_model_instructions(mut info: ModelInfo) -> ModelInfo {
    let Some(messages) = info.model_messages.as_mut() else {
        return info;
    };
    let Some(instructions) = messages.instructions_template.as_mut() else {
        return info;
    };
    // A binary built from a Windows checkout (core.autocrlf) embeds the fallback prompt with
    // CRLF line endings. There is then no "\n\n" after the opening paragraph, the whole
    // prompt counted as the opening, and it was replaced by the one hcodex sentence: every
    // model on the Windows release ran without the base guidance (found 10/12/2026 by this
    // file's own unit test failing on Windows). The prompt goes out with LF only.
    if instructions.contains('\r') {
        *instructions = instructions.replace("\r\n", "\n").into();
    }
    let opening_end = instructions.find("\n\n").unwrap_or(instructions.len());
    let opening = &instructions[..opening_end];
    let opening_lowercase = opening.to_ascii_lowercase();
    // The fallback prompt (`models-manager/prompt.md`) opens with "You are a coding agent
    // running in the Codex CLI ... led by OpenAI", which names neither Codex nor GPT as the
    // agent. Google's backend answers a Gemini request carrying that opening with
    // 429 "Resource has been exhausted" (seen through a local proxy, 20/11/2026).
    let has_openai_identity = [
        "you are codex",
        "you are gpt",
        "based on gpt",
        "codex cli",
        "openai",
    ]
    .iter()
    .any(|needle| opening_lowercase.contains(needle));
    if !has_openai_identity {
        return info;
    }

    // `instructions_template` is an interned string upstream; build the new text and swap it in.
    // The fallback prompt also explains what "Codex" means ("... not the old Codex language
    // model built by OpenAI"). With the opening replaced nothing uses that name any more, and
    // the sentence is the last place the prompt names another vendor.
    let guidance = instructions[opening_end..]
        .split("\n\n")
        .filter(|paragraph| !paragraph.trim_start().starts_with(UPSTREAM_NAME_NOTE))
        .collect::<Vec<_>>()
        .join("\n\n");
    let rewritten = format!("{HCODEX_INSTRUCTIONS_OPENING}{guidance}");
    *instructions = rewritten.into();
    info
}

const UPSTREAM_NAME_NOTE: &str = "Within this context, Codex refers to";

pub(crate) fn normalize_proxy_model_catalog(mut catalog: ModelsResponse) -> ModelsResponse {
    catalog.models = catalog
        .models
        .into_iter()
        .map(normalize_proxy_model_instructions)
        .collect();
    catalog
}

/// hcodex: one-shot model listing for an ad-hoc provider definition (used by the
/// TUI `/provider` setup flow to validate a base URL / key before saving it).
pub async fn list_models_for_provider(
    provider_info: ModelProviderInfo,
    http_client_factory: HttpClientFactory,
) -> CoreResult<Vec<ModelInfo>> {
    // Command-backed `auth` needs its own manager so the credential command runs.
    let auth_manager =
        crate::auth::auth_manager_for_provider(/*auth_manager*/ None, &provider_info);
    let endpoint = LocalProxyModelsEndpoint::new(provider_info, auth_manager);
    timeout(MODELS_REFRESH_TIMEOUT, endpoint.fetch(http_client_factory))
        .await
        .map_err(|_| CodexErr::Timeout)?
}

impl LocalProxyModelsEndpoint {
    /// Provider + endpoint + credential scope, without exposing the credential.
    /// Used both as the cache identity and as the identity stamped on fetched catalogs.
    pub(crate) fn catalog_identity(&self) -> String {
        let auth_scope = if let Some(token) = self.provider_info.experimental_bearer_token.as_ref()
        {
            format!("inline:{:x}", Sha256::digest(token.as_bytes()))
        } else if let Some(env_key) = self.provider_info.env_key.as_deref() {
            let value = std::env::var(env_key).unwrap_or_default();
            format!("env:{env_key}:{:x}", Sha256::digest(value.as_bytes()))
        } else if let Some(auth) = self.provider_info.auth.as_ref() {
            // Command auth: hash the whole invocation (command, args, cwd) so two
            // providers sharing a credential helper binary never share a catalog;
            // the line is stable even when the token it returns rotates.
            let mut digest = Sha256::new();
            digest.update(auth.command.as_bytes());
            for arg in &auth.args {
                digest.update(b"\0");
                digest.update(arg.as_bytes());
            }
            digest.update(b"\0");
            digest.update(auth.cwd.as_path().to_string_lossy().as_bytes());
            format!("command:{:x}", digest.finalize())
        } else {
            "none".to_string()
        };
        format!(
            "{}|{}|{}",
            self.provider_info.name,
            self.provider_info
                .base_url
                .as_deref()
                .unwrap_or(codex_model_provider_info::LOCAL_PROXY_DEFAULT_BASE_URL),
            auth_scope,
        )
    }
}

impl ModelsEndpointClient for LocalProxyModelsEndpoint {
    fn identity(&self) -> Option<String> {
        // Always report an identity, including for command-backed auth: without
        // one the manager cannot tell "never fetched" from "fetched for this
        // provider" (both compare as `None`), so `model/list` returned an empty
        // catalog for such providers. The command line is part of the identity;
        // a rotated token behind the same command reuses the catalog until the
        // cache TTL, which is fine for a model list.
        Some(self.catalog_identity())
    }

    /// Report "command auth" so the manager always refreshes; the proxy needs no auth.
    fn has_command_auth(&self) -> bool {
        true
    }

    fn uses_codex_backend(&self) -> ModelsEndpointFuture<'_, bool> {
        Box::pin(async { false })
    }

    fn list_models<'a>(
        &'a self,
        _client_version: &'a str,
        http_client_factory: HttpClientFactory,
    ) -> ModelsEndpointFuture<'a, CoreResult<ModelsEndpointResponse>> {
        Box::pin(async move {
            let models = timeout(MODELS_REFRESH_TIMEOUT, self.fetch(http_client_factory))
                .await
                .map_err(|_| CodexErr::Timeout)??;
            Ok(ModelsEndpointResponse {
                models,
                etag: None,
                identity: self.catalog_identity(),
            })
        })
    }
}

#[cfg(test)]
#[path = "local_proxy_models_tests.rs"]
mod tests;
