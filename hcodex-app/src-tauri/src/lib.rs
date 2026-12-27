//! Tauri backend: spawns `hcodex app-server` (stdio JSONL transport) and bridges
//! JSON-RPC lines between the webview and the child process.
//!
//! Webview -> Rust: `rpc_send(line)` queues one JSON line for app-server stdin.
//! Rust -> Webview: every stdout line is emitted as the `codex-rpc` event.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
struct ServerState {
    child: Mutex<Option<Child>>,
    /// The lines for the server's input, in the order they were sent. A thread of the server's
    /// own writes them (`write_lines`): `rpc_send` runs on the thread that draws the window,
    /// and a server that stops reading must not stop that.
    lines: Mutex<Option<Sender<String>>>,
    /// Held while a server is started or stopped. Two of those at once would leave a server
    /// running that the app knows nothing of.
    lifecycle: Mutex<()>,
    /// Goes up with every server that is started and every one that is stopped on purpose.
    /// The threads that read a server's output hold the number it was started under, and say
    /// nothing more once this one has moved on: see `still_current`.
    generation: Arc<AtomicU64>,
}

#[derive(Serialize, Clone)]
struct ServerInfo {
    codex_bin: String,
    codex_home: Option<String>,
    pid: u32,
}

/// What stands between the window's close button and text that is not saved.
#[derive(Default)]
struct CloseGuard {
    /// The page has edits that are not saved.
    unsaved: bool,
    /// When a close was stopped, until the page says that it heard of it.
    stopped: Option<Instant>,
}

/// Two requests to close this near each other are one double click.
const CLOSE_TWICE: Duration = Duration::from_millis(500);
/// A page that has not answered a request to close by the next one within this time is taken to
/// be dead. Its window has to close all the same.
const CLOSE_AGAIN: Duration = Duration::from_secs(5);

impl CloseGuard {
    /// Whether the window stays open for the page to ask about its unsaved edits.
    fn stops(&mut self, now: Instant) -> bool {
        if !self.unsaved {
            return false;
        }
        if let Some(at) = self.stopped {
            let since = now.saturating_duration_since(at);
            if since < CLOSE_TWICE {
                return true;
            }
            if since < CLOSE_AGAIN {
                return false;
            }
        }
        self.stopped = Some(now);
        true
    }

    /// The page heard of the request and asks its user. From here on it is the page that closes
    /// the window, and a click on the close button is a new request.
    fn heard(&mut self) {
        self.stopped = None;
    }
}

#[derive(Default)]
struct CloseState(Mutex<CloseGuard>);

/// A lock is taken whatever became of the thread that had it last: what it guards here is a
/// handle or nothing, never something half-written.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The user's home directory: `HOME` on macOS and Linux, `USERPROFILE` on Windows.
fn home_dir() -> Option<PathBuf> {
    home_from(
        std::env::var_os("HOME"),
        std::env::var_os("USERPROFILE"),
        cfg!(windows),
    )
}

/// On Windows `USERPROFILE` comes first, as it does for hcodex itself: a `HOME` set there for
/// Git or SSH must not send the app looking for `~/.hcodex` somewhere hcodex does not keep it.
/// A variable that is set to nothing counts as not set.
fn home_from(
    home: Option<OsString>,
    userprofile: Option<OsString>,
    windows: bool,
) -> Option<PathBuf> {
    let set = |value: Option<OsString>| value.filter(|v| !v.is_empty());
    let (first, second) = if windows {
        (userprofile, home)
    } else {
        (home, userprofile)
    };
    set(first).or_else(|| set(second)).map(PathBuf::from)
}

fn exe_name(windows: bool) -> &'static str {
    if windows {
        "hcodex.exe"
    } else {
        "hcodex"
    }
}

/// The checkout this build was made in, for a build made to work on it. A released app knows
/// of none: the path of the machine that built it is nobody else's.
fn checkout_dir() -> Option<&'static Path> {
    if cfg!(debug_assertions) {
        Some(Path::new(env!("CARGO_MANIFEST_DIR")))
    } else {
        None
    }
}

