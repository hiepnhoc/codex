use super::consolidation_agent_cannot_act;
use super::memory_model;
use super::strip_bom_from_artifacts;
use super::text_without_bom;
use crate::workspace::validate_consolidation_artifacts_for_version;
use codex_protocol::MemoryVersion;
use codex_protocol::config_types::WindowsSandboxLevel;
use codex_protocol::models::PermissionProfile;
use codex_protocol::openai_models::ModelOrigin;
use codex_protocol::permissions::NetworkSandboxPolicy;
use pretty_assertions::assert_eq;
use std::fs;
use tempfile::TempDir;

const SUMMARY: &str = "v1\n\n## User Profile\nProfile\n\n## User preferences\nPreferences\n\n## General Tips\nTips\n\n## What's in Memory\nIndex\n";

fn utf16(text: &str, big_endian: bool) -> Vec<u8> {
    let mut bytes = if big_endian {
        vec![0xFE, 0xFF]
    } else {
        vec![0xFF, 0xFE]
    };
    for unit in text.encode_utf16() {
        if big_endian {
            bytes.extend(unit.to_be_bytes());
        } else {
            bytes.extend(unit.to_le_bytes());
        }
    }
    bytes
}

#[test]
fn a_configured_memory_model_always_wins() {
    for (provider_chose_preferred, origin) in [
        (true, ModelOrigin::Provider),
        (false, ModelOrigin::Synthetic),
    ] {
        assert_eq!(
            memory_model(
                Some("configured-model"),
                "gpt-6.1-terra",
                provider_chose_preferred,
                origin,
                "session-model",
            ),
            "configured-model"
        );
    }
}

#[test]
fn a_provider_that_chose_the_model_keeps_it() {
    // OpenAI, Bedrock, GCP, or a provider overriding the default: upstream behaviour, even
    // when the catalog has not heard of the id.
    for origin in [
        ModelOrigin::Bundled,
        ModelOrigin::Provider,
        ModelOrigin::ExplicitConfig,
        ModelOrigin::Synthetic,
    ] {
        assert_eq!(
            memory_model(
                /*configured*/ None,
                "gpt-6.1-terra",
                /*provider_chose_preferred*/ true,
                origin,
                "session-model",
            ),
            "gpt-6.1-terra"
        );
    }
}

#[test]
fn another_provider_keeps_the_preferred_model_only_when_it_lists_it() {
    let pick = |origin| {
        memory_model(
            /*configured*/ None,
            "gpt-6.1-terra",
            /*provider_chose_preferred*/ false,
            origin,
            "deepseek-3.2",
        )
    };
    // A gateway that serves OpenAI's models next to the cheap ones keeps the strong default.
    assert_eq!(pick(ModelOrigin::Provider), "gpt-6.1-terra");
    assert_eq!(pick(ModelOrigin::ExplicitConfig), "gpt-6.1-terra");
    // Known only from the bundled catalog, or not at all: nobody serves it for sure.
    assert_eq!(pick(ModelOrigin::Bundled), "deepseek-3.2");
    assert_eq!(pick(ModelOrigin::Synthetic), "deepseek-3.2");
}

#[test]
fn without_a_session_model_the_preferred_one_is_all_there_is() {
    for session_model in ["", "  "] {
        assert_eq!(
            memory_model(
                /*configured*/ None,
                "gpt-6-luna",
                /*provider_chose_preferred*/ false,
                ModelOrigin::Synthetic,
                session_model,
            ),
            "gpt-6-luna"
        );
    }
}

#[test]
fn the_agent_cannot_act_only_on_windows_without_sandbox_under_a_managed_parent() {
    let managed = [
        PermissionProfile::read_only(),
        PermissionProfile::workspace_write(),
    ];
    let unmanaged = [
        PermissionProfile::Disabled,
        PermissionProfile::External {
            network: NetworkSandboxPolicy::Restricted,
        },
    ];

    for profile in &managed {
        assert!(consolidation_agent_cannot_act(
            /*on_windows*/ true,
            WindowsSandboxLevel::Disabled,
            profile,
        ));
        // The sandbox backend enforces the profile, so the agent is allowed to work.
        for level in [
            WindowsSandboxLevel::RestrictedToken,
            WindowsSandboxLevel::Elevated,
        ] {
            assert!(!consolidation_agent_cannot_act(
                /*on_windows*/ true, level, profile,
            ));
        }
        // Other platforms have their own sandbox; the Windows level says nothing there.
        assert!(!consolidation_agent_cannot_act(
            /*on_windows*/ false,
            WindowsSandboxLevel::Disabled,
            profile,
        ));
    }
    // Full access and an external sandbox are handed down as they are.
    for profile in &unmanaged {
        assert!(!consolidation_agent_cannot_act(
            /*on_windows*/ true,
            WindowsSandboxLevel::Disabled,
            profile,
        ));
    }
}

