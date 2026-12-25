//! hcodex: the binary people run is `hcodex`, so its help and its errors say `hcodex`.
//!
//! Upstream writes the command name into its clap attributes (`bin_name = "codex"`,
//! `bin_name = "codex plugin marketplace add"`, `override_usage = "codex mcp add ..."`). Editing
//! each of them would touch a dozen upstream lines that every sync could move. The command tree
//! is renamed after clap's derive has produced it instead: one call where the command line is
//! parsed.

use clap::Command;

/// The name of the binary.
pub const HCODEX_BIN: &str = "hcodex";

/// What upstream calls it.
const UPSTREAM_BIN: &str = "codex";

const ABOUT: &str = "hcodex: a code-agent harness (a fork of the OpenAI Codex CLI)";
const LONG_ABOUT: &str = "hcodex: a code-agent harness (a fork of the OpenAI Codex CLI)\n\nIf no subcommand is specified, options will be forwarded to the interactive CLI.";

/// A name no usage line contains; see [`usages_written_by_hand`].
const PROBE: &str = "hcodex-usage-probe";

/// The root command with `hcodex` in its description, its usage, and the usage of every
/// subcommand below it. `--version` is left as upstream prints it: installers read it.
pub fn hcodex_brand(root: Command) -> Command {
    let mut root = root.about(ABOUT).long_about(LONG_ABOUT);
    let written = usages_written_by_hand(&root);
    rename_bin(&mut root);
    for (path, usage) in written {
        if let Some(command) = at(&mut root, &path) {
            *command = std::mem::take(command).override_usage(usage);
        }
    }
    root
}

/// clap names a subcommand after its parent when it parses, so the root's name is the one
/// that reaches the usage lines. The names upstream spells out in full are renamed as well:
/// shell completion reads those.
fn rename_bin(command: &mut Command) {
    if let Some(name) = command.get_bin_name().and_then(renamed_line) {
        command.set_bin_name(name);
    }
    for subcommand in command.get_subcommands_mut() {
        rename_bin(subcommand);
    }
}

/// The `override_usage` lines that name `codex`, renamed, each with the path of its command.
///
/// clap has no getter for an overridden usage, so a copy of the tree is given a name no usage
/// contains and is built: a usage clap writes itself then carries that name, and one written
/// by hand does not.
fn usages_written_by_hand(root: &Command) -> Vec<(Vec<String>, String)> {
    let mut probe = root.clone();
    name_after_probe(&mut probe);
    probe.set_bin_name(PROBE);
    probe.build();
    let mut found = Vec::new();
    collect(&mut probe, &mut Vec::new(), &mut found);
    found
}

fn name_after_probe(command: &mut Command) {
    if command.get_bin_name().is_some() {
        command.set_bin_name(PROBE);
    }
    for subcommand in command.get_subcommands_mut() {
        name_after_probe(subcommand);
    }
}

fn collect(
    command: &mut Command,
    path: &mut Vec<String>,
    found: &mut Vec<(Vec<String>, String)>,
) {
    let usage = command.render_usage().to_string();
    if !usage.contains(PROBE) {
        let written = usage.strip_prefix("Usage: ").unwrap_or(&usage);
        let lines: Vec<String> = written
            .lines()
            .map(|line| renamed_line(line).unwrap_or_else(|| line.to_string()))
            .collect();
        let renamed = lines.join("\n");
        if renamed != written {
            found.push((path.clone(), renamed));
        }
    }
    for subcommand in command.get_subcommands_mut() {
        path.push(subcommand.get_name().to_string());
        collect(subcommand, path, found);
        path.pop();
    }
}

fn at<'a>(root: &'a mut Command, path: &[String]) -> Option<&'a mut Command> {
    let mut command = root;
    for name in path {
        command = command.find_subcommand_mut(name)?;
    }
    Some(command)
}

/// `codex plugin add` → `hcodex plugin add`, keeping the indentation a second usage line has.
/// Only a first word that is exactly `codex` is the command; `codex-exec-server` is another
/// program and `--codex-home` is an option.
fn renamed_line(line: &str) -> Option<String> {
    let text = line.trim_start();
    let indent = &line[..line.len() - text.len()];
    let rest = text.strip_prefix(UPSTREAM_BIN)?;
    (rest.is_empty() || rest.starts_with(' ')).then(|| format!("{indent}{HCODEX_BIN}{rest}"))
}

#[cfg(test)]
#[path = "hcodex_help_tests.rs"]
mod tests;