/// Where the harness binary may be, best first: the installed harness (`~/.hcodex/bin`, where
/// the install scripts and the sync script put it), its symlink in `~/.cargo/bin`, then the
/// checkout's own release build when there is a checkout.
fn bin_candidates(home: Option<&Path>, checkout: Option<&Path>, exe: &str) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(home) = home {
        candidates.push(home.join(".hcodex").join("bin").join(exe));
        candidates.push(home.join(".cargo").join("bin").join(exe));
    }
    if let Some(checkout) = checkout {
        candidates.push(checkout.join("../../codex-rs/target/release").join(exe));
    }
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

/// The binary that was picked, and what there is to say when it does not start.
struct BinChoice {
    bin: String,
    /// It was named by `CODEX_BIN`; nowhere else was looked.
    from_env: bool,
    /// The places that were looked in before PATH.
    tried: Vec<PathBuf>,
}

fn default_codex_bin() -> BinChoice {
    let home = home_dir();
    let tried = bin_candidates(home.as_deref(), checkout_dir(), exe_name(cfg!(windows)));
    let from_env = std::env::var("CODEX_BIN").ok();
    BinChoice {
        from_env: from_env.is_some(),
        bin: pick_codex_bin(from_env, tried.clone(), Path::exists),
        tried,
    }
}

