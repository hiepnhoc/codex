//! The backend's decisions, without a window and without a server: which binary and home it
//! picks, what it says when the server does not start, how the server's output becomes events,
//! how a request line is written, how a server is stopped, which folder a window opens and what
//! a start from the Dock is given.

use super::*;
use std::io::{self, Cursor, Read};

fn none(_: &Path) -> bool {
    false
}

fn lines_of(input: &[u8], keep_blank: bool) -> Vec<String> {
    let mut seen = Vec::new();
    forward_lines(Cursor::new(input.to_vec()), keep_blank, |l| seen.push(l));
    seen
}

// ------------------------------------------------------------------ home

#[test]
fn home_is_home_on_unix_and_userprofile_on_windows() {
    assert_eq!(
        home_from(Some("/Users/me".into()), None, false),
        Some(PathBuf::from("/Users/me"))
    );
    assert_eq!(
        home_from(None, Some(r"C:\Users\Some User".into()), true),
        Some(PathBuf::from(r"C:\Users\Some User"))
    );
}

#[test]
fn on_windows_userprofile_wins_over_a_home_set_for_other_tools() {
    // hcodex itself keeps `~/.hcodex` under `USERPROFILE`. A `HOME` that Git or SSH was
    // pointed at must not send the app looking for the harness somewhere else.
    assert_eq!(
        home_from(
            Some(r"D:\git-home".into()),
            Some(r"C:\Users\Some User".into()),
            true
        ),
        Some(PathBuf::from(r"C:\Users\Some User"))
    );
}

#[test]
fn off_windows_home_wins_when_both_are_set() {
    assert_eq!(
        home_from(Some("/Users/me".into()), Some("/elsewhere".into()), false),
        Some(PathBuf::from("/Users/me"))
    );
}

#[test]
fn the_other_variable_is_used_when_the_first_is_missing_or_empty() {
    assert_eq!(
        home_from(Some("/c/Users/me".into()), None, true),
        Some(PathBuf::from("/c/Users/me"))
    );
    assert_eq!(
        home_from(Some("/c/Users/me".into()), Some("".into()), true),
        Some(PathBuf::from("/c/Users/me"))
    );
    assert_eq!(
        home_from(Some("".into()), Some("/profile".into()), false),
        Some(PathBuf::from("/profile"))
    );
}

#[test]
fn home_is_unknown_when_neither_is_set() {
    assert_eq!(home_from(None, None, true), None);
    assert_eq!(home_from(None, None, false), None);
    assert_eq!(home_from(Some("".into()), Some("".into()), true), None);
}

// ------------------------------------------------------------------ binary

#[test]
fn the_binary_has_the_exe_suffix_only_on_windows() {
    assert_eq!(exe_name(true), "hcodex.exe");
    assert_eq!(exe_name(false), "hcodex");
}

#[test]
fn candidates_are_the_installed_harness_then_cargo_bin_then_the_checkout() {
    let found = bin_candidates(
        Some(Path::new("/Users/me")),
        Some(Path::new("/src/codex/hcodex-app/src-tauri")),
        "hcodex",
    );
    assert_eq!(
        found,
        vec![
            PathBuf::from("/Users/me/.hcodex/bin/hcodex"),
            PathBuf::from("/Users/me/.cargo/bin/hcodex"),
            PathBuf::from("/src/codex/hcodex-app/src-tauri/../../codex-rs/target/release/hcodex"),
        ]
    );
}

#[test]
fn without_a_home_only_the_checkout_build_is_a_candidate() {
    let found = bin_candidates(None, Some(Path::new("/src/app/src-tauri")), "hcodex.exe");
    assert_eq!(found.len(), 1);
    assert!(found[0].ends_with("codex-rs/target/release/hcodex.exe"));
}

#[test]
fn an_app_that_knows_no_checkout_looks_in_the_home_only() {
    // A released app: the checkout of the machine that built it is nobody else's.
    let found = bin_candidates(Some(Path::new("/Users/me")), None, "hcodex");
    assert_eq!(
        found,
        vec![
            PathBuf::from("/Users/me/.hcodex/bin/hcodex"),
            PathBuf::from("/Users/me/.cargo/bin/hcodex"),
        ]
    );
    assert!(bin_candidates(None, None, "hcodex").is_empty());
}

#[test]
fn a_build_for_working_on_the_app_knows_its_checkout_and_a_released_one_does_not() {
    assert_eq!(checkout_dir().is_some(), cfg!(debug_assertions));
}

