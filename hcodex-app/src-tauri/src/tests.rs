//! The backend's decisions, without a window and without a server: which binary and home it
//! picks, how the server's output becomes events, and how a request line is written.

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
        home_from(Some("/Users/me".into()), None),
        Some(PathBuf::from("/Users/me"))
    );
    assert_eq!(
        home_from(None, Some(r"C:\Users\Some User".into())),
        Some(PathBuf::from(r"C:\Users\Some User"))
    );
}

#[test]
fn home_prefers_home_when_both_are_set() {
    // Git Bash on Windows sets both; `HOME` is the one a user changes on purpose.
    assert_eq!(
        home_from(Some("/c/Users/me".into()), Some(r"C:\Users\me".into())),
        Some(PathBuf::from("/c/Users/me"))
    );
}

#[test]
fn home_is_unknown_when_neither_is_set() {
    assert_eq!(home_from(None, None), None);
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
        Path::new("/src/codex/hcodex-app/src-tauri"),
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
    let found = bin_candidates(None, Path::new("/src/app/src-tauri"), "hcodex.exe");
    assert_eq!(found.len(), 1);
    assert!(found[0].ends_with("codex-rs/target/release/hcodex.exe"));
}

#[test]
fn candidates_keep_a_home_with_spaces_and_diacritics() {
    let found = bin_candidates(
        Some(Path::new("/Users/Nghĩa Hiệp")),
        Path::new("/x"),
        "hcodex",
    );
    assert_eq!(
        found[0],
        PathBuf::from("/Users/Nghĩa Hiệp/.hcodex/bin/hcodex")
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

    let candidates = bin_candidates(Some(&home), Path::new("/nowhere/src-tauri"), exe);
    let picked = pick_codex_bin(None, candidates, Path::exists);
    let home_picked = pick_codex_home(None, Some(&home), Path::exists);
    std::fs::remove_dir_all(&home).unwrap();

    assert_eq!(picked, bin_dir.join(exe).display().to_string());
    assert_eq!(
        home_picked,
        Some(home.join(".hcodex").display().to_string())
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
    assert!(state.stdin.lock().unwrap().is_none());
    assert!(state.child.lock().unwrap().is_none());
}

// ------------------------------------------------------------------ workspace

#[test]
fn the_workspace_from_the_environment_wins() {
    assert_eq!(
        pick_cwd(
            Some("F:/PROJECT GIT/dự án".into()),
            Some(PathBuf::from("/elsewhere"))
        ),
        "F:/PROJECT GIT/dự án"
    );
}

#[test]
fn the_workspace_is_where_the_app_was_started() {
    assert_eq!(
        pick_cwd(None, Some(PathBuf::from("/Users/me/work"))),
        PathBuf::from("/Users/me/work").display().to_string()
    );
}

#[test]
fn the_workspace_falls_back_to_the_root() {
    assert_eq!(pick_cwd(None, None), "/");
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
