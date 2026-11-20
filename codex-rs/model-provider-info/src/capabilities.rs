//! Serializable capability overrides for custom Responses-compatible providers.
//!
//! Unspecified capabilities inherit the provider's existing defaults. Model and
//! turn settings may further restrict the capabilities declared here.

use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;

/// Overrides for the optional API features supported by a custom provider.
#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq, JsonSchema)]
#[schemars(deny_unknown_fields)]
pub struct ModelProviderCapabilities {
    /// Whether the provider accepts explicit `access_programs.cyber` selections.
    /// Defaults to enabled for the built-in OpenAI provider and disabled otherwise.
    /// This does not grant program access or change authentication.
    pub cyber_access_programs: Option<bool>,
    /// Whether hosted web search may access the live web.
    pub external_web_access: Option<bool>,
    /// Remote context-compaction protocol; omission preserves provider defaults.
    pub remote_compaction: Option<RemoteCompactionSupport>,
    /// A trusted host can opt its Codex endpoint into tool search on a catalog miss.
    #[serde(skip)]
    #[schemars(skip)]
    pub tool_search_fallback: bool,
    /// hcodex: whether the provider understands the OpenAI-only parts of the
    /// Responses API (`namespace` tool specs, `agent_message` input items).
    /// Proxies that translate to other vendors drop them, so non-OpenAI
    /// providers default to flat function tools and plain-text agent messages;
    /// set `true` for a provider that speaks the full dialect.
    pub responses_extensions: Option<bool>,
    /// hcodex: whether this provider's models are listed in the merged `/model`
    /// picker (default true). Set `false` to keep a provider out of the list.
    pub list_models: Option<bool>,
}

/// Remote context-compaction protocols supported by a model provider.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RemoteCompactionSupport {
    /// Use local compaction instead of a provider compaction protocol.
    Unsupported,
    /// Send `compaction_trigger` items over the Responses endpoint.
    V2,
}