#[test]
fn candidates_keep_a_home_with_spaces_and_diacritics() {
    let found = bin_candidates(
        Some(Path::new("/Users/Người Dùng")),
        Some(Path::new("/x")),
        "hcodex",
    );
    assert_eq!(
        found[0],
        PathBuf::from("/Users/Người Dùng/.hcodex/bin/hcodex")
    );
}

#[test]
fn codex_bin_from_the_environment_wins_even_when_it_does_not_exist() {
    let candidates = vec![PathBuf::from("/a/hcodex")];
    assert_eq!(
        pick_codex_bin(Some("/custom/hcodex".into()), candidates, |_| true),
        "/custom/hcodex"
    );
    assert_eq!(
        pick_codex_bin(Some("my-hcodex".into()), Vec::new(), none),
        "my-hcodex"
    );
}

#[test]
fn the_first_candidate_that_exists_is_used() {
    let candidates = vec![
        PathBuf::from("/a/hcodex"),
        PathBuf::from("/b/hcodex"),
        PathBuf::from("/c/hcodex"),
    ];
    let picked = pick_codex_bin(None, candidates.clone(), |p| p != Path::new("/a/hcodex"));
    assert_eq!(picked, "/b/hcodex");
    let picked = pick_codex_bin(None, candidates, |_| true);
    assert_eq!(picked, "/a/hcodex");
}

#[test]
fn hcodex_from_path_is_the_last_resort() {
    let candidates = vec![PathBuf::from("/a/hcodex"), PathBuf::from("/b/hcodex")];
    assert_eq!(pick_codex_bin(None, candidates, none), "hcodex");
    assert_eq!(pick_codex_bin(None, Vec::new(), |_| true), "hcodex");
}

