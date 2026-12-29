use super::*;
use pretty_assertions::assert_eq;

#[test]
fn a_failure_is_told_with_the_command_the_code_and_the_end_of_both_streams() {
    let text = failure_message(
        "cargo test -q",
        Some(101),
        "running 3 tests\n",
        "panicked at x.rs:4\n",
        1,
        2,
    );
    assert_eq!(
        text,
        "[hcodex] Your last reply ended the turn, but the project's check does not pass yet (attempt 1 of 2).\n\
         Command: cargo test -q\n\
         Exit code: 101\n\
         End of its output:\nrunning 3 tests\n\
         End of its error output:\npanicked at x.rs:4\n\
         \nFix what your changes broke, then give your final answer again. Do not edit or delete a test to make it pass. If a failure was there before your changes and is not part of the task, leave it, say which one it is, and give your final answer."
    );
    // The opening is what marks a harness note in a recorded history.
    assert!(crate::context::HcodexNudge::is_in(&[
        codex_protocol::models::input_text(text)
    ]));
}

#[test]
fn a_silent_command_and_a_signal_are_said_in_words() {
    let text = failure_message("make check", None, "", "  \n", 2, 2);
    assert!(text.contains("attempt 2 of 2"), "{text}");
    assert!(
        text.contains("The command was stopped by a signal.\nThe command printed nothing.\n"),
        "{text}"
    );
}

#[test]
fn the_tail_keeps_the_last_lines_and_says_that_it_cut() {
    assert_eq!(tail("one\ntwo\n\n"), "one\ntwo");
    let long: String = (1..=100).map(|n| format!("line {n}\n")).collect();
    let kept = tail(&long);
    assert_eq!(kept.lines().count(), TAIL_LINES + 1);
    assert!(kept.starts_with("[...]\nline 61\n"), "{kept}");
    assert!(kept.ends_with("line 100"), "{kept}");
    // One endless line is cut by size, from the front.
    let wide = "é".repeat(TAIL_CHARS * 2);
    let kept = tail(&format!("first\n{wide}"));
    assert!(
        kept.chars().count() <= TAIL_CHARS + "[...]\n".len(),
        "{}",
        kept.chars().count()
    );
    assert!(kept.starts_with("[...]\n") && kept.ends_with('é'));
}

#[test]
fn the_command_is_shown_as_the_user_would_type_it() {
    assert_eq!(
        display(&VerifyGateCommand::Shell(
            "  npm test && npm run lint ".to_string()
        )),
        "npm test && npm run lint"
    );
    let argv = VerifyGateCommand::Argv(vec![
        "python".to_string(),
        "my check.py".to_string(),
        "right".to_string(),
    ]);
    assert_eq!(display(&argv), "python 'my check.py' right");
}

#[test]
fn an_empty_command_cannot_start() {
    for command in [
        VerifyGateCommand::Shell("  ".to_string()),
        VerifyGateCommand::Argv(Vec::new()),
        VerifyGateCommand::Argv(vec![String::new()]),
    ] {
        assert_eq!(
            command_for(&command).err().as_deref(),
            Some("`command` is empty")
        );
    }
}

#[test]
fn status_entries_are_split_on_nul_and_keep_their_state() {
    let status = b" M src/a b.rs\0?? new.txt\0D  gone.rs\0";
    assert_eq!(
        status_paths(status),
        vec![" M src/a b.rs", "?? new.txt", "D  gone.rs"]
    );
    assert_eq!(status_paths(b""), Vec::<String>::new());
}

