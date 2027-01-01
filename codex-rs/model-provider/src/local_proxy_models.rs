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
use codex_login::default_client::create_client_for_route_without_request_logging_async;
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
use http::HeaderValue;
use http::header::AUTHORIZATION;
use serde_json::Value;
use sha2::Digest;
use sha2::Sha256;
use tokio::time::timeout;

const MODELS_REFRESH_TIMEOUT: Duration = Duration::from_secs(5);
/// The size planned for when the provider's list gives none. A guess that is too small costs an
/// early compaction; one that is too large is found out by the provider refusing the request,
/// and that ends the turn. So this is the smallest size a proxy has been seen to report for a
/// current model, below upstream's 272,000 for a model it knows nothing about. It was one
/// million until 2026-12-31. A model known to be larger gets its size from `context_window` in
/// `model_overrides.toml`, or from a proxy that reports it.
const DEFAULT_CONTEXT_WINDOW: i64 = 200_000;
/// Context sizes outside this range are a provider's placeholder (0, 1, "unlimited" as a huge
/// number), not a limit to plan compaction by.
const CONTEXT_WINDOW_RANGE: std::ops::RangeInclusive<i64> = 1_000..=100_000_000;
pub(crate) const HCODEX_INSTRUCTIONS_OPENING: &str = "You are a coding agent running in hcodex, a terminal-based development harness. You are expected to be precise, safe, and helpful.";

#[derive(Debug)]
pub(crate) struct LocalProxyModelsEndpoint {
    provider_info: ModelProviderInfo,
    auth_manager: Option<Arc<AuthManager>>,
}

/// One row of a provider's `/models` list, reduced to what the harness uses.
#[derive(Default, Clone)]
struct OpenAiModel {
    id: String,
    owned_by: Option<String>,
    /// hcodex: optional per-model metadata some proxies (Kiro-Go) publish.
    input_modalities: Option<Vec<String>>,
    modalities: Option<OpenAiModelModalities>,
    context_window: Option<i64>,
}

#[derive(Default, Clone)]
struct OpenAiModelModalities {
    input: Option<Vec<String>>,
}

impl OpenAiModel {
    /// `None` for a row without an id. Every other field is read on its own: one in a shape
    /// the harness does not know costs that field, not the model, let alone the whole list.
    /// `slug` is what a Codex catalog calls it, whose rows end here when they lack a field.
    fn from_row(row: &Value) -> Option<Self> {
        let id = row
            .get("id")
            .or_else(|| row.get("slug"))
            .and_then(Value::as_str)
            .filter(|id| !id.trim().is_empty())?;
        let input = row.get("modalities").and_then(|value| value.get("input"));
        Some(Self {
            id: id.to_string(),
            owned_by: row
                .get("owned_by")
                .and_then(Value::as_str)
                .map(str::to_string),
            input_modalities: string_list(row.get("input_modalities")),
            modalities: string_list(input)
                .map(|input| OpenAiModelModalities { input: Some(input) }),
            context_window: context_window_from_row(row),
        })
    }
}

fn string_list(value: Option<&Value>) -> Option<Vec<String>> {
    let values = value?.as_array()?;
    Some(
        values
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
    )
}

/// The context size under the names in use: `context_window` (Kiro-Go), `context_length`
/// (OpenRouter), `max_model_len` (vLLM), `max_context_length` (LM Studio), and OpenRouter's
/// `top_provider`. Without it the model is planned as `DEFAULT_CONTEXT_WINDOW`.
fn context_window_from_row(row: &Value) -> Option<i64> {
    [
        row.get("context_window"),
        row.get("context_length"),
        row.get("max_model_len"),
        row.get("max_context_length"),
        row.pointer("/top_provider/context_length"),
    ]
    .into_iter()
    .flatten()
    .filter_map(|value| match value {
        Value::Number(number) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|number| number as i64)),
        Value::String(text) => text.trim().parse::<i64>().ok(),
        _ => None,
    })
    .find(|size| CONTEXT_WINDOW_RANGE.contains(size))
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

