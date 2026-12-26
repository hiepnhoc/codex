//! hcodex: which sessions were left without being closed.
//!
//! When an IDE crashes it takes every terminal with it, and the session files do not say which
//! sessions were open at that moment: a session idle at its prompt looks the same as one that
//! was quit. So each running hcodex keeps two small files under `<home>/open-sessions/`, named
//! after its process id: `<pid>.json` holds the session it shows, and `<pid>.lock` is held
//! locked for as long as the process lives. A normal exit removes both. After a crash, a kill,
//! or a terminal closed without quitting, the files stay and the lock is gone: that session
//! was interrupted. A record whose lock is still held belongs to a session open in another
//! terminal.
//!
//! The lock, not the process id, says whether the owner is alive, so a process id that the
//! system reuses after a restart cannot make a dead session look open.
//!
//! The lock has a file of its own because a lock on Windows is not advisory: while one handle
//! holds it, no other handle reads or writes the locked file, the owner's second handle
//! included. With the lock on the record itself, no record was ever written there.

use std::collections::HashMap;
use std::fs::File;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
#[cfg(not(test))]
use std::sync::Mutex;
use std::time::Duration;
use std::time::SystemTime;

use codex_protocol::ThreadId;
use serde::Deserialize;
use serde::Serialize;

use crate::app::AppExitInfo;
use crate::app::ExitReason;

const DIR_NAME: &str = "open-sessions";

/// An interrupted session that nobody resumed stops being marked after this long.
const FORGET_AFTER: Duration = Duration::from_secs(7 * 24 * 60 * 60);

const INTERRUPTED_MARK: &str = "[bị ngắt] ";
const OPEN_ELSEWHERE_MARK: &str = "[đang mở] ";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum OpenState {
    /// The process that showed this session is gone and did not exit normally.
    Interrupted,
    /// Another running hcodex shows this session.
    OpenElsewhere,
}

#[derive(Deserialize, Serialize)]
struct Record {
    thread_id: String,
}

/// The files of one running process. Dropping it releases the lock and leaves the files, which
/// is what a crash does; `close` removes them.
pub(crate) struct OpenSession {
    path: PathBuf,
    lock: File,
}

fn lock_path(record: &Path) -> PathBuf {
    record.with_extension("lock")
}

impl OpenSession {
    /// Records that process `pid` now shows `thread_id`, and clears what earlier processes
    /// left behind for the same session: resuming it is what the mark was for.
    pub(crate) fn open(dir: &Path, pid: u32, thread_id: ThreadId) -> std::io::Result<Self> {
        std::fs::create_dir_all(dir)?;
        let path = dir.join(format!("{pid}.json"));
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(lock_path(&path))?;
        // Files left by a dead process with the same id are taken over; ones held by a live
        // process cannot exist, since the id is ours.
        lock.try_lock().map_err(std::io::Error::other)?;
        let mut session = Self { path, lock };
        session.show(thread_id)?;
        forget(dir, pid, Some(thread_id));
        Ok(session)
    }

    /// Replaces the recorded session, for a process that moves to another one.
    pub(crate) fn show(&mut self, thread_id: ThreadId) -> std::io::Result<()> {
        let record = serde_json::to_vec(&Record {
            thread_id: thread_id.to_string(),
        })?;
        let mut writer = File::create(&self.path)?;
        writer.write_all(&record)?;
        writer.flush()
    }

    /// A normal exit: the session was closed on purpose.
    pub(crate) fn close(self) {
        let Self { path, lock } = self;
        drop(lock);
        remove(&path);
    }
}

/// The state of every session recorded in `dir` by a process other than `own_pid`.
pub(crate) fn open_states(dir: &Path, own_pid: u32) -> HashMap<ThreadId, OpenState> {
    let mut states = HashMap::new();
    for (path, pid) in record_files(dir) {
        if pid == own_pid {
            continue;
        }
        let Some((thread_id, state)) = read_record(&path) else {
            continue;
        };
        // A session open somewhere wins over an older interrupted record of it.
        let known = states.entry(thread_id).or_insert(state);
        if state == OpenState::OpenElsewhere {
            *known = state;
        }
    }
    states
}

/// Removes dead records that are too old to matter and, with `resumed`, dead records of that
/// session. A dead record that cannot be read names no session, so only its age removes it.
fn forget(dir: &Path, own_pid: u32, resumed: Option<ThreadId>) {
    for (path, pid) in record_files(dir) {
        if pid == own_pid || owner_state(&path) != Some(OpenState::Interrupted) {
            continue;
        }
        let old = std::fs::metadata(&path)
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| SystemTime::now().duration_since(modified).ok())
            .is_some_and(|age| age > FORGET_AFTER);
        if old || (resumed.is_some() && recorded_session(&path) == resumed) {
            remove(&path);
        }
    }
}

