use super::*;
use clap::Arg;
use pretty_assertions::assert_eq;

/// The shapes upstream's command tree has: a root with `bin_name` and a two-line usage, a
/// subcommand that takes its name from the root, nested ones that spell their whole path, and
/// one with a usage of its own.
fn upstream_tree() -> Command {
    Command::new("codex-cli")
        .bin_name("codex")
        .version("1.2.3")
        .about("Codex CLI")
        .override_usage("codex [OPTIONS] [PROMPT]\n       codex [OPTIONS] <COMMAND> [ARGS]")
        .arg(Arg::new("prompt"))
        .arg(Arg::new("codex-home").long("codex-home"))
        .subcommand(Command::new("exec").about("Run Codex non-interactively."))
        .subcommand(
            Command::new("plugin").bin_name("codex plugin").subcommand(
                Command::new("marketplace")
                    .bin_name("codex plugin marketplace")
                    .subcommand(
                        Command::new("add")
                            .bin_name("codex plugin marketplace add")
                            .arg(Arg::new("source")),
                    ),
            ),
        )
        .subcommand(
            Command::new("mcp").subcommand(
                Command::new("add")
                    .override_usage(
                        "codex mcp add [OPTIONS] <NAME> (--url <URL> | -- <COMMAND>...)",
                    )
                    .arg(Arg::new("name")),
            ),
        )
}

fn help(args: &[&str]) -> String {
    let error = hcodex_brand(upstream_tree())
        .try_get_matches_from(args)
        .expect_err("--help ends the parse");
    error.to_string()
}

fn usage_line(help: &str) -> &str {
    help.lines()
        .find(|line| line.starts_with("Usage:"))
        .unwrap_or_else(|| panic!("no usage line in:\n{help}"))
}

#[test]
fn the_root_help_is_about_hcodex_and_uses_its_name() {
    let help = help(&["codex", "--help"]);
    assert!(help.starts_with("hcodex: a code-agent harness"), "{help}");
    assert!(
        help.contains("If no subcommand is specified, options will be forwarded"),
        "{help}"
    );
    assert!(!help.contains("Codex CLI\n"), "{help}");
    assert!(
        help.contains(
            "Usage: hcodex [OPTIONS] [PROMPT]\n       hcodex [OPTIONS] <COMMAND> [ARGS]"
        ),
        "{help}"
    );
}

#[test]
fn a_subcommand_named_after_the_root_follows_it() {
    assert_eq!(
        usage_line(&help(&["codex", "exec", "--help"])),
        "Usage: hcodex exec"
    );
}

#[test]
fn subcommands_that_spell_their_whole_path_are_renamed_at_every_depth() {
    assert!(
        usage_line(&help(&["codex", "plugin", "--help"])).starts_with("Usage: hcodex plugin"),
        "{}",
        help(&["codex", "plugin", "--help"])
    );
    assert!(
        usage_line(&help(&["codex", "plugin", "marketplace", "--help"]))
            .starts_with("Usage: hcodex plugin marketplace"),
    );
    assert_eq!(
        usage_line(&help(&["codex", "plugin", "marketplace", "add", "--help"])),
        "Usage: hcodex plugin marketplace add [source]"
    );
}

#[test]
fn a_usage_written_by_hand_is_renamed_too() {
    assert_eq!(
        usage_line(&help(&["codex", "mcp", "add", "--help"])),
        "Usage: hcodex mcp add [OPTIONS] <NAME> (--url <URL> | -- <COMMAND>...)"
    );
}

#[test]
fn an_error_points_at_hcodex() {
    let error = hcodex_brand(upstream_tree())
        .try_get_matches_from(["codex", "--no-such-option"])
        .expect_err("unknown option")
        .to_string();
    assert!(error.contains("Usage: hcodex [OPTIONS] [PROMPT]"), "{error}");
    assert!(!error.contains("Usage: codex"), "{error}");
}

#[test]
fn the_version_line_stays_as_upstream_prints_it() {
    let version = hcodex_brand(upstream_tree())
        .try_get_matches_from(["codex", "--version"])
        .expect_err("--version ends the parse")
        .to_string();
    let unbranded = upstream_tree()
        .try_get_matches_from(["codex", "--version"])
        .expect_err("--version ends the parse")
        .to_string();
    assert_eq!(version, unbranded);
}

