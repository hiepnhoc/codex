/** Where the app-server host runs: the app spawns `hcodex app-server` on this machine. */
export const isWindows: boolean =
  typeof navigator !== "undefined" && (/^Win/i.test(navigator.platform) || /Windows/i.test(navigator.userAgent));

/**
 * Git for Windows' bash: `sh`/`bash` on PATH may resolve to WSL's launcher instead.
 * Forward slashes on purpose: app-server's `command/exec` does not find a program given
 * with backslashes.
 */
const GIT_BASH = "C:/Program Files/Git/bin/bash.exe";
let gitBash = GIT_BASH;

/**
 * Where Git for Windows puts its bash, the usual place first: its installer for every user,
 * the 32-bit one, its installer for one user, then scoop. `home` is the user's own folder.
 */
export function gitBashCandidates(home: string): string[] {
  const user = home.replace(/\\/g, "/").replace(/\/+$/, "");
  const own = user ? [`${user}/AppData/Local/Programs/Git/bin/bash.exe`, `${user}/scoop/apps/git/current/bin/bash.exe`] : [];
  return [GIT_BASH, "C:/Program Files (x86)/Git/bin/bash.exe", ...own];
}

/** The bash that `shCommand` runs on Windows from now on (`git.locateGitBash` finds it). */
export function setGitBash(path: string) {
  gitBash = path;
}

/** The bash that `shCommand` runs on Windows. */
export const gitBashPath = () => gitBash;

/** Command line that runs a POSIX shell script (plus positional args) on the host. */
export function shCommand(script: string, ...args: string[]): string[] {
  return isWindows ? [gitBash, "-c", script, ...args] : ["/bin/sh", "-c", script, ...args];
}

/**
 * Where a program on the host is told to throw its output away, when it is started as it is,
 * not through a shell. `/dev/null` is no file to a Windows program: `curl.exe -o /dev/null`
 * stops after the status line with error 23.
 */
export const nullDevice = (windows: boolean = isWindows) => (windows ? "NUL" : "/dev/null");

/** Interactive shell for the Terminal pane. */
export const terminalShell: string[] = isWindows ? ["powershell.exe", "-NoLogo"] : ["/bin/zsh", "-l"];
