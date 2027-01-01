//! hcodex: what a model is told when it calls a tool that other harnesses have and this one
//! does not.
//!
//! Bench of 2026-12-30 (1,810 hcodex attempts through a proxy): qwen3-coder-next asked for
//! `read_file` 228 times in 86 attempts, minimax-m2.1 for `view_file` and `read_file` 44 times in
//! 75. The answer was "unsupported call: read_file", which says what went wrong and not what to
//! do instead, and the same call came back. The first line stays as it was; a second one names
//! the tool of this session that does the job. A name that is not on the lists gets no hint.

/// Names that mean "show me a file".
const READ: &[&str] = &[
    "read_file",
    "view_file",
    "open_file",
    "cat_file",
    "file_read",
    "get_file_contents",
    "read",
    "view",
    "cat",
];

/// Names that mean "what files are there" or "where is this text".
const FIND: &[&str] = &[
    "list_dir",
    "list_directory",
    "list_files",
    "ls",
    "glob",
    "grep",
    "search",
    "search_files",
    "find_files",
    "grep_search",
];

/// Names that mean "create or change a file".
const WRITE: &[&str] = &[
    "write_file",
    "create_file",
    "edit_file",
    "update_file",
    "replace_in_file",
    "str_replace",
    "str_replace_editor",
    "str_replace_based_edit_tool",
    "multi_edit",
    "file_write",
    "write",
    "edit",
];

/// Names that mean "run this command".
const RUN: &[&str] = &[
    "run_command",
    "run_shell_command",
    "run_terminal_cmd",
    "run_in_terminal",
    "execute_command",
    "execute_bash",
    "bash",
    "terminal",
    "run",
];

/// The tools a command goes through, in the order this harness prefers them.
const COMMAND_TOOLS: &[&str] = &["exec_command", "shell_command", "shell"];

/// The second line of the answer to a call of `name`, when `name` is a tool of another harness
/// and this session has a tool for the same job. `has` says whether this session offers a tool.
pub(crate) fn hcodex_unknown_tool_hint(name: &str, has: impl Fn(&str) -> bool) -> Option<String> {
    let name = name.trim().to_ascii_lowercase();
    let name = name.as_str();
    let command = COMMAND_TOOLS.iter().copied().find(|tool| has(tool));
    let there_is_no = format!("There is no `{name}` tool in this session.");
    if READ.contains(&name) {
        let command = command?;
        return Some(format!(
            "{there_is_no} To read a file, run a command with `{command}`: `cat <path>`, or `Get-Content <path>` in PowerShell."
        ));
    }
    if FIND.contains(&name) {
        let command = command?;
        return Some(format!(
            "{there_is_no} To list or search files, run a command with `{command}`: `ls`, `rg <text>`, or `Get-ChildItem` and `Select-String` in PowerShell."
        ));
    }
    if WRITE.contains(&name) {
        if has("apply_patch") {
            return Some(format!(
                "{there_is_no} To create or change a file, call `apply_patch`."
            ));
        }
        let command = command?;
        return Some(format!(
            "{there_is_no} To create or change a file, run a command with `{command}`."
        ));
    }
    if RUN.contains(&name) {
        let command = command?;
        return Some(format!(
            "{there_is_no} To run a command, call `{command}`."
        ));
    }
    None
}

#[cfg(test)]
#[path = "hcodex_unknown_tool_tests.rs"]
mod tests;