#[tokio::test]
async fn a_command_passes_fails_times_out_or_cannot_start() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let gate = |command: &str, timeout_sec| VerifyGateToml {
        command: VerifyGateCommand::Shell(command.to_string()),
        max_rounds: None,
        timeout_sec,
    };
    assert_eq!(run(&gate("exit 0", None), dir.path()).await, Run::Passed);
    match run(&gate("echo seen && exit 7", None), dir.path()).await {
        Run::Failed { code, stdout, .. } => {
            assert_eq!(code, Some(7));
            assert_eq!(stdout.trim(), "seen");
        }
        other => panic!("expected a failure, got {other:?}"),
    }
    let slow = if cfg!(windows) {
        "ping -n 20 127.0.0.1 >NUL"
    } else {
        "sleep 20"
    };
    assert_eq!(
        run(&gate(slow, Some(1)), dir.path()).await,
        Run::TimedOut(1)
    );
    let missing = VerifyGateToml {
        command: VerifyGateCommand::Argv(vec!["no-such-program-hcodex-gate".to_string()]),
        max_rounds: None,
        timeout_sec: None,
    };
    assert!(matches!(
        run(&missing, dir.path()).await,
        Run::CannotStart(_)
    ));
}

/// `npm test` under a shell is the shell's child, not ours: stopping the shell alone would leave
/// the tests running after the user pressed Stop.
#[tokio::test]
async fn a_timeout_and_a_dropped_check_stop_what_the_shell_started_too() {
    // The inner shell would leave a file behind after some three seconds.
    let line = if cfg!(windows) {
        r#"cmd /D /C "ping -n 4 127.0.0.1 >NUL & echo late> late.txt" & exit 0"#
    } else {
        "sh -c 'sleep 3; echo late > late.txt'; exit 0"
    };
    let gate = |timeout_sec| VerifyGateToml {
        command: VerifyGateCommand::Shell(line.to_string()),
        max_rounds: None,
        timeout_sec,
    };
    let (timed_out, dropped, finished) = (
        tempfile::tempdir().expect("a temp dir"),
        tempfile::tempdir().expect("a temp dir"),
        tempfile::tempdir().expect("a temp dir"),
    );
    let (short, long) = (gate(Some(1)), gate(None));
    let (by_timeout, by_drop, left_alone) = tokio::join!(
        run(&short, timed_out.path()),
        // An interrupted turn drops the future it was waiting on.
        tokio::time::timeout(Duration::from_secs(1), run(&long, dropped.path())),
        run(&long, finished.path()),
    );
    assert_eq!(by_timeout, Run::TimedOut(1));
    assert!(by_drop.is_err(), "{by_drop:?}");
    assert_eq!(left_alone, Run::Passed);
    tokio::time::sleep(Duration::from_secs(3)).await;
    let late = |dir: &tempfile::TempDir| dir.path().join("late.txt").exists();
    assert_eq!(
        (late(&timed_out), late(&dropped), late(&finished)),
        (false, false, true)
    );
}

#[tokio::test]
async fn outside_a_git_repository_there_is_no_mark() {
    let dir = tempfile::tempdir().expect("a temp dir");
    // A temp dir can sit inside a repository on a developer's machine; a ceiling stops git there.
    let inside = dir.path().join("x");
    std::fs::create_dir(&inside).expect("a folder");
    if git(dir.path(), &["rev-parse", "--show-toplevel"])
        .await
        .is_none()
    {
        assert_eq!(workspace_mark(&inside).await, None);
    }
}

#[tokio::test]
async fn a_mark_changes_with_a_new_file_and_with_new_content_of_a_changed_one() {
    let dir = tempfile::tempdir().expect("a temp dir");
    if git(dir.path(), &["init", "-q"]).await.is_none() {
        return; // no git on this machine
    }
    std::fs::write(dir.path().join("kept.txt"), "kept\n").expect("write");
    let first = workspace_mark(dir.path())
        .await
        .expect("a mark in a repository");
    assert_eq!(workspace_mark(dir.path()).await.as_ref(), Some(&first));
    std::fs::write(dir.path().join("new.txt"), "new\n").expect("write");
    let second = workspace_mark(dir.path()).await.expect("a mark");
    assert_ne!(first, second);
    // Same path, same state letter, other content: the size on disk tells.
    std::fs::write(dir.path().join("new.txt"), "new and longer\n").expect("write");
    assert_ne!(workspace_mark(dir.path()).await, Some(second));
}