/// What the boot screen shows when the server could not be started: the system's reason, where
/// the app looked, and the two ways out.
fn spawn_error(choice: &BinChoice, error: &std::io::Error) -> String {
    let mut text = format!("failed to start `{} app-server`: {error}.", choice.bin);
    if choice.from_env {
        text.push_str(" That program is the one CODEX_BIN names.");
        return text;
    }
    if !choice.tried.is_empty() {
        let places: Vec<String> = choice
            .tried
            .iter()
            .map(|p| p.display().to_string())
            .collect();
        text.push_str(&format!(" Looked in {}, then on PATH.", places.join(", ")));
    }
    text.push_str(" Install hcodex, or set CODEX_BIN to where it is.");
    text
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

/// Writes the lines that come down `lines` to the server's input, one after the other, until
/// no more can come or the server takes no more. The input is closed when this returns, which
/// is how a server is told to end.
fn write_lines(mut input: impl Write, lines: Receiver<String>) {
    for line in lines {
        if write_line(&mut input, &line).is_err() {
            break;
        }
    }
}

/// Hands a request to the server's writer, when there is a server and it still takes them.
/// Never waits for the server.
fn send_line(lines: Option<&Sender<String>>, line: String) -> Result<(), String> {
    let lines = lines.ok_or("app-server not running")?;
    lines
        .send(line)
        .map_err(|_| "app-server no longer reads its input".to_string())
}

/// Whether the server started under number `mine` is still the one the app talks to. A server
/// that was replaced (the page was loaded again) or stopped on purpose is not: what it still
/// prints, and its end, must not reach a page that is already talking to the next one.
fn still_current(generation: &AtomicU64, mine: u64) -> bool {
    generation.load(Ordering::SeqCst) == mine
}

fn same_folder(a: &Path, b: &Path, windows: bool) -> bool {
    if windows {
        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    } else {
        a == b
    }
}

/// The folder a new window opens, when the start names one: `HCODEX_APP_CWD`, else the folder
/// the app was started in. A start from the Dock, the Start menu or an installer's shortcut
/// names none: its folder is a root (`/` on macOS), the app's own folder or one of the
/// system's (`not_projects`). The answer is empty then, and the window opens the workspace of
/// last time.
fn pick_cwd(
    from_env: Option<String>,
    current: Option<PathBuf>,
    not_projects: &[PathBuf],
    windows: bool,
) -> String {
    if let Some(dir) = from_env.filter(|dir| !dir.is_empty()) {
        return dir;
    }
    let Some(dir) = current else {
        return String::new();
    };
    let is_root = dir.parent().is_none();
    let is_theirs = not_projects
        .iter()
        .any(|other| same_folder(&dir, other, windows));
    if is_root || is_theirs {
        String::new()
    } else {
        dir.display().to_string()
    }
}

// ------------------------------------------------------------------ what a Dock start lacks

const ENV_MARK: &str = "__HCODEX_ENV__";

/// Whether `PATH` is the bare one an app gets when it is started from the Dock or Finder:
/// nothing of Homebrew in it, nothing of the user's own.
fn path_is_bare(path: &str) -> bool {
    !path
        .split(':')
        .any(|dir| dir == "/usr/local/bin" || dir == "/opt/homebrew/bin")
}

/// `PATH`, `LANG` and `LC_*` out of what `env` printed between the two marks. A login shell
/// may print anything before and after (a greeting, a prompt), so only what is between the
/// marks counts; with fewer than two marks nothing does.
fn parse_shell_env(output: &str, mark: &str) -> Vec<(String, String)> {
    let Some(start) = output.find(mark) else {
        return Vec::new();
    };
    let rest = &output[start + mark.len()..];
    let Some(end) = rest.find(mark) else {
        return Vec::new();
    };
    rest[..end]
        .lines()
        .filter_map(|line| {
            let (name, value) = line.split_once('=')?;
            let wanted = name == "PATH" || name == "LANG" || name.starts_with("LC_");
            (wanted && !value.is_empty()).then(|| (name.to_string(), value.to_string()))
        })
        .collect()
}

/// What the server needs and a Dock start does not have: the user's `PATH` (MCP servers and
/// tools are started by bare name) and a UTF-8 locale (file names in the terminal pane).
/// `from_shell` is what the login shell reported. When it reported no `PATH`, the folders such
/// a shell usually adds are put in front of the bare one.
fn dock_env(
    path: Option<&str>,
    lang: Option<&str>,
    home: Option<&Path>,
    from_shell: Vec<(String, String)>,
) -> Vec<(String, String)> {
    let mut env = from_shell;
    if !env.iter().any(|(name, _)| name == "PATH") {
        let mut dirs: Vec<String> = Vec::new();
        if let Some(home) = home {
            for sub in [".hcodex/bin", ".local/bin", ".cargo/bin"] {
                dirs.push(format!("{}/{sub}", home.display()));
            }
        }
        dirs.extend(["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"].map(String::from));
        if let Some(path) = path.filter(|p| !p.is_empty()) {
            dirs.push(path.to_string());
        }
        env.push(("PATH".into(), dirs.join(":")));
    }
    let has_locale = lang.is_some_and(|l| !l.is_empty())
        || env
            .iter()
            .any(|(name, _)| name == "LANG" || name == "LC_ALL" || name == "LC_CTYPE");
    if !has_locale {
        env.push(("LANG".into(), "en_US.UTF-8".into()));
    }
    env
}

/// Reads what the shell prints up to the second `mark`, the one that ends its environment, or
/// to the end when that never comes. Not always to the end: a program the shell's start files
/// left running keeps the output open for as long as it lives.
fn read_to_second_mark(mut from: impl Read, mark: &str) -> Vec<u8> {
    let mark = mark.as_bytes();
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut seen = 0;
    // Where the search goes on: a mark may come in two pieces.
    let mut from_here = 0;
    loop {
        match from.read(&mut chunk) {
            Ok(0) | Err(_) => return bytes,
            Ok(n) => bytes.extend_from_slice(&chunk[..n]),
        }
        while let Some(at) = bytes[from_here..]
            .windows(mark.len())
            .position(|window| window == mark)
        {
            seen += 1;
            from_here += at + mark.len();
            if seen == 2 {
                return bytes;
            }
        }
        from_here = from_here.max(bytes.len().saturating_sub(mark.len() - 1));
    }
}

/// Asks the user's login shell for its environment, the way a terminal would have it. Gives up
/// after `wait`: a shell whose start files ask a question must not hold up the app.
fn login_shell_env(shell: &str, wait: Duration) -> Option<String> {
    let script = format!("printf %s {ENV_MARK}; env; printf %s {ENV_MARK}");
    let mut child = Command::new(shell)
        .args(["-ilc", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let (done, result) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = done.send(read_to_second_mark(stdout, ENV_MARK));
    });
    let bytes = result.recv_timeout(wait).ok();
    // It has said what it was asked, or it never will: either way it is not waited for.
    end_gently(&mut child, STOP_STEP * 4, STOP_STEP, std::thread::sleep);
    let _ = child.wait();
    bytes.map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

/// The variables to add for the server. Only macOS starts an app from the Dock with a bare
/// environment, and only then is the login shell asked, once for the life of the app.
fn extra_env() -> &'static [(String, String)] {
    static EXTRA: OnceLock<Vec<(String, String)>> = OnceLock::new();
    EXTRA.get_or_init(|| {
        if !cfg!(target_os = "macos") {
            return Vec::new();
        }
        let path = std::env::var("PATH").ok();
        // No PATH at all is as bare as it gets.
        if !path.as_deref().map(path_is_bare).unwrap_or(true) {
            return Vec::new();
        }
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|shell| !shell.is_empty())
            .unwrap_or_else(|| "/bin/zsh".into());
        let from_shell = login_shell_env(&shell, Duration::from_secs(3))
            .map(|output| parse_shell_env(&output, ENV_MARK))
            .unwrap_or_default();
        dock_env(
            path.as_deref(),
            std::env::var("LANG").ok().as_deref(),
            home_dir().as_deref(),
            from_shell,
        )
    })
}