/// hcodex: the models of a `/models` answer, in whichever of the known shapes it comes:
/// Codex's own catalog, OpenAI's `{"data": [..]}`, or a bare array.
fn models_from_body(body: &Value, provider_name: &str) -> CoreResult<Vec<ModelInfo>> {
    // Codex-native catalog: preserve metadata while removing incompatible model identities.
    let native: Vec<ModelInfo> = body
        .get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(native_model)
        .map(normalize_proxy_model_instructions)
        .collect();
    if !native.is_empty() {
        return Ok(native);
    }

    let rows = match body {
        Value::Array(rows) => rows.as_slice(),
        _ => match body.get("data").or_else(|| body.get("models")) {
            Some(Value::Array(rows)) => rows.as_slice(),
            // What Ollama answers while it has no model.
            Some(Value::Null) => &[],
            _ => {
                return Err(CodexErr::Stream(
                    "local-proxy models decode: no list of models in the answer".to_string(),
                ));
            }
        },
    };
    let list: Vec<OpenAiModel> = rows.iter().filter_map(OpenAiModel::from_row).collect();
    if list.is_empty() && !rows.is_empty() {
        return Err(CodexErr::Stream(format!(
            "local-proxy models decode: none of the {} rows in the answer names a model",
            rows.len()
        )));
    }
    if list.len() < rows.len() {
        tracing::warn!(
            "{} of the {} rows in the model list of {provider_name} have no id and are left out",
            rows.len() - list.len(),
            rows.len(),
        );
    }
    Ok(models_from_openai_list(list, provider_name))
}

/// One row of a Codex catalog. Read through `ModelsResponse`, which knows the older field for
/// the instructions, but one row at a time, so that a bad one does not cost the others.
fn native_model(row: &Value) -> Option<ModelInfo> {
    serde_json::from_value::<ModelsResponse>(serde_json::json!({ "models": [row] }))
        .ok()?
        .models
        .into_iter()
        .next()
}

impl LocalProxyModelsEndpoint {
    pub(crate) fn new(
        provider_info: ModelProviderInfo,
        auth_manager: Option<Arc<AuthManager>>,
    ) -> Self {
        Self {
            // For a provider without `[auth]` the manager is the user's own login (see
            // `auth_manager_for_provider`), and that token is for OpenAI, never for whoever
            // runs this endpoint. `resolve_provider_auth` draws the same line for inference.
            auth_manager: auth_manager.filter(|_| provider_info.auth.is_some()),
            provider_info,
        }
    }

    /// The address, query parameters and headers of an inference request: a gateway that wants
    /// an `api-version` or a key header wants it for its model list too, and a provider without
    /// a `base_url` has the same default for both.
    fn api_provider(&self) -> CoreResult<codex_api::Provider> {
        self.provider_info.to_api_provider(/*auth_mode*/ None)
    }

