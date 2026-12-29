//! hcodex: the verify gate, `[verify_gate]` in config.toml.
//!
//! A model that says "done" has not shown that anything works. With a command configured, the
//! harness runs it when a turn that changed files is about to end. A failure goes back to the
//! model with the end of the command's output and the turn goes on, a few times at most; the
//! model does not get to decide whether its work is checked, and cannot talk its way past it.
//!
//! The gate only ever adds a check. A turn that changed nothing is left alone, so a question
//! asked in a repository whose tests are already red does not turn into repair work. A command
//! that cannot start or runs out of time is the setup's problem, not the model's: the user is
//! told and the turn ends as it would have.
//!
//! The command runs as the user's own process, outside the sandbox, like a hook: it comes from
//! the user's config, not from the model.

use crate::context::ContextualUserFragment;
use crate::context::HcodexNudge;
use crate::session::InputQueueEntry;
use crate::session::TurnInput;
use crate::session::turn_context::TurnContext;
use codex_config::types::VerifyGateCommand;
use codex_config::types::VerifyGateToml;
use codex_protocol::models::ResponseItem;
use codex_protocol::protocol::SessionSource;
#[cfg(windows)]
use codex_utils_pty::JobObject;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use std::time::SystemTime;
use tokio::process::Command;

const DEFAULT_MAX_ROUNDS: u8 = 2;
const DEFAULT_TIMEOUT_SECS: u64 = 300;
/// What the model is shown of each stream. Test runners put the verdict last.
const TAIL_LINES: usize = 40;
const TAIL_CHARS: usize = 4000;
const GIT_TIMEOUT: Duration = Duration::from_secs(10);

/// The gate's state for one turn.
pub(super) struct HcodexVerifyGate {
    setting: Option<VerifyGateToml>,
    /// The tree when the turn began or last passed; `None` outside a git repository.
    mark: Option<WorkspaceMark>,
    /// Failures handed back to the model so far.
    rounds: u8,
    /// Tool calls since the last check: without one, nothing can have changed.
    tools_ran: bool,
    /// The last check failed, so the next ending is checked whatever the model did since.
    failing: bool,
    /// The gate stepped aside for the rest of the turn.
    finished: bool,
}

/// What the turn loop does after a check.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Checked {
    /// Hand this to the model and go on.
    pub(super) retry: Option<String>,
    /// Tell the user.
    pub(super) warning: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum Run {
    Passed,
    Failed {
        code: Option<i32>,
        stdout: String,
        stderr: String,
    },
    TimedOut(u64),
    CannotStart(String),
}

/// Which files differ from HEAD, and how each looks on disk. Equal marks mean the turn left the
/// tree as it found it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct WorkspaceMark {
    head: String,
    files: Vec<(String, OnDisk)>,
}

/// A file's size and time of change; `None` when the file is gone.
type OnDisk = Option<(u64, Option<SystemTime>)>;

impl HcodexVerifyGate {
    /// Only sessions a person started are checked: a sub-agent's changes are part of its
    /// parent's turn, and the harness's own sessions (memory, review) change no project files.
    pub(super) async fn start(turn_context: &TurnContext) -> Self {
        let setting = turn_context.config.hcodex_verify_gate.clone().filter(|_| {
            !matches!(
                turn_context.session_source,
                SessionSource::Internal(_) | SessionSource::SubAgent(_)
            )
        });
        let mark = match &setting {
            Some(_) => workspace_mark(cwd_of(turn_context)).await,
            None => None,
        };
        Self {
            setting,
            mark,
            rounds: 0,
            tools_ran: false,
            failing: false,
            finished: false,
        }
    }

    pub(super) fn tools_ran(&mut self) {
        self.tools_ran = true;
    }

