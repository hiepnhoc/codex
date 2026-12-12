//! hcodex: the memory pipeline on a provider that is not OpenAI's, and on Windows.
//!
//! Upstream's background memory jobs assume OpenAI's own backend and a platform sandbox:
//!
//! - the extraction and consolidation requests name `gpt-6-luna` / `gpt-6.1-terra` whatever
//!   the session runs on, so a provider that does not serve those ids answers every startup
//!   with an error and no memory is ever written;
//! - on Windows without the sandbox backend, the consolidation agent of a sandboxed session
//!   is refused every command and every patch, so its request (about 40 k characters of
//!   instructions) can only fail, once per startup;
//! - Windows PowerShell 5.1 writes text files with a byte-order mark, and the artifact check
//!   compares the first line of `memory_summary.md` with `v1` byte for byte.
//!
//! The decisions are pure functions here; `phase1.rs`, `phase2.rs` and `runtime.rs` call them.

use codex_protocol::config_types::WindowsSandboxLevel;
use codex_protocol::models::PermissionProfile;
use codex_protocol::openai_models::ModelOrigin;
use std::path::Path;

/// The files the consolidation agent writes and the harness reads back as text.
const TEXT_ARTIFACTS: [&str; 2] = ["memory_summary.md", "MEMORY.md"];

/// The model a background memory job runs on.
///
/// `configured` is `[memories] extract_model` / `consolidation_model`, and always wins.
/// `preferred` is the id the provider asks for. It is kept when the provider chose it
/// (`provider_chose_preferred`: one of the built-in backends, or a provider that overrides
/// upstream's default) or when the session's catalog found it at the provider
/// (`preferred_origin`). Otherwise nobody serves that id for sure, and the job runs on the
/// model the session itself uses.
pub(crate) fn memory_model(
    configured: Option<&str>,
    preferred: &str,
    provider_chose_preferred: bool,
    preferred_origin: ModelOrigin,
    session_model: &str,
) -> String {
    if let Some(configured) = configured {
        return configured.to_string();
    }
    let provider_lists_preferred = matches!(
        preferred_origin,
        ModelOrigin::Provider | ModelOrigin::ExplicitConfig
    );
    let session_model = session_model.trim();
    if provider_chose_preferred || provider_lists_preferred || session_model.is_empty() {
        preferred.to_string()
    } else {
        session_model.to_string()
    }
}

/// Whether the consolidation agent would be refused everything it tries.
///
/// The agent runs with approval `never`. Under a managed parent profile it gets a managed
/// profile of its own (write access to the memory root only), and on Windows without the
/// sandbox backend such a profile is "only a policy shape": `exec_policy.rs` forbids every
/// command and `safety.rs` rejects every patch. A parent that opted out of the managed
/// sandbox (full access, or an external sandbox) hands its profile down and the agent works.
pub(crate) fn consolidation_agent_cannot_act(
    on_windows: bool,
    windows_sandbox_level: WindowsSandboxLevel,
    parent_permission_profile: &PermissionProfile,
) -> bool {
    on_windows
        && windows_sandbox_level == WindowsSandboxLevel::Disabled
        && matches!(parent_permission_profile, PermissionProfile::Managed { .. })
}

/// The text of a file that starts with a byte-order mark, as plain UTF-8 without the mark.
///
/// `None` when there is no mark (nothing to repair) or the bytes after it do not decode.
pub(crate) fn text_without_bom(bytes: &[u8]) -> Option<String> {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8(rest.to_vec()).ok();
    }
    let (rest, big_endian) = if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        (rest, false)
    } else if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        (rest, true)
    } else {
        return None;
    };
    if !rest.len().is_multiple_of(2) {
        return None;
    }
    let units = rest
        .chunks_exact(2)
        .filter_map(|pair| <[u8; 2]>::try_from(pair).ok())
        .map(|pair| {
            if big_endian {
                u16::from_be_bytes(pair)
            } else {
                u16::from_le_bytes(pair)
            }
        })
        .collect::<Vec<_>>();
    String::from_utf16(&units).ok()
}

/// Rewrites the consolidation artifacts as plain UTF-8 when the agent's shell wrote them
/// with a byte-order mark (`Set-Content -Encoding UTF8`, `Out-File` and `>` in Windows
/// PowerShell 5.1 all do).
///
/// Runs after the agent has shut down and before the artifact check. Only regular files are
/// touched: a symbolic link is left for the check, which removes it and fails the run.
/// Every error is left for that check to report.
pub(crate) async fn strip_bom_from_artifacts(root: &Path) {
    for name in TEXT_ARTIFACTS {
        let path = root.join(name);
        let is_regular_file = tokio::fs::symlink_metadata(&path)
            .await
            .is_ok_and(|metadata| metadata.file_type().is_file());
        if !is_regular_file {
            continue;
        }
        let Ok(bytes) = tokio::fs::read(&path).await else {
            continue;
        };
        let Some(text) = text_without_bom(&bytes) else {
            continue;
        };
        if let Err(err) = tokio::fs::write(&path, text).await {
            tracing::warn!(
                "failed rewriting {} without its byte-order mark: {err}",
                path.display()
            );
        }
    }
}

#[cfg(test)]
#[path = "hcodex_tests.rs"]
mod hcodex_tests;