// ------------------------------------------------------------------ starting and stopping

/// A released app has no console, and Windows would open one for the server: a black window
/// for as long as the app runs. With this the server gets a console that is not shown, and the
/// programs it starts in turn (a command, an MCP server) share it and open none either.
#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

/// How long a server gets to end by itself once its input is closed. It then stops what it
/// started (terminals, MCP servers, a running command); a server that is killed leaves those
/// behind.
const STOP_GRACE: Duration = Duration::from_millis(1500);
const STOP_STEP: Duration = Duration::from_millis(50);

trait Stoppable {
    fn exited(&mut self) -> bool;
    fn kill(&mut self);
}

impl Stoppable for Child {
    fn exited(&mut self) -> bool {
        // An error asking is treated as gone: there is nothing left to wait for.
        !matches!(self.try_wait(), Ok(None))
    }
    fn kill(&mut self) {
        let _ = Child::kill(self);
    }
}

/// Waits for a process that was told to end, asking every `step`; kills it when it is still
/// there after `grace`. Returns whether it ended by itself.
fn end_gently(
    process: &mut impl Stoppable,
    grace: Duration,
    step: Duration,
    mut sleep: impl FnMut(Duration),
) -> bool {
    let mut waited = Duration::ZERO;
    loop {
        if process.exited() {
            return true;
        }
        if waited >= grace {
            process.kill();
            return false;
        }
        sleep(step);
        waited += step;
    }
}

fn stop(state: &ServerState) {
    // First, so that the end of this server is not reported to the page as a crash.
    state.generation.fetch_add(1, Ordering::SeqCst);
    // Its writer ends with the last sender and closes the server's input, which is how the
    // server is told to end. A writer held up by a server that reads nothing ends when that
    // server is killed below.
    *lock(&state.lines) = None;
    if let Some(mut child) = lock(&state.child).take() {
        end_gently(&mut child, STOP_GRACE, STOP_STEP, std::thread::sleep);
        let _ = child.wait();
    }
}