    /// The model gave its answer and nothing else keeps the turn going.
    pub(super) async fn at_turn_end(&mut self, turn_context: &TurnContext) -> Checked {
        let Some(setting) = self.setting.clone() else {
            return Checked::default();
        };
        if self.finished || !(self.failing || self.tools_ran) {
            return Checked::default();
        }
        let cwd = cwd_of(turn_context);
        let now = workspace_mark(cwd).await;
        if !self.failing && self.mark.is_some() && now == self.mark {
            self.tools_ran = false;
            return Checked::default();
        }
        self.tools_ran = false;
        let max_rounds = setting.max_rounds.unwrap_or(DEFAULT_MAX_ROUNDS);
        let shown = display(&setting.command);
        match run(&setting, cwd).await {
            Run::Passed => {
                self.failing = false;
                self.mark = now;
                Checked::default()
            }
            Run::Failed {
                code,
                stdout,
                stderr,
            } if self.rounds < max_rounds => {
                self.failing = true;
                self.rounds += 1;
                tracing::warn!(
                    round = self.rounds,
                    max_rounds,
                    "verify gate: the check failed; handing its output to the model"
                );
                Checked {
                    retry: Some(failure_message(
                        &shown,
                        code,
                        &stdout,
                        &stderr,
                        self.rounds,
                        max_rounds,
                    )),
                    warning: None,
                }
            }
            Run::Failed { code, .. } => {
                self.finished = true;
                let rounds = match max_rounds {
                    0 => "and is not handed back to the model (max_rounds = 0)".to_string(),
                    1 => "after 1 round".to_string(),
                    n => format!("after {n} rounds"),
                };
                Checked {
                    retry: None,
                    warning: Some(format!(
                        "verify gate: `{shown}` still fails {rounds} ({}). The answer above is not verified.",
                        exit_text(code)
                    )),
                }
            }
            Run::TimedOut(seconds) => {
                self.finished = true;
                Checked {
                    retry: None,
                    warning: Some(format!(
                        "verify gate: `{shown}` did not finish within {seconds} seconds and was stopped. Nothing was checked; raise `timeout_sec` in [verify_gate] if the command needs longer."
                    )),
                }
            }
            Run::CannotStart(why) => {
                self.finished = true;
                Checked {
                    retry: None,
                    warning: Some(format!(
                        "verify gate: could not start `{shown}`: {why}. Nothing was checked."
                    )),
                }
            }
        }
    }
}

/// The message is a harness note, not something the user typed: see `HcodexNudge`.
pub(super) fn hcodex_verify_entry(text: String) -> InputQueueEntry {
    let item: ResponseItem = ContextualUserFragment::into(HcodexNudge { text });
    InputQueueEntry::from(TurnInput::ResponseItem(item.into()))
}

fn cwd_of(turn_context: &TurnContext) -> &Path {
    #[allow(deprecated)]
    let cwd = turn_context.cwd.as_path();
    cwd
}

fn display(command: &VerifyGateCommand) -> String {
    match command {
        VerifyGateCommand::Shell(line) => line.trim().to_string(),
        VerifyGateCommand::Argv(parts) => {
            shlex::try_join(parts.iter().map(String::as_str)).unwrap_or_else(|_| parts.join(" "))
        }
    }
}

fn exit_text(code: Option<i32>) -> String {
    match code {
        Some(code) => format!("exit code {code}"),
        None => "stopped by a signal".to_string(),
    }
}

/// Starts like every harness note (`[hcodex] Your last reply `), so that a history written by
/// this build is read the same way by the code that tells notes from the user's words.
fn failure_message(
    shown: &str,
    code: Option<i32>,
    stdout: &str,
    stderr: &str,
    round: u8,
    max_rounds: u8,
) -> String {
    let mut text = format!(
        "[hcodex] Your last reply ended the turn, but the project's check does not pass yet (attempt {round} of {max_rounds}).\nCommand: {shown}\n"
    );
    text.push_str(&match code {
        Some(code) => format!("Exit code: {code}\n"),
        None => "The command was stopped by a signal.\n".to_string(),
    });
    let (out, err) = (tail(stdout), tail(stderr));
    match (out.is_empty(), err.is_empty()) {
        (true, true) => text.push_str("The command printed nothing.\n"),
        (false, true) => text.push_str(&format!("End of its output:\n{out}\n")),
        (true, false) => text.push_str(&format!("End of its error output:\n{err}\n")),
        (false, false) => text.push_str(&format!(
            "End of its output:\n{out}\nEnd of its error output:\n{err}\n"
        )),
    }
    text.push_str(
        "\nFix what your changes broke, then give your final answer again. Do not edit or delete a test to make it pass. If a failure was there before your changes and is not part of the task, leave it, say which one it is, and give your final answer.",
    );
    text
}

/// The last lines of a stream, within a size the model can take in.
fn tail(text: &str) -> String {
    let lines: Vec<&str> = text.trim_end().lines().collect();
    let start = lines.len().saturating_sub(TAIL_LINES);
    let mut kept = lines[start..].join("\n");
    if kept.chars().count() > TAIL_CHARS {
        let skip = kept.chars().count() - TAIL_CHARS;
        kept = kept.chars().skip(skip).collect();
        // Not half a line at the top.
        if let Some(newline) = kept.find('\n') {
            kept = kept[newline + 1..].to_string();
        }
    }
    if start > 0 || kept.len() < text.trim_end().len() {
        kept.insert_str(0, "[...]\n");
    }
    kept
}