#[test]
fn an_installed_harness_is_found_on_disk() {
    let home = std::env::temp_dir().join(format!("hcodex-app-test-{}", std::process::id()));
    let bin_dir = home.join(".hcodex").join("bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    let exe = exe_name(cfg!(windows));
    std::fs::write(bin_dir.join(exe), b"").unwrap();

    let candidates = bin_candidates(Some(&home), Some(Path::new("/nowhere/src-tauri")), exe);
    let picked = pick_codex_bin(None, candidates, Path::exists);
    let home_picked = pick_codex_home(None, Some(&home), Path::exists);
    std::fs::remove_dir_all(&home).unwrap();

    assert_eq!(picked, bin_dir.join(exe).display().to_string());
    assert_eq!(
        home_picked,
        Some(home.join(".hcodex").display().to_string())
    );
}

// ------------------------------------------------------------------ a server that does not start

fn not_found() -> io::Error {
    io::Error::new(io::ErrorKind::NotFound, "program not found")
}

#[test]
fn a_failed_start_says_where_the_app_looked_and_how_to_fix_it() {
    let choice = BinChoice {
        bin: "hcodex".into(),
        from_env: false,
        tried: vec![
            PathBuf::from("/Users/me/.hcodex/bin/hcodex"),
            PathBuf::from("/Users/me/.cargo/bin/hcodex"),
        ],
    };
    assert_eq!(
        spawn_error(&choice, &not_found()),
        "failed to start `hcodex app-server`: program not found. Looked in /Users/me/.hcodex/bin/hcodex, /Users/me/.cargo/bin/hcodex, then on PATH. Install hcodex, or set CODEX_BIN to where it is."
    );
}

#[test]
fn a_failed_start_of_the_program_codex_bin_names_says_so_and_lists_no_other_place() {
    let choice = BinChoice {
        bin: "/custom/hcodex".into(),
        from_env: true,
        tried: vec![PathBuf::from("/Users/me/.hcodex/bin/hcodex")],
    };
    assert_eq!(
        spawn_error(&choice, &not_found()),
        "failed to start `/custom/hcodex app-server`: program not found. That program is the one CODEX_BIN names."
    );
}

#[test]
fn a_failed_start_with_no_place_to_look_still_says_how_to_fix_it() {
    let choice = BinChoice {
        bin: "hcodex".into(),
        from_env: false,
        tried: Vec::new(),
    };
    assert_eq!(
        spawn_error(&choice, &not_found()),
        "failed to start `hcodex app-server`: program not found. Install hcodex, or set CODEX_BIN to where it is."
    );
}

// ------------------------------------------------------------------ CODEX_HOME

#[test]
fn codex_home_from_the_environment_wins() {
    assert_eq!(
        pick_codex_home(
            Some("/tmp/test-home".into()),
            Some(Path::new("/Users/me")),
            |_| true
        ),
        Some("/tmp/test-home".to_string())
    );
    assert_eq!(
        pick_codex_home(Some("/tmp/test-home".into()), None, none),
        Some("/tmp/test-home".to_string())
    );
}

#[test]
fn the_harness_home_is_used_when_it_exists() {
    let asked = std::cell::RefCell::new(Vec::new());
    let picked = pick_codex_home(None, Some(Path::new("/Users/me")), |p| {
        asked.borrow_mut().push(p.to_path_buf());
        true
    });
    // Joined the way the code joins it: the separator is the platform's.
    let expected = Path::new("/Users/me").join(".hcodex");
    assert_eq!(picked, Some(expected.display().to_string()));
    assert_eq!(*asked.borrow(), vec![expected]);
}

#[test]
fn no_home_is_passed_when_the_harness_home_is_missing() {
    // The binary then falls back to its own default, which is what a fresh machine needs.
    assert_eq!(
        pick_codex_home(None, Some(Path::new("/Users/me")), none),
        None
    );
    assert_eq!(pick_codex_home(None, None, |_| true), None);
}

// ------------------------------------------------------------------ server output

#[test]
fn every_line_of_the_rpc_stream_becomes_one_event() {
    let seen = lines_of(
        b"{\"id\":1,\"result\":{}}\n{\"method\":\"turn/started\"}\n",
        false,
    );
    assert_eq!(
        seen,
        vec!["{\"id\":1,\"result\":{}}", "{\"method\":\"turn/started\"}"]
    );
}

#[test]
fn a_last_line_without_a_newline_is_still_delivered() {
    assert_eq!(
        lines_of(b"{\"id\":1}\n{\"id\":2}", false),
        vec!["{\"id\":1}", "{\"id\":2}"]
    );
}

#[test]
fn windows_line_endings_are_stripped() {
    assert_eq!(
        lines_of(b"{\"id\":1}\r\n{\"id\":2}\r\n", false),
        vec!["{\"id\":1}", "{\"id\":2}"]
    );
}

#[test]
fn a_carriage_return_inside_a_line_is_kept() {
    assert_eq!(lines_of(b"a\rb\n", false), vec!["a\rb"]);
}

#[test]
fn blank_lines_are_dropped_from_the_rpc_stream() {
    assert_eq!(
        lines_of(b"\n  \n\t\r\n{\"id\":1}\n\n", false),
        vec!["{\"id\":1}"]
    );
}

#[test]
fn blank_lines_are_kept_in_the_log() {
    assert_eq!(
        lines_of(b"warn: a\n\n  indented\n", true),
        vec!["warn: a", "", "  indented"]
    );
}

#[test]
fn an_empty_stream_emits_nothing() {
    assert!(lines_of(b"", false).is_empty());
    assert!(lines_of(b"", true).is_empty());
}

#[test]
fn text_in_any_language_passes_through_unchanged() {
    let line = "{\"text\":\"Xin chào, đây là tiếng Việt 🚀\"}";
    assert_eq!(lines_of(format!("{line}\n").as_bytes(), false), vec![line]);
}

#[test]
fn a_line_that_is_not_utf8_does_not_end_the_stream() {
    // A console code page leaking into stderr (cp1258 "đ" is 0xF0) must not stop log forwarding,
    // and must not cut the lines after it.
    let mut input = b"before\n".to_vec();
    input.extend_from_slice(&[b'l', 0xF0, 0xFF, b'i', b'\n']);
    input.extend_from_slice(b"after\n");
    let seen = lines_of(&input, true);
    assert_eq!(seen.len(), 3);
    assert_eq!(seen[0], "before");
    assert_eq!(seen[1], "l\u{FFFD}\u{FFFD}i");
    assert_eq!(seen[2], "after");
}

#[test]
fn a_very_long_line_is_delivered_whole() {
    let line = "x".repeat(3 * 1024 * 1024);
    let seen = lines_of(format!("{line}\nnext\n").as_bytes(), false);
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].len(), line.len());
    assert_eq!(seen[1], "next");
}

/// Yields its text, then fails the way a pipe does when the other side dies.
struct Dying(Cursor<Vec<u8>>);

impl Read for Dying {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.0.read(buf)? {
            0 => Err(io::Error::new(io::ErrorKind::BrokenPipe, "server died")),
            n => Ok(n),
        }
    }
}

#[test]
fn a_read_error_ends_the_stream_after_the_complete_lines() {
    let mut seen = Vec::new();
    let reader = BufReader::new(Dying(Cursor::new(b"one\ntwo\nhalf".to_vec())));
    forward_lines(reader, false, |l| seen.push(l));
    assert_eq!(seen, vec!["one", "two"]);
}

// ------------------------------------------------------------------ requests to the server

