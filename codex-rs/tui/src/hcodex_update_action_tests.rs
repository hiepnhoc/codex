use super::*;
use crate::history_cell::HistoryCell;
use crate::history_cell::UpdateAvailableHistoryCell;
use pretty_assertions::assert_eq;
use ratatui::text::Line;

const RELEASES: &str = "https://github.com/hiepnhoc/codex/releases/latest";

#[test]
fn only_a_platform_with_an_hcodex_release_gets_an_installer() {
    for (os, arch, expected) in [
        ("macos", "aarch64", Some(UpdateAction::StandaloneUnix)),
        ("windows", "x86_64", Some(UpdateAction::StandaloneWindows)),
        ("macos", "x86_64", None),
        ("windows", "aarch64", None),
        ("linux", "x86_64", None),
        ("linux", "aarch64", None),
        ("freebsd", "x86_64", None),
    ] {
        assert_eq!(
            UpdateAction::installer_for(os, arch),
            expected,
            "{os}/{arch}"
        );
    }
}

/// The table above repeats what the two scripts accept. A platform added to a script must be
/// added there too, otherwise its users are never offered an update.
#[test]
fn the_installer_scripts_accept_exactly_these_platforms() {
    let scripts = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/install");
    let accepted = |file: &str, marker: &str| -> Vec<String> {
        let script = std::fs::read_to_string(scripts.join(file)).expect("installer script");
        script
            .lines()
            .map(str::trim)
            .filter(|line| line.contains(marker))
            .map(str::to_string)
            .collect()
    };
    let unix = accepted("hcodex-install.sh", ") target=");
    assert_eq!(unix.len(), 1, "{unix:?}");
    assert!(unix[0].starts_with("Darwin:arm64)"), "{unix:?}");
    let windows = accepted("hcodex-install.ps1", "{ $Target = ");
    assert_eq!(windows.len(), 1, "{windows:?}");
    assert!(windows[0].starts_with("\"AMD64\""), "{windows:?}");
}

#[test]
fn the_hint_without_an_installer_names_the_platform_and_the_fork() {
    let hint = UpdateAction::manual_update_hint("linux", "x86_64");
    assert!(hint.contains("linux/x86_64"), "{hint}");
    assert!(hint.contains("https://github.com/hiepnhoc/codex"), "{hint}");
}

#[test]
fn the_update_notice_links_to_the_releases_of_the_fork() {
    fn text(lines: Vec<Line<'static>>) -> String {
        lines
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("\n")
    }

    for action in [
        None,
        Some(UpdateAction::StandaloneUnix),
        Some(UpdateAction::StandaloneWindows),
    ] {
        let cell = UpdateAvailableHistoryCell::new("9.9.9".to_string(), action);
        for shown in [
            text(cell.display_lines(/*width*/ 200)),
            text(cell.raw_lines()),
        ] {
            assert!(shown.contains(RELEASES), "{shown}");
            assert!(!shown.contains("openai"), "{shown}");
        }
    }
    let without_installer = UpdateAvailableHistoryCell::new("9.9.9".to_string(), None);
    let shown = text(without_installer.raw_lines());
    assert!(
        shown.contains("See https://github.com/hiepnhoc/codex for installation options."),
        "{shown}"
    );
}