fn command_for(command: &VerifyGateCommand) -> Result<Command, String> {
    match command {
        VerifyGateCommand::Shell(line) if line.trim().is_empty() => {
            Err("`command` is empty".to_string())
        }
        VerifyGateCommand::Shell(line) => {
            #[cfg(windows)]
            {
                // `cmd /S /C "line"` runs the line as typed, quotes inside it included.
                let mut cmd = Command::new("cmd");
                cmd.args(["/D", "/S", "/C"]).raw_arg(format!("\"{line}\""));
                Ok(cmd)
            }
            #[cfg(not(windows))]
            {
                let mut cmd = Command::new("sh");
                cmd.arg("-c").arg(line);
                Ok(cmd)
            }
        }
        VerifyGateCommand::Argv(parts) => {
            let (program, args) = parts
                .split_first()
                .filter(|(program, _)| !program.trim().is_empty())
                .ok_or_else(|| "`command` is empty".to_string())?;
            let mut cmd = Command::new(program);
            cmd.args(args);
            Ok(cmd)
        }
    }
}

async fn run(setting: &VerifyGateToml, cwd: &Path) -> Run {
    let seconds = setting.timeout_sec.unwrap_or(DEFAULT_TIMEOUT_SECS).max(1);
    let mut cmd = match command_for(&setting.command) {
        Ok(cmd) => cmd,
        Err(why) => return Run::CannotStart(why),
    };
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(/*pgroup*/ 0);
    #[cfg(windows)]
    let spawned = JobObject::spawn_background(&mut cmd); // opens no console window
    #[cfg(not(windows))]
    let spawned = cmd.spawn();
    let child = match spawned {
        Ok(child) => child,
        Err(error) => return Run::CannotStart(error.to_string()),
    };
    #[cfg(windows)]
    let (child, job) = child;
    // An interrupted turn, or a timeout, drops this and with it everything the command started.
    let mut tree = ProcessTree {
        leader: child.id(),
        #[cfg(windows)]
        job,
    };
    let ended = tokio::time::timeout(Duration::from_secs(seconds), child.wait_with_output()).await;
    if ended.is_ok() {
        tree.release();
    }
    match ended {
        Err(_) => Run::TimedOut(seconds),
        Ok(Err(error)) => Run::CannotStart(error.to_string()),
        Ok(Ok(output)) if output.status.success() => Run::Passed,
        Ok(Ok(output)) => Run::Failed {
            code: output.status.code(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        },
    }
}

/// Stops the command and all it started when dropped. The shell of a `command = "npm test"` is
/// only the parent of what does the work, and killing a parent leaves its children running.
struct ProcessTree {
    leader: Option<u32>,
    /// `None` when Windows refused the job; then only the command itself is stopped.
    #[cfg(windows)]
    job: Option<JobObject>,
}

impl ProcessTree {
    /// The command came to its end by itself: a server or a build daemon it left stays up.
    fn release(&mut self) {
        self.leader = None;
        #[cfg(windows)]
        if let Some(job) = &self.job {
            let _ = job.preserve_descendants();
        }
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(leader) = self.leader {
            let _ = codex_utils_pty::process_group::kill_process_group(leader);
        }
        #[cfg(windows)]
        if self.leader.is_some()
            && let Some(job) = &self.job
        {
            let _ = job.terminate();
        }
    }
}

async fn git(cwd: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(cwd)
        // Reading the state must not take the index lock from a command the model started.
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(GIT_TIMEOUT, cmd.output())
        .await
        .ok()?
        .ok()?;
    output.status.success().then_some(output.stdout)
}

/// `None` when this is not a git repository (or git is missing or too slow): the gate then
/// goes by whether the turn called a tool at all.
async fn workspace_mark(cwd: &Path) -> Option<WorkspaceMark> {
    let top = git(cwd, &["rev-parse", "--show-toplevel"]).await?;
    let top = String::from_utf8_lossy(&top).trim().to_string();
    let head = match git(cwd, &["rev-parse", "--verify", "-q", "HEAD"]).await {
        Some(head) => String::from_utf8_lossy(&head).trim().to_string(),
        None => String::new(), // no commit yet
    };
    let status = git(
        cwd,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--no-renames",
        ],
    )
    .await?;
    let mut files: Vec<_> = status_paths(&status)
        .into_iter()
        .map(|entry| {
            let seen = std::fs::metadata(Path::new(&top).join(&entry[3..]))
                .ok()
                .map(|meta| (meta.len(), meta.modified().ok()));
            (entry, seen)
        })
        .collect();
    files.sort();
    Some(WorkspaceMark { head, files })
}

/// The `XY path` entries of `git status --porcelain=v1 -z --no-renames`.
fn status_paths(status: &[u8]) -> Vec<String> {
    status
        .split(|byte| *byte == 0)
        .filter(|entry| entry.len() > 3)
        .map(|entry| String::from_utf8_lossy(entry).into_owned())
        .collect()
}

#[cfg(test)]
#[path = "hcodex_verify_gate_tests.rs"]
mod tests;
