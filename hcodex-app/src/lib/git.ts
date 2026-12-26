/** Working-tree diff of a workspace, read through app-server's one-off `command/exec`. */
import { rpc } from "./rpc";
import { gitBashCandidates, gitBashPath, isWindows, setGitBash, shCommand } from "./platform";
import type { CommandExecResponse } from "../protocol/v2/CommandExecResponse";
import type { FsGetMetadataResponse } from "../protocol/v2/FsGetMetadataResponse";

export type WorkspaceDiff =
  | { kind: "diff"; text: string; files: number }
  /** Not a git repository: the caller falls back to the turn's own patch. */
  | { kind: "unavailable"; reason: string }
  /** Git could not be asked (no shell, no git, a repository git refuses): the caller says why. */
  | { kind: "failed"; reason: string };

/**
 * Windows only: finds Git for Windows' bash where it is installed, so that an install outside
 * `C:\Program Files` still gives the Changes tab and the file search their shell. `home` is
 * the user's own folder. Returns the bash found; with none, `shCommand` keeps the usual place
 * and the failure that follows names it.
 */
export async function locateGitBash(home: string): Promise<string | null> {
  if (!isWindows) return null;
  for (const path of gitBashCandidates(home)) {
    try {
      if ((await rpc.request<FsGetMetadataResponse>("fs/getMetadata", { path })).isFile) {
        setGitBash(path);
        return path;
      }
    } catch {
      // Not installed there.
    }
  }
  return null;
}

/**
 * What the Changes tab shows under "could not read": git's or the shell's own words, and on
 * Windows the bash they went through, since a missing Git for Windows is the usual cause there.
 */
export const failureDetail = (reason: string, windows: boolean = isWindows) =>
  windows ? `${reason} (git runs through ${gitBashPath()})` : reason;

// Tracked changes against HEAD, then every untracked file as an "added" diff.
// `--relative`: only this folder, with paths relative to it, also when the workspace is a
// subfolder of the repository (untracked files are listed that way already).
// `git diff --no-index` exits 1 when files differ, so the script always ends with `true`.
// `core.quotepath=off`: git writes a name with a letter outside ASCII as `"ghi ch\303\272.txt"`
// otherwise, which is no path the app could show or open.
const GIT = "git -c core.quotepath=off";
const SCRIPT = [
  "git rev-parse --is-inside-work-tree >/dev/null || exit 3",
  `${GIT} diff HEAD --no-color --relative 2>/dev/null || ${GIT} diff --no-color --relative`,
  `git ls-files -z --others --exclude-standard | head -c 200000 | xargs -0 -n1 ${GIT} diff --no-color --no-index /dev/null 2>/dev/null`,
  "true",
].join("; ");

const TIMEOUT_MS = 15000;
/** What the server answers for a command it stopped at its time limit; it says nothing else about it. */
const TIMED_OUT = 124;

export async function workspaceDiff(cwd: string): Promise<WorkspaceDiff> {
  try {
    const r = await rpc.request<CommandExecResponse>("command/exec", {
      command: shCommand(SCRIPT),
      cwd,
      timeoutMs: TIMEOUT_MS,
      outputBytesCap: 2_000_000,
      // Reading the diff must not take the index lock away from the agent's own git commands.
      // What git says is read below, so it is asked to say it in English whatever the
      // machine's language is.
      env: { GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
    });
    if (r.exitCode === TIMED_OUT) return { kind: "failed", reason: `git was stopped after ${TIMEOUT_MS / 1000} seconds; the repository may be too large to read in one go` };
    if (r.exitCode !== 0) {
      const said = r.stderr.trim();
      // Anything else git or the shell says is a failure worth reading: git is not installed,
      // or it refuses the repository ("dubious ownership").
      if (!said || /not a git repository/i.test(said)) return { kind: "unavailable", reason: said || "not a git repository" };
      return { kind: "failed", reason: said };
    }
    const files = (r.stdout.match(/^diff --git /gm) ?? []).length;
    return { kind: "diff", text: r.stdout, files };
  } catch (e) {
    return { kind: "failed", reason: e instanceof Error ? e.message : String(e) };
  }
}

// Every file git would track, else (not a repository) every file outside the usual build folders.
const LIST_SCRIPT =
  `${GIT} ls-files -co --exclude-standard 2>/dev/null || ` +
  "find . -type f -not -path '*/.git/*' -not -path '*/node_modules/*' -not -path '*/target/*' | cut -c3-";

/** Paths of the workspace's files, relative to it, for the explorer's search. */
export async function listFiles(cwd: string): Promise<string[]> {
  const r = await rpc.request<CommandExecResponse>("command/exec", {
    command: shCommand(LIST_SCRIPT),
    cwd,
    timeoutMs: TIMEOUT_MS,
    outputBytesCap: 4_000_000,
    env: { GIT_OPTIONAL_LOCKS: "0" },
  });
  const files = r.stdout.split("\n").filter(Boolean);
  // What was listed by then is worth searching; nothing at all is not an empty workspace.
  if (r.exitCode === TIMED_OUT && !files.length) throw new Error(`the file list was not ready after ${TIMEOUT_MS / 1000} seconds`);
  return files;
}