/// Start (or restart) the app-server child process. Which program and which home is the app's
/// own decision (`CODEX_BIN`, `CODEX_HOME`, else the installed harness): the page cannot name
/// a program to run.
///
/// Off the main thread: stopping a server waits for it, and on macOS the first start asks the
/// login shell for its environment. The window must keep drawing meanwhile.
#[tauri::command(async)]
fn start_server(
    app: AppHandle,
    state: State<'_, ServerState>,
    close: State<'_, CloseState>,
) -> Result<ServerInfo, String> {
    // The page that asks for a server was just loaded: it has nothing unsaved, whatever the
    // one before it had.
    *lock(&close.0) = CloseGuard::default();
    let _one_at_a_time = lock(&state.lifecycle);
    stop(&state);

    let choice = default_codex_bin();
    let home = default_codex_home();

    let mut cmd = Command::new(&choice.bin);
    cmd.arg("app-server")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(h) = &home {
        cmd.env("CODEX_HOME", h);
    }
    for (name, value) in extra_env() {
        cmd.env(name, value);
    }
    hide_console(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| spawn_error(&choice, &e))?;

    let pid = child.id();
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    let stdin = child.stdin.take().ok_or("no stdin")?;

    let mine = state.generation.fetch_add(1, Ordering::SeqCst) + 1;

    // stdout: one JSON-RPC message per line -> `codex-rpc` event
    let app_out = app.clone();
    let generation = Arc::clone(&state.generation);
    std::thread::spawn(move || {
        forward_lines(BufReader::new(stdout), false, |line| {
            if still_current(&generation, mine) {
                let _ = app_out.emit("codex-rpc", line);
            }
        });
        if still_current(&generation, mine) {
            let _ = app_out.emit("codex-exit", ());
        }
    });

    // stderr: tracing logs -> `codex-log` event
    let app_err = app.clone();
    let generation = Arc::clone(&state.generation);
    std::thread::spawn(move || {
        forward_lines(BufReader::new(stderr), true, |line| {
            if still_current(&generation, mine) {
                let _ = app_err.emit("codex-log", line);
            }
        });
    });

    let (lines, queued) = std::sync::mpsc::channel();
    std::thread::spawn(move || write_lines(stdin, queued));

    *lock(&state.lines) = Some(lines);
    *lock(&state.child) = Some(child);

    Ok(ServerInfo {
        codex_bin: choice.bin,
        codex_home: home,
        pid,
    })
}

#[tauri::command(async)]
fn stop_server(state: State<'_, ServerState>) -> Result<(), String> {
    let _one_at_a_time = lock(&state.lifecycle);
    stop(&state);
    Ok(())
}

/// Queue one raw JSON-RPC line for app-server stdin. Lines are written in the order they are
/// queued; this returns at once, whatever the server is doing.
#[tauri::command]
fn rpc_send(state: State<'_, ServerState>, line: String) -> Result<(), String> {
    send_line(lock(&state.lines).as_ref(), line)
}

#[tauri::command]
fn default_cwd() -> String {
    let mut not_projects = Vec::new();
    if let Some(folder) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    {
        not_projects.push(folder);
    }
    if let Some(windows) = std::env::var_os("SystemRoot").filter(|v| !v.is_empty()) {
        let windows = PathBuf::from(windows);
        not_projects.push(windows.join("System32"));
        not_projects.push(windows);
    }
    pick_cwd(
        std::env::var("HCODEX_APP_CWD").ok(),
        std::env::current_dir().ok(),
        &not_projects,
        cfg!(windows),
    )
}

/// Frontend console/error forwarding so `pnpm tauri dev` shows webview problems on stderr.
#[tauri::command]
fn frontend_log(level: String, message: String) {
    eprintln!("[webview:{level}] {message}");
}

/// The page says whether it has edits that closing the window would lose.
#[tauri::command]
fn set_unsaved(close: State<'_, CloseState>, unsaved: bool) {
    lock(&close.0).unsaved = unsaved;
}

/// The page has heard that the window was to close, and asks its user.
#[tauri::command]
fn close_heard(close: State<'_, CloseState>) {
    lock(&close.0).heard();
}

/// The page's user has answered: the window closes, whatever is unsaved.
#[tauri::command]
fn close_window(window: tauri::WebviewWindow, close: State<'_, CloseState>) -> Result<(), String> {
    *lock(&close.0) = CloseGuard::default();
    window.close().map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ notifications

/// Whether the user has the window in front of them.
#[cfg(not(windows))]
#[tauri::command]
fn in_front(window: tauri::WebviewWindow) -> bool {
    window.is_focused().unwrap_or(false) && !window.is_minimized().unwrap_or(false)
}

/// Whether the user has the window in front of them: the foreground window is this program's.
///
/// `is_focused` does not know: the keyboard is in the web view, a window of its own, and the
/// window around it counts as one that lost the focus.
#[cfg(windows)]
#[tauri::command]
fn in_front() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> *mut std::ffi::c_void;
        fn GetWindowThreadProcessId(window: *mut std::ffi::c_void, process: *mut u32) -> u32;
    }
    let mut process = 0;
    // SAFETY: both are plain queries. A null or closed window leaves `process` at 0, which is
    // no program's id, and `process` outlives the call that writes it.
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut process) };
    process == std::process::id()
}