fn remove(record: &Path) {
    let _ = std::fs::remove_file(record);
    let _ = std::fs::remove_file(lock_path(record));
}

fn record_files(dir: &Path) -> Vec<(PathBuf, u32)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            let pid = path
                .file_name()?
                .to_str()?
                .strip_suffix(".json")?
                .parse()
                .ok()?;
            Some((path, pid))
        })
        .collect()
}

fn read_record(path: &Path) -> Option<(ThreadId, OpenState)> {
    let state = owner_state(path)?;
    Some((recorded_session(path)?, state))
}

/// Whether the process that wrote the record at `path` still runs.
fn owner_state(path: &Path) -> Option<OpenState> {
    // A record written before the lock had a file of its own is locked itself.
    let lock = File::open(lock_path(path))
        .or_else(|_| File::open(path))
        .ok()?;
    // A shared lock is refused only while the owner holds its exclusive one, and two readers
    // never get in each other's way.
    match lock.try_lock_shared() {
        Ok(()) => Some(OpenState::Interrupted),
        Err(std::fs::TryLockError::WouldBlock) => Some(OpenState::OpenElsewhere),
        Err(std::fs::TryLockError::Error(_)) => None,
    }
}

fn recorded_session(path: &Path) -> Option<ThreadId> {
    let record: Record = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    ThreadId::from_string(&record.thread_id).ok()
}

/// What the picker puts in front of a session's line.
pub(crate) fn mark(state: OpenState) -> &'static str {
    match state {
        OpenState::Interrupted => INTERRUPTED_MARK,
        OpenState::OpenElsewhere => OPEN_ELSEWHERE_MARK,
    }
}

// What follows ties the above to this process.

struct Current {
    dir: PathBuf,
    session: Option<OpenSession>,
}

#[cfg(not(test))]
fn with_current<T>(f: impl FnOnce(&mut Option<Current>) -> T) -> Option<T> {
    static CURRENT: Mutex<Option<Current>> = Mutex::new(None);
    CURRENT.lock().ok().map(|mut current| f(&mut current))
}

/// The tests run many apps in one process, each with a home of its own on its own thread.
#[cfg(test)]
fn with_current<T>(f: impl FnOnce(&mut Option<Current>) -> T) -> Option<T> {
    thread_local! {
        static CURRENT: std::cell::RefCell<Option<Current>> = const { std::cell::RefCell::new(None) };
    }
    CURRENT.with_borrow_mut(|current| Some(f(current)))
}

/// Called when this process starts showing a session. Failing to record it only costs the
/// mark, so errors are dropped.
pub(crate) fn showing(codex_home: &Path, thread_id: ThreadId) {
    let dir = codex_home.join(DIR_NAME);
    let pid = std::process::id();
    with_current(|current| {
        if let Some(Current {
            dir: known,
            session: Some(session),
        }) = current
            && *known == dir
        {
            let _ = session.show(thread_id);
            forget(&dir, pid, Some(thread_id));
            return;
        }
        let session = OpenSession::open(&dir, pid, thread_id).ok();
        *current = Some(Current { dir, session });
    });
}

/// Called with how the TUI ended. Only an exit the user asked for closes the session: after a
/// fatal error it is as interrupted as after a crash.
pub(crate) fn exited(result: &std::io::Result<AppExitInfo>) {
    if result
        .as_ref()
        .is_ok_and(|info| !matches!(info.exit_reason, ExitReason::Fatal(_)))
    {
        closed_normally();
    }
}

fn closed_normally() {
    with_current(|current| {
        if let Some(session) = current.as_mut().and_then(|current| current.session.take()) {
            session.close();
        }
    });
}

/// Puts the mark of an interrupted or elsewhere-open session in front of each row's text.
/// `rows` yields a row's session, its preview and its name.
pub(crate) fn mark_rows<'a>(
    rows: impl Iterator<Item = (Option<ThreadId>, &'a mut String, &'a mut Option<String>)>,
) {
    let dir = with_current(|current| current.as_ref().map(|current| current.dir.clone()))
        .flatten()
        .or_else(|| {
            codex_utils_home_dir::find_codex_home()
                .ok()
                .map(|home| home.as_path().join(DIR_NAME))
        });
    let Some(dir) = dir else {
        return;
    };
    let states = open_states(&dir, std::process::id());
    if states.is_empty() {
        return;
    }
    for (thread_id, preview, name) in rows {
        let Some(state) = thread_id.and_then(|thread_id| states.get(&thread_id)) else {
            continue;
        };
        let mark = mark(*state);
        if !preview.starts_with(mark) {
            preview.insert_str(0, mark);
        }
        if let Some(name) = name
            && !name.starts_with(mark)
        {
            name.insert_str(0, mark);
        }
    }
}

#[cfg(test)]
#[path = "hcodex_open_sessions_tests.rs"]
mod tests;
