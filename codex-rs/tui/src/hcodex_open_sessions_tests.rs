use super::*;
use pretty_assertions::assert_eq;
use tempfile::tempdir;

fn file_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .expect("read_dir")
        .map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

fn record(thread_id: ThreadId) -> String {
    format!(r#"{{"thread_id":"{thread_id}"}}"#)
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
    // Dropping without `close` is what a crash leaves: the file, and no lock.
    drop(OpenSession::open(dir.path(), 101, thread_id).expect("open"));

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
    drop(OpenSession::open(dir.path(), 101, resumed).expect("open"));
    drop(OpenSession::open(dir.path(), 102, other).expect("open"));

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
    drop(OpenSession::open(dir.path(), 101, before).expect("open"));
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
