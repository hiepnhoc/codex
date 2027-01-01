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
        strict: None,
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
        strict: None,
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
        strict: None,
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
    // Same path, same state letter, other content.
    std::fs::write(dir.path().join("new.txt"), "new and longer\n").expect("write");
    assert_ne!(workspace_mark(dir.path()).await, Some(second));
}

/// A size and a time of change survive an edit on a file system with a coarse clock, and after a
/// tool that puts the old time back. The gate must still see the edit.
#[tokio::test]
async fn a_mark_changes_with_new_content_of_the_same_size_and_time() {
    let dir = tempfile::tempdir().expect("a temp dir");
    if git(dir.path(), &["init", "-q"]).await.is_none() {
        return; // no git on this machine
    }
    let file = dir.path().join("answer.txt");
    std::fs::write(&file, "wrong\n").expect("write");
    let before = std::fs::metadata(&file).expect("metadata");
    let first = workspace_mark(dir.path()).await.expect("a mark");
    std::fs::write(&file, "right\n").expect("write");
    std::fs::File::options()
        .write(true)
        .open(&file)
        .and_then(|f| f.set_modified(before.modified()?))
        .expect("the old time back");
    let after = std::fs::metadata(&file).expect("metadata");
    assert_eq!(
        (before.len(), before.modified().ok()),
        (after.len(), after.modified().ok())
    );
    assert_ne!(workspace_mark(dir.path()).await, Some(first));
}

#[test]
fn a_file_is_told_by_its_content_until_it_is_too_large_or_the_turn_end_has_read_enough() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let small = dir.path().join("small.txt");
    std::fs::write(&small, "12345").expect("write");
    let mut left = HASHED_BYTES_IN_ALL;
    assert!(matches!(look(&small, &mut left), OnDisk::Content(_)));
    assert_eq!(left, HASHED_BYTES_IN_ALL - 5);
    // The turn end has read its share: the file is told by size and time.
    let mut left = 4;
    assert!(matches!(look(&small, &mut left), OnDisk::Seen(5, _)));
    assert_eq!(left, 4);
    let large = dir.path().join("large.bin");
    let file = std::fs::File::create(&large).expect("create");
    file.set_len(HASHED_FILE_BYTES + 1).expect("a long file");
    drop(file);
    let mut left = HASHED_BYTES_IN_ALL;
    assert!(matches!(look(&large, &mut left), OnDisk::Seen(..)));
    assert_eq!(left, HASHED_BYTES_IN_ALL);
    assert!(matches!(look(dir.path(), &mut left), OnDisk::Seen(..)));
    assert_eq!(look(&dir.path().join("missing"), &mut left), OnDisk::Gone);
}

#[test]
fn the_kept_end_of_a_stream_is_bounded() {
    let mut kept = Tail::default();
    kept.push(b"first\n");
    assert_eq!(kept.text(), "first\n");
    for _ in 0..KEPT_BYTES / 4 {
        kept.push(b"0123456789abcdef");
    }
    kept.push(b"\nLAST\n");
    assert_eq!(kept.bytes.len(), KEPT_BYTES);
    assert!(kept.text().ends_with("cdef\nLAST\n"));
    assert!(!kept.text().contains("first"));
    // One chunk larger than everything that is kept.
    let mut kept = Tail::default();
    kept.push(&[b"head".as_slice(), &vec![b'x'; KEPT_BYTES], b"end"].concat());
    assert_eq!(kept.bytes.len(), KEPT_BYTES);
    assert!(kept.text().ends_with("xend") && !kept.text().contains("head"));
}

/// `wait_with_output` held every byte the check printed until it ended.
#[tokio::test]
async fn a_check_that_prints_a_great_deal_is_told_by_its_end() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let pad = "x".repeat(100);
    let line = if cfg!(windows) {
        format!("(for /L %i in (1,1,3000) do @echo line %i {pad}) & echo LAST & exit 1")
    } else {
        format!(
            "i=0; while [ $i -lt 3000 ]; do echo \"line $i {pad}\"; i=$((i+1)); done; echo LAST; exit 1"
        )
    };
    let gate = VerifyGateToml {
        command: VerifyGateCommand::Shell(line),
        max_rounds: None,
        timeout_sec: Some(120),
        strict: None,
    };
    match run(&gate, dir.path()).await {
        Run::Failed { code, stdout, .. } => {
            assert_eq!(code, Some(1));
            assert!(stdout.len() <= KEPT_BYTES, "{}", stdout.len());
            assert!(stdout.len() > KEPT_BYTES / 2, "{}", stdout.len());
            assert!(stdout.trim_end().ends_with("LAST"), "{}", tail(&stdout));
            assert!(tail(&stdout).starts_with("[...]\nline "), "{}", tail(&stdout));
        }
        other => panic!("expected a failure, got {other:?}"),
    }
}

/// A dev server the check started in the background keeps the check's output open. The check
/// itself has ended, and that is what counts.
#[tokio::test]
async fn what_a_finished_check_left_running_does_not_hold_the_turn() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let line = if cfg!(windows) {
        "start /B ping -n 20 127.0.0.1 >NUL & echo done & exit 1"
    } else {
        "sleep 20 & echo done; exit 1"
    };
    let gate = VerifyGateToml {
        command: VerifyGateCommand::Shell(line.to_string()),
        max_rounds: None,
        timeout_sec: Some(60),
        strict: None,
    };
    let started = std::time::Instant::now();
    match run(&gate, dir.path()).await {
        Run::Failed { code, stdout, .. } => {
            assert_eq!(code, Some(1));
            assert_eq!(stdout.trim(), "done");
        }
        other => panic!("expected a failure, got {other:?}"),
    }
    assert!(
        started.elapsed() < Duration::from_secs(15),
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn an_unverified_ending_is_a_warning_and_an_error_when_strict() {
    let told = "verify gate: `make check` still fails".to_string();
    assert_eq!(
        Checked::unverified(/*strict*/ false, told.clone()),
        Checked {
            retry: None,
            warning: Some(told.clone()),
            error: None,
        }
    );
    assert_eq!(
        Checked::unverified(/*strict*/ true, told.clone()),
        Checked {
            retry: None,
            warning: None,
            error: Some(told),
        }
    );
}
