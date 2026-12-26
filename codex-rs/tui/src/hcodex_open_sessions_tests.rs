use super::*;
use pretty_assertions::assert_eq;
use tempfile::tempdir;

fn file_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .expect("read_dir")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

fn record(thread_id: ThreadId) -> String {
    format!(r#"{{"thread_id":"{thread_id}"}}"#)
}

/// What a crash leaves: the files, and no lock. The lock is given up by name, not by closing
/// the file: on Unix a program another test starts at that moment holds a copy of every open
/// file between its fork and its exec, and the lock lives as long as any copy does.
fn crash(session: OpenSession) {
    session.lock.unlock().expect("unlock");
}

#[test]
fn a_session_held_by_a_live_process_is_open_elsewhere() {
    let dir = tempdir().expect("tempdir");
    let thread_id = ThreadId::new();
    let _held = OpenSession::open(dir.path(), 101, thread_id).expect("open");

    assert_eq!(
        open_states(dir.path(), 999),
        HashMap::from([(thread_id, OpenState::OpenElsewhere)])
    );
}

#[test]
fn a_session_whose_process_died_is_interrupted() {
    let dir = tempdir().expect("tempdir");
    let thread_id = ThreadId::new();
    crash(OpenSession::open(dir.path(), 101, thread_id).expect("open"));

    assert_eq!(
        open_states(dir.path(), 999),
        HashMap::from([(thread_id, OpenState::Interrupted)])
    );
}

#[test]
fn a_lock_released_by_name_is_gone_while_a_copy_of_the_file_is_still_open() {
    // The copy stands for the one a child holds between fork and exec.
    let dir = tempdir().expect("tempdir");
    let thread_id = ThreadId::new();
    let session = OpenSession::open(dir.path(), 101, thread_id).expect("open");
    let _copy = session.lock.try_clone().expect("copy");
    crash(session);

    assert_eq!(
        open_states(dir.path(), 999),
        HashMap::from([(thread_id, OpenState::Interrupted)])
    );
}

#[test]
fn a_session_closed_normally_leaves_no_mark() {
    let dir = tempdir().expect("tempdir");
    OpenSession::open(dir.path(), 101, ThreadId::new())
        .expect("open")
        .close();

    assert_eq!(open_states(dir.path(), 999), HashMap::new());
    assert_eq!(file_names(dir.path()), Vec::<String>::new());
}

#[test]
fn the_process_does_not_report_its_own_session() {
    let dir = tempdir().expect("tempdir");
    let _held = OpenSession::open(dir.path(), 101, ThreadId::new()).expect("open");

    assert_eq!(open_states(dir.path(), 101), HashMap::new());
}

#[test]
fn resuming_an_interrupted_session_clears_its_mark() {
    let dir = tempdir().expect("tempdir");
    let resumed = ThreadId::new();
    let other = ThreadId::new();
    crash(OpenSession::open(dir.path(), 101, resumed).expect("open"));
    crash(OpenSession::open(dir.path(), 102, other).expect("open"));

    let _held = OpenSession::open(dir.path(), 103, resumed).expect("open");

    assert_eq!(
        open_states(dir.path(), 999),
        HashMap::from([
            (resumed, OpenState::OpenElsewhere),
            (other, OpenState::Interrupted),
        ])
    );
    assert_eq!(
        file_names(dir.path()),
        vec!["102.json", "102.lock", "103.json", "103.lock"]
    );
}

#[test]
fn a_process_that_moves_to_another_session_records_only_that_one() {
    let dir = tempdir().expect("tempdir");
    let first = ThreadId::new();
    let second = ThreadId::new();
    let mut held = OpenSession::open(dir.path(), 101, first).expect("open");
    held.show(second).expect("show");

    assert_eq!(
        open_states(dir.path(), 999),
        HashMap::from([(second, OpenState::OpenElsewhere)])
    );
}

#[test]
fn a_process_id_reused_after_a_crash_takes_the_file_over() {
    let dir = tempdir().expect("tempdir");
    let before = ThreadId::new();
    let after = ThreadId::new();
    crash(OpenSession::open(dir.path(), 101, before).expect("open"));
    let _held = OpenSession::open(dir.path(), 101, after).expect("open");

    assert_eq!(
        open_states(dir.path(), 999),
        HashMap::from([(after, OpenState::OpenElsewhere)])
    );
}

#[test]
fn files_that_are_not_records_are_ignored() {
    let dir = tempdir().expect("tempdir");
    std::fs::write(dir.path().join("notes.txt"), "x").expect("write");
    std::fs::write(dir.path().join("77.json"), "not json").expect("write");
    std::fs::write(dir.path().join("78.json"), r#"{"thread_id":"nope"}"#).expect("write");

    assert_eq!(open_states(dir.path(), 999), HashMap::new());
    assert_eq!(
        open_states(&dir.path().join("missing"), 999),
        HashMap::new()
    );
}

#[test]
fn the_record_of_a_live_process_can_be_read_while_it_is_held() {
    // On Windows a held lock keeps every other handle out of the locked file, so the record
    // must not be the file that is locked.
    let dir = tempdir().expect("tempdir");
    let thread_id = ThreadId::new();
    let _held = OpenSession::open(dir.path(), 101, thread_id).expect("open");

    assert_eq!(
        std::fs::read_to_string(dir.path().join("101.json")).expect("read"),
        record(thread_id)
    );
    assert_eq!(file_names(dir.path()), vec!["101.json", "101.lock"]);
}

#[test]
fn a_record_left_by_a_version_that_locked_the_record_itself_is_interrupted() {
    let dir = tempdir().expect("tempdir");
    let thread_id = ThreadId::new();
    std::fs::write(dir.path().join("55.json"), record(thread_id)).expect("write");

    assert_eq!(
        open_states(dir.path(), 999),
        HashMap::from([(thread_id, OpenState::Interrupted)])
    );

    let _held = OpenSession::open(dir.path(), 103, thread_id).expect("open");
    assert_eq!(file_names(dir.path()), vec!["103.json", "103.lock"]);
}

// Only where a lock is advisory could such a version write its record at all.
#[cfg(unix)]
#[test]
fn a_running_version_that_locks_the_record_itself_is_open_elsewhere() {
    let dir = tempdir().expect("tempdir");
    let thread_id = ThreadId::new();
    let path = dir.path().join("55.json");
    std::fs::write(&path, record(thread_id)).expect("write");
    let held = File::open(&path).expect("open");
    held.try_lock().expect("lock");

    assert_eq!(
        open_states(dir.path(), 999),
        HashMap::from([(thread_id, OpenState::OpenElsewhere)])
    );
}

/// The marks `mark_rows` puts on these sessions, all with the same text and name.
fn marked(rows: &[Option<ThreadId>]) -> Vec<(String, Option<String>)> {
    let mut rows: Vec<_> = rows
        .iter()
        .map(|thread_id| (*thread_id, "text".to_string(), Some("name".to_string())))
        .collect();
    // The picker marks a page again when it is loaded again; a second mark must not pile up.
    for _ in 0..2 {
        mark_rows(
            rows.iter_mut()
                .map(|(thread_id, preview, name)| (*thread_id, preview, name)),
        );
    }
    rows.into_iter()
        .map(|(_, preview, name)| (preview, name))
        .collect()
}

#[test]
fn the_picker_marks_only_the_sessions_other_processes_left_or_hold() {
    let home = tempdir().expect("tempdir");
    let dir = home.path().join(DIR_NAME);
    let own_pid = std::process::id();
    let (shown, crashed, elsewhere) = (ThreadId::new(), ThreadId::new(), ThreadId::new());
    showing(home.path(), shown);
    crash(OpenSession::open(&dir, own_pid + 1, crashed).expect("open"));
    let _held = OpenSession::open(&dir, own_pid + 2, elsewhere).expect("open");

    let with = |mark: &str| (format!("{mark}text"), Some(format!("{mark}name")));
    assert_eq!(
        marked(&[
            Some(shown),
            Some(crashed),
            Some(elsewhere),
            Some(ThreadId::new()),
            None,
        ]),
        vec![
            with(""),
            with(INTERRUPTED_MARK),
            with(OPEN_ELSEWHERE_MARK),
            with(""),
            with(""),
        ]
    );
}

#[test]
fn this_process_records_the_session_it_shows_and_clears_an_interrupted_one_it_resumes() {
    let home = tempdir().expect("tempdir");
    let dir = home.path().join(DIR_NAME);
    let own_pid = std::process::id();
    let own = [format!("{own_pid}.json"), format!("{own_pid}.lock")];
    let (first, second) = (ThreadId::new(), ThreadId::new());
    showing(home.path(), first);
    assert_eq!(file_names(&dir), own);
    assert_eq!(
        open_states(&dir, /*own_pid*/ 0),
        HashMap::from([(first, OpenState::OpenElsewhere)])
    );

    crash(OpenSession::open(&dir, own_pid + 1, second).expect("open"));
    showing(home.path(), second);
    assert_eq!(file_names(&dir), own);
    assert_eq!(
        open_states(&dir, /*own_pid*/ 0),
        HashMap::from([(second, OpenState::OpenElsewhere)])
    );
}

#[test]
fn only_an_exit_the_user_asked_for_closes_the_session() {
    let exit = |exit_reason| {
        Ok(AppExitInfo {
            exit_reason,
            ..AppExitInfo::default()
        })
    };
    for (result, closed) in [
        (exit(ExitReason::UserRequested), true),
        (exit(ExitReason::TurnInterrupted), true),
        (exit(ExitReason::Fatal("the server is gone".into())), false),
        (Err(std::io::Error::other("the terminal is gone")), false),
    ] {
        let home = tempdir().expect("tempdir");
        let dir = home.path().join(DIR_NAME);
        showing(home.path(), ThreadId::new());
        exited(&result);
        assert_eq!(
            file_names(&dir).is_empty(),
            closed,
            "{:?}",
            file_names(&dir)
        );
    }
}

#[test]
fn a_dead_record_that_cannot_be_read_goes_once_it_is_old() {
    let dir = tempdir().expect("tempdir");
    let old = dir.path().join("77.json");
    std::fs::write(&old, "").expect("write");
    File::options()
        .write(true)
        .open(&old)
        .expect("open")
        .set_modified(SystemTime::now() - FORGET_AFTER - Duration::from_secs(60))
        .expect("set_modified");
    std::fs::write(dir.path().join("78.json"), "").expect("write");

    let _held = OpenSession::open(dir.path(), 103, ThreadId::new()).expect("open");

    assert_eq!(
        file_names(dir.path()),
        vec!["103.json", "103.lock", "78.json"]
    );
}
