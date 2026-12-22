use super::*;
use pretty_assertions::assert_eq;
use tempfile::tempdir;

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
    assert!(!dir.path().join("101.json").exists());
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
