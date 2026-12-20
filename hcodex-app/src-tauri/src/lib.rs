//! Tauri backend: spawns `codex app-server` (stdio JSONL transport) and bridges
//! JSON-RPC lines between the webview and the child process.
//!
//! Webview -> Rust: `rpc_send(line)` writes one JSON line to app-server stdin.
//! Rust -> Webview: every stdout line is emitted as the `codex-rpc` event.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
struct ServerState {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<std::process::ChildStdin>>,
}

#[derive(Serialize, Clone)]
struct ServerInfo {
    codex_bin: String,
    codex_home: Option<String>,
    pid: u32,
}

/// The user's home directory on macOS/Linux (`HOME`) and Windows (`USERPROFILE`).
fn home_dir() -> Option<PathBuf> {
    home_from(std::env::var_os("HOME"), std::env::var_os("USERPROFILE"))
}

fn home_from(home: Option<OsString>, userprofile: Option<OsString>) -> Option<PathBuf> {
    home.or(userprofile).map(PathBuf::from)
}

fn exe_name(windows: bool) -> &'static str {
    if windows {
        "hcodex.exe"
    } else {
        "hcodex"
    }
}

/// Where the harness binary may be, best first: the installed harness (`~/.hcodex/bin`, where
/// the install scripts and the sync script put it), its symlink in `~/.cargo/bin`, then this
/// checkout's own release build.
fn bin_candidates(home: Option<&Path>, checkout: &Path, exe: &str) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(home) = home {
        candidates.push(home.join(".hcodex").join("bin").join(exe));
        candidates.push(home.join(".cargo").join("bin").join(exe));
    }
    candidates.push(checkout.join("../../codex-rs/target/release").join(exe));
    candidates
}

/// `CODEX_BIN` when set, else the first candidate that exists, else `hcodex` from PATH.
fn pick_codex_bin(
    from_env: Option<String>,
    candidates: Vec<PathBuf>,
    exists: impl Fn(&Path) -> bool,
) -> String {
    if let Some(v) = from_env {
        return v;
    }
    candidates
        .into_iter()
        .find(|candidate| exists(candidate))
        .map(|candidate| candidate.display().to_string())
        .unwrap_or_else(|| "hcodex".to_string())
}

fn default_codex_bin() -> String {
    let home = home_dir();
    let candidates = bin_candidates(
        home.as_deref(),
        Path::new(env!("CARGO_MANIFEST_DIR")),
        exe_name(cfg!(windows)),
    );
    pick_codex_bin(std::env::var("CODEX_BIN").ok(), candidates, Path::exists)
}

/// `CODEX_HOME` when set, else `~/.hcodex` when it exists, else whatever the binary defaults to.
fn pick_codex_home(
    from_env: Option<String>,
    home: Option<&Path>,
    exists: impl Fn(&Path) -> bool,
) -> Option<String> {
    if let Some(v) = from_env {
        return Some(v);
    }
    let candidate = home?.join(".hcodex");
    exists(&candidate).then(|| candidate.display().to_string())
}

fn default_codex_home() -> Option<String> {
    pick_codex_home(
        std::env::var("CODEX_HOME").ok(),
        home_dir().as_deref(),
        Path::exists,
    )
}

/// Hands each line of the server's output to `emit`, until the stream ends or cannot be read.
/// A line that is not valid UTF-8 is passed on with the bad bytes replaced: giving up there
/// would close the pipe under a server that is still running. Blank lines are passed on only
/// when `keep_blank` is set (log output has them, the JSON-RPC stream must not).
fn forward_lines(mut reader: impl BufRead, keep_blank: bool, mut emit: impl FnMut(String)) {
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if buf.last() == Some(&b'\n') {
            buf.pop();
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
        }
        let line = String::from_utf8_lossy(&buf);
        if keep_blank || !line.trim().is_empty() {
            emit(line.into_owned());
        }
    }
}

/// One JSON-RPC message per line: the line, a newline, and a flush so the server sees it now.
fn write_line(out: &mut impl Write, line: &str) -> std::io::Result<()> {
    out.write_all(line.as_bytes())?;
    out.write_all(b"\n")?;
    out.flush()
}

/// The folder a new window opens: `HCODEX_APP_CWD`, else where the app was started, else `/`.
fn pick_cwd(from_env: Option<String>, current: Option<PathBuf>) -> String {
    from_env
        .or_else(|| current.map(|p| p.display().to_string()))
        .unwrap_or_else(|| "/".into())
}

/// Start (or restart) the app-server child process.
#[tauri::command]
fn start_server(
    app: AppHandle,
    state: State<'_, ServerState>,
    codex_bin: Option<String>,
    codex_home: Option<String>,
) -> Result<ServerInfo, String> {
    stop_server(state.clone())?;

    let bin = codex_bin.unwrap_or_else(default_codex_bin);
    let home = codex_home.or_else(default_codex_home);

    let mut cmd = Command::new(&bin);
    cmd.arg("app-server")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(h) = &home {
        cmd.env("CODEX_HOME", h);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to spawn `{bin} app-server`: {e}"))?;

    let pid = child.id();
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    let stdin = child.stdin.take().ok_or("no stdin")?;

    // stdout: one JSON-RPC message per line -> `codex-rpc` event
    let app_out = app.clone();
    std::thread::spawn(move || {
        forward_lines(BufReader::new(stdout), false, |line| {
            let _ = app_out.emit("codex-rpc", line);
        });
        let _ = app_out.emit("codex-exit", ());
    });

    // stderr: tracing logs -> `codex-log` event
    let app_err = app.clone();
    std::thread::spawn(move || {
        forward_lines(BufReader::new(stderr), true, |line| {
            let _ = app_err.emit("codex-log", line);
        });
    });

    *state.stdin.lock().unwrap() = Some(stdin);
    *state.child.lock().unwrap() = Some(child);

    Ok(ServerInfo {
        codex_bin: bin,
        codex_home: home,
        pid,
    })
}

#[tauri::command]
fn stop_server(state: State<'_, ServerState>) -> Result<(), String> {
    *state.stdin.lock().unwrap() = None;
    if let Some(mut child) = state.child.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

/// Write one raw JSON-RPC line to app-server stdin.
#[tauri::command]
fn rpc_send(state: State<'_, ServerState>, line: String) -> Result<(), String> {
    let mut guard = state.stdin.lock().unwrap();
    let stdin = guard.as_mut().ok_or("app-server not running")?;
    write_line(stdin, &line).map_err(|e| format!("write failed: {e}"))
}

#[tauri::command]
fn default_cwd() -> String {
    pick_cwd(
        std::env::var("HCODEX_APP_CWD").ok(),
        std::env::current_dir().ok(),
    )
}

/// Frontend console/error forwarding so `pnpm tauri dev` shows webview problems on stderr.
#[tauri::command]
fn frontend_log(level: String, message: String) {
    eprintln!("[webview:{level}] {message}");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(ServerState::default())
        .invoke_handler(tauri::generate_handler![
            start_server,
            stop_server,
            rpc_send,
            default_cwd,
            frontend_log
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let state: State<'_, ServerState> = window.state();
                let _ = stop_server(state);
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests;
