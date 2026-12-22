//! hcodex: which sessions were left without being closed.
//!
//! When an IDE crashes it takes every terminal with it, and the session files do not say which
//! sessions were open at that moment: a session idle at its prompt looks the same as one that
//! was quit. So each running hcodex keeps one small file under `<home>/open-sessions/`, named
//! after its process id, holding the session it shows, and holds a lock on that file for as
//! long as it lives. A normal exit removes the file. After a crash, a kill, or a terminal
//! closed without quitting, the file stays and its lock is gone: that session was interrupted.
//! A file whose lock is still held belongs to a session open in another terminal.
//!
//! The lock, not the process id, says whether the owner is alive, so a process id that the
//! system reuses after a restart cannot make a dead session look open.

use std::collections::HashMap;
use std::fs::File;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::time::Duration;
use std::time::SystemTime;

use codex_protocol::ThreadId;
use serde::Deserialize;
use serde::Serialize;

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

/// The file of one running process. Dropping it releases the lock and leaves the file, which
/// is what a crash does; `close` removes it.
pub(crate) struct OpenSession {
    path: PathBuf,
    file: File,
}

impl OpenSession {
    /// Records that process `pid` now shows `thread_id`, and clears what earlier processes
    /// left behind for the same session: resuming it is what the mark was for.
    pub(crate) fn open(dir: &Path, pid: u32, thread_id: ThreadId) -> std::io::Result<Self> {
        std::fs::create_dir_all(dir)?;
        let path = dir.join(format!("{pid}.json"));
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&path)?;
        // A file left by a dead process with the same id is taken over; one held by a live
        // process cannot exist, since the id is ours.
        file.try_lock().map_err(std::io::Error::other)?;
        let mut session = Self { path, file };
        session.show(thread_id)?;
        forget(dir, pid, Some(thread_id));
        Ok(session)
    }

    /// Replaces the recorded session, for a process that moves to another one.
    pub(crate) fn show(&mut self, thread_id: ThreadId) -> std::io::Result<()> {
        let record = serde_json::to_vec(&Record {
            thread_id: thread_id.to_string(),
        })?;
        // Written through a second handle so that the locked one never has to seek.
        let mut writer = OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&self.path)?;
        writer.write_all(&record)?;
        writer.flush()
    }

    /// A normal exit: the session was closed on purpose.
    pub(crate) fn close(self) {
        let Self { path, file } = self;
        drop(file);
        let _ = std::fs::remove_file(path);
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
/// session.
fn forget(dir: &Path, own_pid: u32, resumed: Option<ThreadId>) {
    for (path, pid) in record_files(dir) {
        if pid == own_pid {
            continue;
        }
        let Some((thread_id, OpenState::Interrupted)) = read_record(&path) else {
            continue;
        };
        let old = std::fs::metadata(&path)
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| SystemTime::now().duration_since(modified).ok())
            .is_some_and(|age| age > FORGET_AFTER);
        if old || resumed == Some(thread_id) {
            let _ = std::fs::remove_file(path);
        }
    }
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
    let file = File::open(path).ok()?;
    // A shared lock is refused only while the owner holds its exclusive one, and two readers
    // never get in each other's way.
    let state = match file.try_lock_shared() {
        Ok(()) => OpenState::Interrupted,
        Err(std::fs::TryLockError::WouldBlock) => OpenState::OpenElsewhere,
        Err(std::fs::TryLockError::Error(_)) => return None,
    };
    let record: Record = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let thread_id = ThreadId::from_string(&record.thread_id).ok()?;
    Some((thread_id, state))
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

fn current() -> &'static Mutex<Option<Current>> {
    static CURRENT: OnceLock<Mutex<Option<Current>>> = OnceLock::new();
    CURRENT.get_or_init(|| Mutex::new(None))
}

/// Called when this process starts showing a session. Failing to record it only costs the
/// mark, so errors are dropped.
pub(crate) fn showing(codex_home: &Path, thread_id: ThreadId) {
    let Ok(mut current) = current().lock() else {
        return;
    };
    let dir = codex_home.join(DIR_NAME);
    let reuse = current
        .as_ref()
        .is_some_and(|current| current.dir == dir && current.session.is_some());
    if reuse {
        if let Some(session) = current
            .as_mut()
            .and_then(|current| current.session.as_mut())
        {
            let _ = session.show(thread_id);
            forget(&dir, std::process::id(), Some(thread_id));
        }
        return;
    }
    let session = OpenSession::open(&dir, std::process::id(), thread_id).ok();
    *current = Some(Current { dir, session });
}

/// Called when this process exits the way the user asked it to.
pub(crate) fn closed_normally() {
    let Ok(mut current) = current().lock() else {
        return;
    };
    if let Some(session) = current.as_mut().and_then(|current| current.session.take()) {
        session.close();
    }
}

/// Puts the mark of an interrupted or elsewhere-open session in front of each row's text.
/// `rows` yields a row's session, its preview and its name.
pub(crate) fn mark_rows<'a>(
    rows: impl Iterator<Item = (Option<ThreadId>, &'a mut String, &'a mut Option<String>)>,
) {
    let dir = current()
        .lock()
        .ok()
        .and_then(|current| current.as_ref().map(|current| current.dir.clone()))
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