    async fn fetch(&self, http_client_factory: HttpClientFactory) -> CoreResult<Vec<ModelInfo>> {
        let api_provider = self.api_provider()?;
        let request_url = api_provider.url_for_path("models");
        // For messages: a query parameter may hold a key.
        let url = format!("{}/models", api_provider.base_url.trim_end_matches('/'));
        let client = create_client_for_route_without_request_logging_async(
            http_client_factory,
            request_url.clone(),
            ClientRouteClass::Api,
        )
        .await
        .map_err(|err| CodexErr::Stream(format!("local-proxy models client: {err}")))?;
        let mut headers = api_provider.headers;
        // A missing `env_key` variable is not an error here: some providers list their models
        // to anyone, and the turn that needs the key says what to set.
        let configured_bearer = self
            .provider_info
            .experimental_bearer_token
            .clone()
            .map(RedactedString::into_inner)
            .or_else(|| self.provider_info.api_key().ok().flatten());
        if let Some(key) = configured_bearer {
            let mut value = HeaderValue::from_str(&format!("Bearer {key}"))
                .map_err(|err| CodexErr::Stream(format!("local-proxy models auth: {err}")))?;
            value.set_sensitive(true);
            headers.insert(AUTHORIZATION, value);
        } else if let Some(auth_manager) = self.auth_manager.as_ref()
            && let Some(auth) = auth_manager.auth().await
        {
            // Command-backed provider auth (`[model_providers.x.auth] command = ...`)
            // resolves to a header map rather than a plain token, so apply the provider's
            // auth headers the same way the Responses request path does.
            crate::auth::auth_provider_from_auth(&auth)
                .add_auth_headers(&mut headers)
                .map_err(|err| CodexErr::Stream(format!("local-proxy models auth: {err}")))?;
        }
        let response = client
            .get(&request_url)
            .headers(headers)
            .send()
            .await
            .map_err(|err| {
                CodexErr::Stream(format!("local-proxy GET {url}: {}", err.without_url()))
            })?;
        if !response.status().is_success() {
            return Err(CodexErr::Stream(format!(
                "local-proxy GET {url} returned {}",
                response.status()
            )));
        }
        let body: Value = response.json().await.map_err(|err| {
            CodexErr::Stream(format!("local-proxy models decode: {}", err.without_url()))
        })?;
        models_from_body(&body, &self.provider_info.name)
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
        let mut identity = format!(
            "{}|{}|{}",
            self.provider_info.name,
            self.provider_info.base_url.as_deref().unwrap_or_default(),
            auth_scope,
        );
        if let Some(digest) = self.request_extras_digest() {
            identity.push_str("|request:");
            identity.push_str(&digest);
        }
        identity
    }

    /// Hash of the headers and query parameters configured for this provider, `None` when
    /// there are none. They can decide which models are listed, and their values are often
    /// keys, so the identity (which is written to the cache file) only gets the hash.
    fn request_extras_digest(&self) -> Option<String> {
        let info = &self.provider_info;
        let mut extras: Vec<[String; 3]> = Vec::new();
        for (name, value) in info.http_headers.iter().flatten() {
            extras.push([
                "header".to_string(),
                name.clone(),
                value.as_str().to_string(),
            ]);
        }
        for (name, variable) in info.env_http_headers.iter().flatten() {
            let value = std::env::var(variable).unwrap_or_default();
            extras.push([format!("env:{variable}"), name.clone(), value]);
        }
        for (name, value) in info.query_params.iter().flatten() {
            extras.push([
                "query".to_string(),
                name.clone(),
                value.as_str().to_string(),
            ]);
        }
        if extras.is_empty() {
            return None;
        }
        // The maps they come from have no order of their own.
        extras.sort();
        let mut digest = Sha256::new();
        for part in extras.iter().flatten() {
            digest.update(part.as_bytes());
            digest.update(b"\0");
        }
        Some(format!("{:x}", digest.finalize()))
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

    /// The same treatment as a listed model: a proxy does not list every id it serves, and one
    /// failed request for the list must not cost a session `apply_patch` and the neutral prompt.
    fn unlisted_model_info(&self, slug: &str) -> Option<ModelInfo> {
        // `<slug>-effort-<level>` ids are folded into their base model and so are not in the
        // list either; the level such an id names is the only one to ask for.
        let reasoning_efforts = split_effort_variant(slug)
            .map(|(_, effort)| effort)
            .filter(|effort| !matches!(effort, ReasoningEffort::Custom(_)))
            .map(|effort| vec![effort]);
        Some(model_info_for(
            slug,
            /*owned_by*/ None,
            /*priority*/ 99,
            &self.provider_info.name,
            &ProxyModelMetadata {
                reasoning_efforts,
                ..ProxyModelMetadata::default()
            },
        ))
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
