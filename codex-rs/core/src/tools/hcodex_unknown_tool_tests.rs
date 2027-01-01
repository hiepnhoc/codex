use super::hcodex_unknown_tool_hint;
use pretty_assertions::assert_eq;

fn session(tools: &'static [&'static str]) -> impl Fn(&str) -> bool {
    move |tool| tools.contains(&tool)
}

#[test]
fn the_names_the_bench_saw_are_sent_to_the_tool_that_does_the_job() {
    let has = session(&["exec_command", "apply_patch"]);
    assert_eq!(
        hcodex_unknown_tool_hint("read_file", &has).as_deref(),
        Some(
            "There is no `read_file` tool in this session. To read a file, run a command with `exec_command`: `cat <path>`, or `Get-Content <path>` in PowerShell."
        )
    );
    assert!(
        hcodex_unknown_tool_hint("view_file", &has)
            .is_some_and(|hint| hint.contains("`view_file`") && hint.contains("`exec_command`"))
    );
    assert_eq!(
        hcodex_unknown_tool_hint("write_file", &has).as_deref(),
        Some(
            "There is no `write_file` tool in this session. To create or change a file, call `apply_patch`."
        )
    );
    assert_eq!(
        hcodex_unknown_tool_hint("list_dir", &has).as_deref(),
        Some(
            "There is no `list_dir` tool in this session. To list or search files, run a command with `exec_command`: `ls`, `rg <text>`, or `Get-ChildItem` and `Select-String` in PowerShell."
        )
    );
    assert_eq!(
        hcodex_unknown_tool_hint(" Bash ", &has).as_deref(),
        Some("There is no `bash` tool in this session. To run a command, call `exec_command`.")
    );
}

#[test]
fn the_hint_names_only_a_tool_this_session_has() {
    let shell_only = session(&["shell_command"]);
    assert!(
        hcodex_unknown_tool_hint("read_file", &shell_only)
            .is_some_and(|hint| hint.contains("`shell_command`"))
    );
    // No `apply_patch`: the file is written through the command tool.
    assert_eq!(
        hcodex_unknown_tool_hint("write_file", &shell_only).as_deref(),
        Some(
            "There is no `write_file` tool in this session. To create or change a file, run a command with `shell_command`."
        )
    );
    // `exec_command` comes before `shell` when a session has both.
    let both = session(&["shell", "exec_command"]);
    assert!(
        hcodex_unknown_tool_hint("run_command", &both)
            .is_some_and(|hint| hint.ends_with("call `exec_command`."))
    );
    // Nothing to send the model to: the first line has to do.
    let none = session(&[]);
    for name in ["read_file", "write_file", "list_dir", "bash"] {
        assert_eq!(hcodex_unknown_tool_hint(name, &none), None, "{name}");
    }
}

#[test]
fn a_name_that_is_on_no_list_gets_no_hint() {
    let has = session(&["exec_command", "apply_patch"]);
    for name in [
        "update_plan",
        "exec_command",
        "collaborationpost",
        "nonexistent",
        "mcp__inventory__stock_level",
        "",
    ] {
        assert_eq!(hcodex_unknown_tool_hint(name, &has), None, "{name}");
    }
}