#[test]
fn a_request_is_written_as_one_line() {
    let mut out = Vec::new();
    write_line(&mut out, "{\"id\":1,\"method\":\"initialize\"}").unwrap();
    assert_eq!(out, b"{\"id\":1,\"method\":\"initialize\"}\n");
}

#[test]
fn requests_follow_each_other_one_per_line() {
    let mut out = Vec::new();
    write_line(&mut out, "{\"id\":1}").unwrap();
    write_line(&mut out, "{\"id\":2,\"params\":{\"text\":\"tiếng Việt\"}}").unwrap();
    assert_eq!(
        String::from_utf8(out).unwrap(),
        "{\"id\":1}\n{\"id\":2,\"params\":{\"text\":\"tiếng Việt\"}}\n"
    );
}

/// Counts flushes, and can refuse to write.
#[derive(Default)]
struct Pipe {
    written: Vec<u8>,
    flushes: usize,
    broken: bool,
}

impl Write for Pipe {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.broken {
            return Err(io::Error::new(io::ErrorKind::BrokenPipe, "server gone"));
        }
        self.written.extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        self.flushes += 1;
        Ok(())
    }
}

#[test]
fn each_request_is_flushed_so_the_server_sees_it_at_once() {
    let mut pipe = Pipe::default();
    write_line(&mut pipe, "{\"id\":1}").unwrap();
    assert_eq!(pipe.flushes, 1);
    write_line(&mut pipe, "{\"id\":2}").unwrap();
    assert_eq!(pipe.flushes, 2);
}

#[test]
fn a_dead_server_is_an_error_not_a_panic() {
    let mut pipe = Pipe {
        broken: true,
        ..Pipe::default()
    };
    let error = write_line(&mut pipe, "{\"id\":1}").unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
    assert_eq!(pipe.flushes, 0);
}

#[test]
fn sending_without_a_server_is_refused() {
    let state = ServerState::default();
    assert!(state.lines.lock().unwrap().is_none());
    assert!(state.child.lock().unwrap().is_none());
    assert_eq!(
        send_line(None, "{\"id\":1}".to_string()),
        Err("app-server not running".to_string())
    );
}

#[test]
fn lines_reach_the_server_in_the_order_they_were_sent_and_its_input_is_closed_after_the_last() {
    let (lines, queued) = std::sync::mpsc::channel();
    for id in 1..=3 {
        assert_eq!(send_line(Some(&lines), format!("{{\"id\":{id}}}")), Ok(()));
    }
    // What `stop` does: with the last sender gone the writer ends.
    drop(lines);
    let mut pipe = Pipe::default();
    write_lines(&mut pipe, queued);
    assert_eq!(pipe.written, b"{\"id\":1}\n{\"id\":2}\n{\"id\":3}\n");
    assert_eq!(pipe.flushes, 3);
}

#[test]
fn a_server_that_takes_no_more_ends_its_writer_and_the_next_line_is_refused() {
    let (lines, queued) = std::sync::mpsc::channel();
    assert_eq!(send_line(Some(&lines), "{\"id\":1}".to_string()), Ok(()));
    let dead = Pipe {
        broken: true,
        ..Pipe::default()
    };
    // Returns although the sender is still there: the first write failed.
    write_lines(dead, queued);
    assert_eq!(
        send_line(Some(&lines), "{\"id\":2}".to_string()),
        Err("app-server no longer reads its input".to_string())
    );
}

/// A server that reads nothing: every write waits until `go` is dropped or sent to.
struct Stuck {
    go: std::sync::mpsc::Receiver<()>,
    written: Arc<Mutex<Vec<u8>>>,
}