#[test]
fn a_utf8_mark_is_dropped_and_the_text_kept() {
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend("v1\r\nnội dung\r\n".as_bytes());
    assert_eq!(
        text_without_bom(&bytes),
        Some("v1\r\nnội dung\r\n".to_string())
    );
}

#[test]
fn utf16_from_powershell_redirection_is_decoded() {
    let text = "v1\r\n## User Profile\r\nthứ Ba\r\n";
    assert_eq!(
        text_without_bom(&utf16(text, /*big_endian*/ false)),
        Some(text.to_string())
    );
    assert_eq!(
        text_without_bom(&utf16(text, /*big_endian*/ true)),
        Some(text.to_string())
    );
}

#[test]
fn text_without_a_mark_needs_no_repair() {
    assert_eq!(text_without_bom(b"v1\nsummary\n"), None);
    assert_eq!(text_without_bom(b""), None);
}

#[test]
fn bytes_that_do_not_decode_are_left_alone() {
    // An odd number of bytes after a UTF-16 mark, a lone surrogate, invalid UTF-8.
    assert_eq!(text_without_bom(&[0xFF, 0xFE, 0x76]), None);
    assert_eq!(text_without_bom(&[0xFF, 0xFE, 0x00, 0xD8]), None);
    assert_eq!(text_without_bom(&[0xEF, 0xBB, 0xBF, 0xFF]), None);
}

#[tokio::test]
async fn a_summary_written_with_a_mark_passes_the_artifact_check() -> anyhow::Result<()> {
    let home = TempDir::new()?;
    let root = home.path();
    let summary = root.join("memory_summary.md");
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend(SUMMARY.as_bytes());
    fs::write(&summary, &bytes)?;

    // What upstream does with the file as PowerShell 5.1 left it.
    assert!(
        validate_consolidation_artifacts_for_version(root, MemoryVersion::V2)
            .await
            .is_err()
    );

    strip_bom_from_artifacts(root).await;

    assert_eq!(fs::read_to_string(&summary)?, SUMMARY);
    validate_consolidation_artifacts_for_version(root, MemoryVersion::V2).await?;
    Ok(())
}

#[tokio::test]
async fn a_utf16_summary_is_rewritten_as_utf8() -> anyhow::Result<()> {
    let home = TempDir::new()?;
    let root = home.path();
    let summary = root.join("memory_summary.md");
    fs::write(&summary, utf16(SUMMARY, /*big_endian*/ false))?;

    strip_bom_from_artifacts(root).await;

    assert_eq!(fs::read(&summary)?, SUMMARY.as_bytes());
    validate_consolidation_artifacts_for_version(root, MemoryVersion::V2).await?;
    Ok(())
}

#[tokio::test]
async fn files_without_a_mark_and_missing_files_are_untouched() -> anyhow::Result<()> {
    let home = TempDir::new()?;
    let root = home.path();
    let summary = root.join("memory_summary.md");

    // No artifact at all: nothing to do, and nothing is created.
    strip_bom_from_artifacts(root).await;
    assert!(!summary.exists());
    assert!(!root.join("MEMORY.md").exists());

    // A file that is not text after its mark keeps its bytes; the check reports it.
    let undecodable: [u8; 4] = [0xEF, 0xBB, 0xBF, 0xFF];
    fs::write(&summary, undecodable)?;
    fs::write(root.join("MEMORY.md"), "plain\n")?;
    strip_bom_from_artifacts(root).await;
    assert_eq!(fs::read(&summary)?, undecodable);
    assert_eq!(fs::read_to_string(root.join("MEMORY.md"))?, "plain\n");
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn a_symbolic_link_is_not_followed() -> anyhow::Result<()> {
    let home = TempDir::new()?;
    let root = home.path().join("memories");
    fs::create_dir_all(&root)?;
    let outside = home.path().join("outside.md");
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend(SUMMARY.as_bytes());
    fs::write(&outside, &bytes)?;
    std::os::unix::fs::symlink(&outside, root.join("memory_summary.md"))?;

    strip_bom_from_artifacts(&root).await;

    // The file outside the memory root still has its mark.
    assert_eq!(fs::read(&outside)?, bytes);
    Ok(())
}