/// Shows a notification of the system. A click on it brings the window forward and tells the
/// page which session (`thread_id`) it was about.
///
/// Off the main thread: the system is asked, and may take its time.
#[tauri::command(async)]
fn notify(
    app: AppHandle,
    thread_id: Option<String>,
    title: String,
    body: String,
) -> Result<(), String> {
    let identifier = app.config().identifier.clone();
    let name = app.config().product_name.clone().unwrap_or_default();
    show_notification(&identifier, &name, &title, &body, move || {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        let _ = app.emit("notification-clicked", thread_id.clone());
    })
}

/// Windows shows the notifications of programs it knows, and drops the others without a word.
/// It knows them by their Start menu shortcut, which the installers write: in the menu itself or
/// in a folder of its own, for one user or for all.
#[cfg_attr(not(windows), allow(dead_code))]
fn has_shortcut(menus: &[PathBuf], name: &str, exists: impl Fn(&Path) -> bool) -> bool {
    let link = format!("{name}.lnk");
    menus.iter().any(|menu| {
        let programs = menu.join(r"Microsoft\Windows\Start Menu\Programs");
        exists(&programs.join(&link)) || exists(&programs.join(name).join(&link))
    })
}

#[cfg(windows)]
fn show_notification(
    identifier: &str,
    name: &str,
    title: &str,
    body: &str,
    clicked: impl Fn() + Send + 'static,
) -> Result<(), String> {
    use tauri_winrt_notification::Toast;
    let menus: Vec<PathBuf> = ["APPDATA", "ProgramData"]
        .iter()
        .filter_map(|var| std::env::var_os(var).map(PathBuf::from))
        .collect();
    // A copy that was never installed borrows PowerShell's name rather than say nothing.
    let sender = if has_shortcut(&menus, name, Path::exists) {
        identifier
    } else {
        Toast::POWERSHELL_APP_ID
    };
    Toast::new(sender)
        .title(title)
        .text1(body)
        .on_activated(move |_| {
            clicked();
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

/// The call returns when the notification is clicked or taken away, so it gets a thread of its
/// own, which sleeps until then.
#[cfg(target_os = "macos")]
fn show_notification(
    identifier: &str,
    _name: &str,
    title: &str,
    body: &str,
    clicked: impl Fn() + Send + 'static,
) -> Result<(), String> {
    use mac_notification_sys::{set_application, Notification, NotificationResponse};
    // Refused after the first time, as it is set by then.
    let _ = set_application(identifier);
    let (title, body) = (title.to_string(), body.to_string());
    std::thread::spawn(move || {
        let sent = Notification::new()
            .title(&title)
            .message(&body)
            .wait_for_click(true)
            .send();
        match sent {
            Ok(NotificationResponse::Click) => clicked(),
            Ok(_) => {}
            Err(e) => eprintln!("notification: {e}"),
        }
    });
    Ok(())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn show_notification(
    _identifier: &str,
    _name: &str,
    _title: &str,
    _body: &str,
    _clicked: impl Fn() + Send + 'static,
) -> Result<(), String> {
    Err("this system's notifications are not supported".into())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(ServerState::default())
        .manage(CloseState::default())
        .invoke_handler(tauri::generate_handler![
            start_server,
            stop_server,
            rpc_send,
            default_cwd,
            frontend_log,
            set_unsaved,
            close_heard,
            close_window,
            in_front,
            notify
        ])
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                let close: State<'_, CloseState> = window.state();
                // The lock is let go before the page is told, which may answer at once.
                let stopped = lock(&close.0).stops(Instant::now());
                if stopped {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
            tauri::WindowEvent::Destroyed => {
                let state: State<'_, ServerState> = window.state();
                let _one_at_a_time = lock(&state.lifecycle);
                stop(&state);
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests;
