//! hcodex: the user's home directory for the things that live in it (`~/.agents/skills`).
//!
//! `dirs::home_dir()` asks Windows for the profile folder and ignores `USERPROFILE`, while on
//! every other platform it follows `HOME`. A wrapper script, a service account or a test that
//! points the process at another home was therefore obeyed everywhere except on Windows, where
//! the real `~/.agents/skills` showed up in the session anyway. Here `USERPROFILE` wins on
//! Windows when it names an absolute path, the way `HOME` does elsewhere.

use std::ffi::OsStr;
use std::path::Path;
use std::path::PathBuf;

/// The home directory of the user this process runs for.
pub fn user_home_dir() -> Option<PathBuf> {
    let profile = std::env::var_os("USERPROFILE");
    user_home_from(cfg!(windows), profile.as_deref(), dirs::home_dir)
}

/// `USERPROFILE` on Windows when it is an absolute path, otherwise what the system reports.
fn user_home_from(
    on_windows: bool,
    userprofile: Option<&OsStr>,
    system_home: impl FnOnce() -> Option<PathBuf>,
) -> Option<PathBuf> {
    if on_windows
        && let Some(profile) = userprofile
        && Path::new(profile).is_absolute()
    {
        return Some(PathBuf::from(profile));
    }
    system_home()
}

#[cfg(test)]
#[path = "hcodex_user_home_hcodex_tests.rs"]
mod hcodex_tests;
