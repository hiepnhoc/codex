//! hcodex: which installer updates this build, if there is one for the platform.
//!
//! hcodex is published only as GitHub releases of hiepnhoc/codex, for the platforms that
//! `scripts/install/hcodex-install.{sh,ps1}` accept. On any other platform an update action
//! would start an installer that stops with an error.

use crate::update_action::UpdateAction;

impl UpdateAction {
    /// The installer for a platform, named as in `std::env::consts`.
    pub fn installer_for(os: &str, arch: &str) -> Option<Self> {
        match (os, arch) {
            ("macos", "aarch64") => Some(Self::StandaloneUnix),
            ("windows", "x86_64") => Some(Self::StandaloneWindows),
            _ => None,
        }
    }

    /// What `hcodex update` says on a platform without an installer.
    pub fn manual_update_hint(os: &str, arch: &str) -> String {
        format!(
            "There is no hcodex release for {os}/{arch}. Build the new version from source, see https://github.com/hiepnhoc/codex (HCODEX.md)."
        )
    }
}

#[cfg(test)]
#[path = "hcodex_update_action_tests.rs"]
mod tests;
