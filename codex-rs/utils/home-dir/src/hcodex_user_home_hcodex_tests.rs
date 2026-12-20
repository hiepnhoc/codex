use super::user_home_dir;
use super::user_home_from;
use pretty_assertions::assert_eq;
use std::ffi::OsStr;
use std::path::PathBuf;

fn absolute(name: &str) -> PathBuf {
    std::env::temp_dir().join(name)
}

#[test]
fn userprofile_wins_on_windows() {
    let profile = absolute("profile-from-env");
    let system = absolute("profile-from-system");
    assert_eq!(
        user_home_from(
            /*on_windows*/ true,
            Some(profile.as_os_str()),
            || Some(system)
        ),
        Some(profile)
    );
}

#[test]
fn userprofile_is_ignored_on_other_platforms() {
    // There `dirs::home_dir()` already follows `HOME`; a stray `USERPROFILE` means nothing.
    let profile = absolute("profile-from-env");
    let system = absolute("home-from-system");
    assert_eq!(
        user_home_from(
            /*on_windows*/ false,
            Some(profile.as_os_str()),
            || Some(system.clone())
        ),
        Some(system)
    );
}

#[test]
fn a_missing_empty_or_relative_userprofile_falls_back_to_the_system() {
    let system = absolute("profile-from-system");
    for profile in [None, Some(OsStr::new("")), Some(OsStr::new("relative"))] {
        assert_eq!(
            user_home_from(/*on_windows*/ true, profile, || Some(system.clone())),
            Some(system.clone())
        );
    }
}

#[test]
fn without_any_home_there_is_none() {
    assert_eq!(
        user_home_from(/*on_windows*/ true, /*userprofile*/ None, || None),
        None
    );
    assert_eq!(
        user_home_from(
            /*on_windows*/ false,
            /*userprofile*/ None,
            || None
        ),
        None
    );
}

#[test]
fn this_process_has_an_absolute_home() {
    let home = user_home_dir();
    assert!(
        home.as_ref().is_some_and(|path| path.is_absolute()),
        "{home:?}"
    );
}