impl Write for Stuck {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let _ = self.go.recv();
        self.written.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[test]
fn sending_does_not_wait_for_a_server_that_reads_nothing() {
    let (release, go) = std::sync::mpsc::channel();
    let written = Arc::new(Mutex::new(Vec::new()));
    let (lines, queued) = std::sync::mpsc::channel();
    let stuck = Stuck {
        go,
        written: Arc::clone(&written),
    };
    let writer = std::thread::spawn(move || write_lines(stuck, queued));

    // All of these return while the writer is still held up on the first of them.
    for id in 1..=50 {
        assert_eq!(send_line(Some(&lines), format!("{id}")), Ok(()));
    }
    assert!(written.lock().unwrap().is_empty());

    // The server reads again: nothing was lost, and nothing changed places.
    drop(release);
    drop(lines);
    writer.join().unwrap();
    let expected: String = (1..=50).map(|id| format!("{id}\n")).collect();
    assert_eq!(String::from_utf8(written.lock().unwrap().clone()).unwrap(), expected);
}

#[test]
fn stopping_ends_the_writer_which_closes_the_servers_input() {
    let state = ServerState::default();
    let (lines, queued) = std::sync::mpsc::channel();
    let writer = std::thread::spawn(move || write_lines(Pipe::default(), queued));
    *state.lines.lock().unwrap() = Some(lines);
    stop(&state);
    writer.join().unwrap();
    assert_eq!(
        send_line(state.lines.lock().unwrap().as_ref(), "{}".to_string()),
        Err("app-server not running".to_string())
    );
}

#[test]
fn a_lock_is_taken_even_after_the_thread_that_had_it_panicked() {
    let shared = Arc::new(Mutex::new(7));
    let held = Arc::clone(&shared);
    let _ = std::thread::spawn(move || {
        let _guard = held.lock().unwrap();
        panic!("with the lock held");
    })
    .join();
    assert!(shared.is_poisoned());
    assert_eq!(*lock(&shared), 7);
}

// ------------------------------------------------------------------ one server at a time

#[test]
fn a_server_is_the_current_one_until_another_start_or_a_stop() {
    let state = ServerState::default();
    // What `start_server` does after the spawn.
    let first = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    assert!(still_current(&state.generation, first));

    // The page was loaded again: the old server is stopped, a new one started.
    stop(&state);
    assert!(!still_current(&state.generation, first));
    let second = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    assert!(still_current(&state.generation, second));
    assert!(!still_current(&state.generation, first));
}

#[test]
fn a_server_stopped_on_purpose_is_no_longer_current_so_its_end_is_not_a_crash() {
    let state = ServerState::default();
    let mine = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    stop(&state);
    assert!(!still_current(&state.generation, mine));
}

#[test]
fn stopping_when_nothing_runs_is_harmless() {
    let state = ServerState::default();
    stop(&state);
    stop(&state);
    assert!(state.child.lock().unwrap().is_none());
}

/// A process that ends by itself after being asked `exits_after` times, if ever.
struct Process {
    exits_after: Option<usize>,
    asked: usize,
    killed: bool,
}

impl Stoppable for Process {
    fn exited(&mut self) -> bool {
        self.asked += 1;
        self.exits_after.is_some_and(|n| self.asked > n)
    }
    fn kill(&mut self) {
        self.killed = true;
    }
}

const GRACE: Duration = Duration::from_millis(1500);
const STEP: Duration = Duration::from_millis(50);

#[test]
fn a_server_that_ends_by_itself_is_not_killed_and_not_waited_for_longer() {
    let mut process = Process {
        exits_after: Some(3),
        asked: 0,
        killed: false,
    };
    let mut slept = Vec::new();
    assert!(end_gently(&mut process, GRACE, STEP, |d| slept.push(d)));
    assert!(!process.killed);
    assert_eq!(slept, vec![STEP; 3]);
}

#[test]
fn a_server_that_is_already_gone_costs_no_wait() {
    let mut process = Process {
        exits_after: Some(0),
        asked: 0,
        killed: false,
    };
    let mut slept = 0;
    assert!(end_gently(&mut process, GRACE, STEP, |_| slept += 1));
    assert_eq!(slept, 0);
    assert!(!process.killed);
}

#[test]
fn a_server_that_does_not_end_is_killed_once_the_grace_is_over() {
    let mut process = Process {
        exits_after: None,
        asked: 0,
        killed: false,
    };
    let mut slept = Duration::ZERO;
    assert!(!end_gently(&mut process, GRACE, STEP, |d| slept += d));
    assert!(process.killed);
    // The whole grace, and no longer.
    assert_eq!(slept, GRACE);
}

#[test]
fn the_grace_the_app_gives_is_short_enough_for_closing_a_window() {
    assert!(STOP_GRACE <= Duration::from_secs(2));
    assert!(STOP_STEP < STOP_GRACE);
}

// ------------------------------------------------------------------ workspace

#[test]
fn the_workspace_from_the_environment_wins() {
    assert_eq!(
        pick_cwd(
            Some("F:/PROJECT GIT/dự án".into()),
            Some(PathBuf::from("/elsewhere")),
            &[],
            false
        ),
        "F:/PROJECT GIT/dự án"
    );
    // Even over a folder that would say nothing.
    assert_eq!(
        pick_cwd(Some("/work/app".into()), Some(PathBuf::from("/")), &[], false),
        "/work/app"
    );
}

#[test]
fn the_workspace_is_where_the_app_was_started() {
    assert_eq!(
        pick_cwd(None, Some(PathBuf::from("/Users/me/work")), &[], false),
        PathBuf::from("/Users/me/work").display().to_string()
    );
}

#[test]
fn an_empty_variable_counts_as_not_set() {
    assert_eq!(
        pick_cwd(
            Some(String::new()),
            Some(PathBuf::from("/Users/me/work")),
            &[],
            false
        ),
        PathBuf::from("/Users/me/work").display().to_string()
    );
}

#[test]
fn a_start_in_a_root_names_no_workspace() {
    // macOS starts an app from the Dock or Finder in `/`.
    assert_eq!(pick_cwd(None, Some(PathBuf::from("/")), &[], false), "");
    assert_eq!(pick_cwd(None, None, &[], false), "");
}

#[cfg(windows)]
#[test]
fn a_start_in_the_root_of_a_drive_names_no_workspace() {
    assert_eq!(pick_cwd(None, Some(PathBuf::from(r"C:\")), &[], true), "");
    assert_eq!(
        pick_cwd(None, Some(PathBuf::from(r"F:\proj")), &[], true),
        r"F:\proj"
    );
}

#[test]
fn a_start_in_the_apps_own_folder_names_no_workspace() {
    // An installer's shortcut starts the app in the folder it was installed to.
    let own = PathBuf::from("/Applications/hcodex.app/Contents/MacOS");
    assert_eq!(
        pick_cwd(None, Some(own.clone()), &[own.clone()], false),
        ""
    );
    // A folder beside it is a workspace like any other.
    assert_eq!(
        pick_cwd(None, Some(PathBuf::from("/Applications/other")), &[own], false),
        PathBuf::from("/Applications/other").display().to_string()
    );
}

#[test]
fn on_windows_the_apps_folder_is_the_same_folder_whatever_its_case() {
    let installed = PathBuf::from(r"C:\Users\Some User\AppData\Local\hcodex");
    let started_in = PathBuf::from(r"c:\users\some user\appdata\local\HCODEX");
    assert_eq!(
        pick_cwd(None, Some(started_in.clone()), &[installed.clone()], true),
        ""
    );
    // Off Windows two such names are two folders.
    assert_eq!(
        pick_cwd(None, Some(started_in.clone()), &[installed], false),
        started_in.display().to_string()
    );
}

#[test]
fn a_start_in_a_system_folder_names_no_workspace() {
    let system = vec![
        PathBuf::from(r"C:\Windows\System32"),
        PathBuf::from(r"C:\Windows"),
    ];
    assert_eq!(
        pick_cwd(
            None,
            Some(PathBuf::from(r"C:\WINDOWS\system32")),
            &system,
            true
        ),
        ""
    );
}

// ------------------------------------------------------------------ a start from the Dock

#[test]
fn the_path_of_a_dock_start_is_bare_and_a_terminals_is_not() {
    assert!(path_is_bare("/usr/bin:/bin:/usr/sbin:/sbin"));
    assert!(path_is_bare(""));
    assert!(!path_is_bare("/opt/homebrew/bin:/usr/bin:/bin"));
    assert!(!path_is_bare("/usr/bin:/usr/local/bin:/bin"));
    // A folder that only looks like one of them does not count.
    assert!(path_is_bare("/usr/local/bin-old:/usr/bin"));
}

#[test]
fn only_what_the_shell_printed_between_the_marks_is_read() {
    let output = "Welcome back!\nPATH=/greeting/bin\n__M__PATH=/opt/homebrew/bin:/usr/bin\nLANG=vi_VN.UTF-8\nLC_CTYPE=UTF-8\nHOME=/Users/me\nSECRET_TOKEN=abc\n__M__% \n";
    assert_eq!(
        parse_shell_env(output, "__M__"),
        vec![
            ("PATH".to_string(), "/opt/homebrew/bin:/usr/bin".to_string()),
            ("LANG".to_string(), "vi_VN.UTF-8".to_string()),
            ("LC_CTYPE".to_string(), "UTF-8".to_string()),
        ]
    );
}

#[test]
fn nothing_is_read_when_the_shell_did_not_print_both_marks() {
    assert!(parse_shell_env("PATH=/x\n", "__M__").is_empty());
    assert!(parse_shell_env("__M__PATH=/x\n", "__M__").is_empty());
    assert!(parse_shell_env("", "__M__").is_empty());
}

#[test]
fn an_empty_value_and_a_line_that_is_no_variable_are_left_out() {
    let output = "__M__PATH=\nLANG=\nthis line has no equals sign\nLC_ALL=C.UTF-8\n__M__";
    assert_eq!(
        parse_shell_env(output, "__M__"),
        vec![("LC_ALL".to_string(), "C.UTF-8".to_string())]
    );
}

#[test]
fn a_value_keeps_the_equals_signs_inside_it() {
    assert_eq!(
        parse_shell_env("__M__PATH=/a=b:/c\n__M__", "__M__"),
        vec![("PATH".to_string(), "/a=b:/c".to_string())]
    );
}

#[test]
fn the_servers_environment_is_what_the_login_shell_has() {
    let from_shell = vec![
        ("PATH".to_string(), "/opt/homebrew/bin:/usr/bin".to_string()),
        ("LANG".to_string(), "vi_VN.UTF-8".to_string()),
    ];
    assert_eq!(
        dock_env(
            Some("/usr/bin:/bin"),
            None,
            Some(Path::new("/Users/me")),
            from_shell.clone()
        ),
        from_shell
    );
}

#[test]
fn without_an_answer_from_the_shell_the_usual_folders_go_in_front_of_the_bare_path() {
    assert_eq!(
        dock_env(
            Some("/usr/bin:/bin"),
            None,
            Some(Path::new("/Users/me")),
            Vec::new()
        ),
        vec![
            (
                "PATH".to_string(),
                "/Users/me/.hcodex/bin:/Users/me/.local/bin:/Users/me/.cargo/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin".to_string()
            ),
            ("LANG".to_string(), "en_US.UTF-8".to_string()),
        ]
    );
}

#[test]
fn without_a_home_or_a_path_the_usual_system_folders_are_still_there() {
    assert_eq!(
        dock_env(None, None, None, Vec::new())[0],
        (
            "PATH".to_string(),
            "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin".to_string()
        )
    );
}

#[test]
fn a_locale_is_added_only_when_neither_the_app_nor_the_shell_has_one() {
    let names = |env: Vec<(String, String)>| -> Vec<String> {
        env.into_iter().map(|(name, _)| name).collect()
    };
    let shell_path = vec![("PATH".to_string(), "/x".to_string())];
    // The app already has one.
    assert_eq!(
        names(dock_env(None, Some("vi_VN.UTF-8"), None, shell_path.clone())),
        vec!["PATH"]
    );
    // An empty one is none.
    assert_eq!(
        names(dock_env(None, Some(""), None, shell_path.clone())),
        vec!["PATH", "LANG"]
    );
    // The shell sets the character type its own way.
    let mut with_ctype = shell_path;
    with_ctype.push(("LC_CTYPE".to_string(), "UTF-8".to_string()));
    assert_eq!(
        names(dock_env(None, None, None, with_ctype)),
        vec!["PATH", "LC_CTYPE"]
    );
}

/// Hands out its text a few bytes at a time.
struct Trickle {
    text: Vec<u8>,
    at: usize,
    step: usize,
}

impl Read for Trickle {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.step.min(self.text.len() - self.at).min(buf.len());
        buf[..n].copy_from_slice(&self.text[self.at..self.at + n]);
        self.at += n;
        Ok(n)
    }
}

#[test]
fn the_shells_answer_is_read_to_the_mark_that_ends_it_not_to_the_end_of_its_output() {
    // A program the start files left running would keep the output open: what comes after
    // the second mark is never waited for.
    let text = b"hello\n__M__PATH=/a\nLANG=C\n__M__and then a daemon talks for ever";
    let mut shell = Trickle {
        text: text.to_vec(),
        at: 0,
        step: 3,
    };
    let read = read_to_second_mark(&mut shell, "__M__");
    let read = String::from_utf8(read).unwrap();
    assert!(read.starts_with("hello\n__M__PATH=/a\nLANG=C\n__M__"), "{read:?}");
    // Three bytes at a time, the mark came in pieces; no more than the piece that ended it was read.
    assert!(read.len() <= "hello\n__M__PATH=/a\nLANG=C\n__M__".len() + 2, "{read:?}");
    assert_eq!(
        parse_shell_env(&read, "__M__"),
        vec![("PATH".to_string(), "/a".to_string()), ("LANG".to_string(), "C".to_string())]
    );
}

#[test]
fn a_shell_that_never_prints_the_second_mark_is_read_to_its_end() {
    assert_eq!(read_to_second_mark(Cursor::new(b"__M__PATH=/a\n".to_vec()), "__M__"), b"__M__PATH=/a\n");
    assert_eq!(read_to_second_mark(Cursor::new(Vec::new()), "__M__"), b"");
    // A mark is not counted twice because the text around it was read in two goes.
    let mut shell = Trickle {
        text: b"__M__M__PATH=/a\n".to_vec(),
        at: 0,
        step: 1,
    };
    assert_eq!(read_to_second_mark(&mut shell, "__M__"), b"__M__M__PATH=/a\n");
}

#[test]
fn a_shell_that_cannot_be_started_gives_no_environment() {
    assert_eq!(
        login_shell_env(
            "/nowhere/there-is-no-such-shell",
            Duration::from_millis(200)
        ),
        None
    );
}

#[cfg(unix)]
#[test]
fn a_real_shell_reports_its_path_between_the_marks() {
    let output = login_shell_env("/bin/sh", Duration::from_secs(5)).expect("sh did not answer");
    let env = parse_shell_env(&output, ENV_MARK);
    assert!(
        env.iter().any(|(name, value)| name == "PATH" && !value.is_empty()),
        "no PATH in {output:?}"
    );
}

#[test]
fn off_macos_the_server_is_given_nothing_extra() {
    if !cfg!(target_os = "macos") {
        assert!(extra_env().is_empty());
    }
}

// ------------------------------------------------------------------ what the webview receives

#[test]
fn server_info_reaches_the_webview_with_the_field_names_it_reads() {
    // src/lib/transport.ts declares `{ codex_bin, codex_home, pid }`.
    let info = ServerInfo {
        codex_bin: "C:/Users/me/.hcodex/bin/hcodex.exe".into(),
        codex_home: None,
        pid: 4242,
    };
    assert_eq!(
        serde_json::to_value(&info).unwrap(),
        serde_json::json!({ "codex_bin": "C:/Users/me/.hcodex/bin/hcodex.exe", "codex_home": null, "pid": 4242 })
    );
}

// ------------------------------------------------------------------ closing the window

fn guard(unsaved: bool) -> CloseGuard {
    CloseGuard {
        unsaved,
        stopped: None,
    }
}

#[test]
fn a_window_with_nothing_unsaved_closes_at_once() {
    // Also the window of a page that never loaded: it never said it had anything.
    assert!(!CloseGuard::default().stops(Instant::now()));
    assert!(!guard(false).stops(Instant::now()));
}

#[test]
fn a_window_with_unsaved_edits_stays_for_the_page_to_ask() {
    assert!(guard(true).stops(Instant::now()));
}

#[test]
fn a_second_request_closes_the_window_of_a_page_that_did_not_answer() {
    let mut close = guard(true);
    let first = Instant::now();
    assert!(close.stops(first));
    assert!(!close.stops(first + Duration::from_secs(2)));
}

#[test]
fn a_double_click_on_the_close_button_is_one_request() {
    let mut close = guard(true);
    let first = Instant::now();
    assert!(close.stops(first));
    assert!(close.stops(first + Duration::from_millis(200)));
    // The time runs from the first click, so clicking on closes a dead page all the same.
    assert!(!close.stops(first + Duration::from_millis(600)));
}

#[test]
fn a_request_long_after_the_last_one_is_a_first_one_again() {
    let mut close = guard(true);
    let first = Instant::now();
    assert!(close.stops(first));
    assert!(close.stops(first + Duration::from_secs(60)));
    assert!(!close.stops(first + Duration::from_secs(62)));
}

#[test]
fn a_page_that_heard_the_request_keeps_its_window_until_it_closes_it() {
    let mut close = guard(true);
    let first = Instant::now();
    assert!(close.stops(first));
    close.heard();
    // The question is on screen; another click on the close button does not answer it.
    assert!(close.stops(first + Duration::from_secs(2)));
    // The page died with the question on screen: it does not hear this one.
    assert!(!close.stops(first + Duration::from_secs(4)));
}

#[test]
fn edits_that_were_saved_meanwhile_stop_nothing() {
    let mut close = guard(true);
    let first = Instant::now();
    assert!(close.stops(first));
    close.unsaved = false;
    assert!(!close.stops(first + Duration::from_millis(100)));
}

// ------------------------------------------------------------------ notifications

#[test]
fn an_installed_app_is_known_by_its_start_menu_shortcut() {
    let menus = [PathBuf::from("roaming"), PathBuf::from("all-users")];
    let programs = |menu: &str| Path::new(menu).join(r"Microsoft\Windows\Start Menu\Programs");
    let only = |there: PathBuf| has_shortcut(&menus, "hcodex", move |path| path == there);

    assert!(only(programs("roaming").join("hcodex.lnk")));
    assert!(only(
        programs("all-users").join("hcodex").join("hcodex.lnk")
    ));
}

#[test]
fn a_copy_that_was_never_installed_is_not_known() {
    let menus = [PathBuf::from("roaming")];
    assert!(!has_shortcut(&menus, "hcodex", none));
    // Another program's shortcut says nothing of this one.
    assert!(!has_shortcut(&menus, "hcodex", |path| path.ends_with("codex.lnk")));
    assert!(!has_shortcut(&[], "hcodex", |_| true));
}