#[test]
fn parsing_is_unchanged() {
    let matches = hcodex_brand(upstream_tree())
        .try_get_matches_from(["codex", "plugin", "marketplace", "add", "owner/repo"])
        .expect("parse");
    let (_, plugin) = matches.subcommand().expect("plugin");
    let (_, marketplace) = plugin.subcommand().expect("marketplace");
    let (name, add) = marketplace.subcommand().expect("add");
    assert_eq!(name, "add");
    assert_eq!(
        add.get_one::<String>("source").map(String::as_str),
        Some("owner/repo")
    );
}

#[test]
fn only_a_first_word_that_is_exactly_codex_is_the_command() {
    assert_eq!(renamed_line("codex"), Some("hcodex".to_string()));
    assert_eq!(
        renamed_line("codex plugin add"),
        Some("hcodex plugin add".to_string())
    );
    assert_eq!(
        renamed_line("       codex [OPTIONS] <COMMAND> [ARGS]"),
        Some("       hcodex [OPTIONS] <COMMAND> [ARGS]".to_string())
    );
    assert_eq!(renamed_line("codex-exec-server --listen"), None);
    assert_eq!(renamed_line("codexes"), None);
    assert_eq!(renamed_line("hcodex exec"), None);
    assert_eq!(renamed_line("run codex exec"), None);
    assert_eq!(renamed_line(""), None);
}

#[test]
fn below_the_root_nothing_but_the_name_changes() {
    // A usage clap writes itself must stay one clap writes: frozen into an override, an error
    // would list every argument instead of the ones in play.
    for args in [
        &["codex", "exec", "--help"][..],
        &["codex", "plugin", "--help"],
        &["codex", "plugin", "marketplace", "--help"],
        &["codex", "plugin", "marketplace", "add", "--help"],
        &["codex", "plugin", "marketplace", "add", "a", "b"],
        &["codex", "mcp", "--help"],
        &["codex", "mcp", "add", "--help"],
        &["codex", "mcp", "add", "--no-such-option"],
    ] {
        let upstream = upstream_tree()
            .try_get_matches_from(args)
            .expect_err("ends the parse")
            .to_string();
        let branded = hcodex_brand(upstream_tree())
            .try_get_matches_from(args)
            .expect_err("ends the parse")
            .to_string();
        assert_eq!(
            branded,
            upstream.replace("Usage: codex", "Usage: hcodex"),
            "{args:?}"
        );
    }
}

#[test]
fn shell_completion_reads_the_renamed_paths() {
    let mut tree = hcodex_brand(upstream_tree());
    tree.build();
    let mut names = Vec::new();
    fn walk(command: &Command, names: &mut Vec<String>) {
        names.push(command.get_bin_name().unwrap_or_default().to_string());
        for subcommand in command.get_subcommands() {
            if subcommand.get_name() != "help" {
                walk(subcommand, names);
            }
        }
    }
    walk(&tree, &mut names);
    assert_eq!(
        names,
        vec![
            "hcodex",
            "hcodex exec",
            "hcodex plugin",
            "hcodex plugin marketplace",
            "hcodex plugin marketplace add",
            "hcodex mcp",
            "hcodex mcp add",
        ]
    );
}

#[test]
fn a_tree_that_never_names_codex_keeps_its_usage() {
    let plain = || {
        Command::new("tool")
            .bin_name("tool")
            .override_usage("tool [OPTIONS]")
            .subcommand(Command::new("run").bin_name("tool run"))
            .subcommand(Command::new("show").override_usage("tool show <codex>"))
    };
    for args in [
        &["tool", "run", "--help"][..],
        &["tool", "show", "--help"],
        &["tool", "--no-such-option"],
    ] {
        let before = plain()
            .try_get_matches_from(args)
            .expect_err("ends the parse")
            .to_string();
        let after = hcodex_brand(plain())
            .try_get_matches_from(args)
            .expect_err("ends the parse")
            .to_string();
        assert_eq!(before, after, "{args:?}");
    }
}
