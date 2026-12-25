import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

// `platform.ts` decides at import time from `navigator`, and Node has a `navigator` of its own
// that says what the test machine is. Every test here names the host it means and imports the
// module again, so the suite runs the same on Windows, macOS and Linux.
const HOSTS = {
  windows: { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0" },
  mac: { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" },
  linux: { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15" },
};

async function on(host: keyof typeof HOSTS | { platform: string; userAgent: string } | undefined) {
  vi.stubGlobal("navigator", typeof host === "string" ? HOSTS[host] : host);
  vi.resetModules();
  return import("../src/lib/platform");
}

describe("isWindows", () => {
  it("is true on Windows and false on macOS and Linux", async () => {
    expect((await on("windows")).isWindows).toBe(true);
    expect((await on("mac")).isWindows).toBe(false);
    expect((await on("linux")).isWindows).toBe(false);
  });

  it("is true when only the user agent says Windows", async () => {
    expect((await on({ platform: "", userAgent: HOSTS.windows.userAgent })).isWindows).toBe(true);
  });

  it("is true when only the platform says Windows", async () => {
    expect((await on({ platform: "Win32", userAgent: "" })).isWindows).toBe(true);
  });

  it("is false where there is no navigator", async () => {
    expect((await on(undefined)).isWindows).toBe(false);
  });
});

describe("shCommand", () => {
  it("runs the script with /bin/sh on macOS and Linux", async () => {
    for (const host of ["mac", "linux"] as const) {
      const { shCommand } = await on(host);
      expect(shCommand("git status"), host).toEqual(["/bin/sh", "-c", "git status"]);
    }
  });

  it("runs the script with Git for Windows' bash on Windows", async () => {
    const { shCommand } = await on("windows");
    expect(shCommand("git status")).toEqual(["C:/Program Files/Git/bin/bash.exe", "-c", "git status"]);
  });

  it("names bash with forward slashes only: command/exec does not find a program given with backslashes", async () => {
    const { shCommand } = await on("windows");
    expect(shCommand("true")[0]).not.toContain("\\");
  });

  it("passes the script as one argument, untouched, on both hosts", async () => {
    const script = `git diff HEAD --no-color; printf '%s\\n' "$1" | head -c 200000`;
    for (const host of ["mac", "windows"] as const) {
      const command = (await on(host)).shCommand(script);
      expect(command, host).toHaveLength(3);
      expect(command[2], host).toBe(script);
    }
  });

  it("appends positional arguments after the script, each one its own argument, on both hosts", async () => {
    for (const host of ["mac", "windows"] as const) {
      const command = (await on(host)).shCommand('echo "$1" "$2"', "proxy", "~/Library/Logs/my log.txt");
      expect(command.slice(1), host).toEqual(["-c", 'echo "$1" "$2"', "proxy", "~/Library/Logs/my log.txt"]);
    }
  });
});

describe("terminalShell", () => {
  it("is a login zsh on macOS and Linux", async () => {
    expect((await on("mac")).terminalShell).toEqual(["/bin/zsh", "-l"]);
    expect((await on("linux")).terminalShell).toEqual(["/bin/zsh", "-l"]);
  });

  it("is PowerShell without its banner on Windows", async () => {
    expect((await on("windows")).terminalShell).toEqual(["powershell.exe", "-NoLogo"]);
  });
});

describe("the host commands built on shCommand", () => {
  /** `proxies.sh` and `git.workspaceDiff`, imported for that host; `request` is what they called. */
  async function hostCommands(host: "windows" | "mac") {
    await on(host);
    const { rpc } = await import("../src/lib/rpc");
    const request = vi.mocked(rpc.request);
    request.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const { sh } = await import("../src/lib/proxies");
    const { workspaceDiff } = await import("../src/lib/git");
    return { sh, workspaceDiff, request };
  }
  const commandOf = (call: unknown[] | undefined) => (call as [string, { command: string[] }])[1].command;

  it("run a proxy script through /bin/sh on macOS, with its arguments after the name", async () => {
    const { sh, request } = await hostCommands("mac");
    await sh('tail -n "$2" "$1"', ["~/Library/Logs/fusebox.log", "200"]);
    expect(commandOf(request.mock.lastCall)).toEqual(["/bin/sh", "-c", 'tail -n "$2" "$1"', "proxy", "~/Library/Logs/fusebox.log", "200"]);
  });

  it("run a proxy script through Git Bash on Windows, with its arguments after the name", async () => {
    const { sh, request } = await hostCommands("windows");
    await sh('tail -n "$2" "$1"', ["~/Library/Logs/fusebox.log", "200"]);
    expect(commandOf(request.mock.lastCall)).toEqual(["C:/Program Files/Git/bin/bash.exe", "-c", 'tail -n "$2" "$1"', "proxy", "~/Library/Logs/fusebox.log", "200"]);
  });

  it("read the workspace diff with the host's shell in the workspace folder, on both hosts", async () => {
    for (const [host, shell, cwd] of [
      ["mac", "/bin/sh", "/Users/me/work"],
      ["windows", "C:/Program Files/Git/bin/bash.exe", "C:\\work\\app"],
    ] as const) {
      const { workspaceDiff, request } = await hostCommands(host);
      await workspaceDiff(cwd);
      const [method, params] = request.mock.lastCall as [string, { command: string[]; cwd: string }];
      expect(method, host).toBe("command/exec");
      expect(params.command.slice(0, 2), host).toEqual([shell, "-c"]);
      expect(params.cwd, host).toBe(cwd);
    }
  });
});

describe("gitBashCandidates", () => {
  it("looks in the usual place first, then the 32-bit one, then the user's own installs", async () => {
    const { gitBashCandidates } = await on("windows");
    expect(gitBashCandidates("C:\\Users\\Some User")).toEqual([
      "C:/Program Files/Git/bin/bash.exe",
      "C:/Program Files (x86)/Git/bin/bash.exe",
      "C:/Users/Some User/AppData/Local/Programs/Git/bin/bash.exe",
      "C:/Users/Some User/scoop/apps/git/current/bin/bash.exe",
    ]);
  });

  it("names every place with forward slashes only, whatever the home folder ends with", async () => {
    const { gitBashCandidates } = await on("windows");
    for (const home of ["C:\\Users\\me\\", "C:/Users/me/", "C:\\Users\\me"]) {
      for (const path of gitBashCandidates(home)) {
        expect(path, home).not.toContain("\\");
        expect(path, home).not.toContain("//");
      }
      expect(gitBashCandidates(home)[2], home).toBe("C:/Users/me/AppData/Local/Programs/Git/bin/bash.exe");
    }
  });

  it("leaves the user's own installs out when the home folder is not known", async () => {
    const { gitBashCandidates } = await on("windows");
    expect(gitBashCandidates("")).toEqual(["C:/Program Files/Git/bin/bash.exe", "C:/Program Files (x86)/Git/bin/bash.exe"]);
  });
});

describe("setGitBash", () => {
  it("starts at the usual place", async () => {
    expect((await on("windows")).gitBashPath()).toBe("C:/Program Files/Git/bin/bash.exe");
  });

  it("is the bash every script runs through from then on, on Windows", async () => {
    const { setGitBash, shCommand, gitBashPath } = await on("windows");
    setGitBash("C:/Users/me/scoop/apps/git/current/bin/bash.exe");
    expect(gitBashPath()).toBe("C:/Users/me/scoop/apps/git/current/bin/bash.exe");
    expect(shCommand("git status", "a")).toEqual(["C:/Users/me/scoop/apps/git/current/bin/bash.exe", "-c", "git status", "a"]);
  });

  it("changes nothing on macOS: a script still runs with /bin/sh", async () => {
    const { setGitBash, shCommand } = await on("mac");
    setGitBash("C:/somewhere/bash.exe");
    expect(shCommand("git status")).toEqual(["/bin/sh", "-c", "git status"]);
  });
});

describe("locateGitBash", () => {
  const METADATA = { isDirectory: false, isFile: true, isSymlink: false, createdAtMs: 0, modifiedAtMs: 0 };

  /** `git.locateGitBash` on that host, where only the paths of `present` exist (a folder when its value is false). */
  async function locating(host: "windows" | "mac", present: Record<string, boolean>) {
    const platform = await on(host);
    const { rpc } = await import("../src/lib/rpc");
    const request = vi.mocked(rpc.request);
    request.mockImplementation((async (method: string, params: { path: string }) => {
      if (method !== "fs/getMetadata" || !(params.path in present)) throw new Error("No such file or directory");
      return present[params.path] ? METADATA : { ...METADATA, isFile: false, isDirectory: true };
    }) as never);
    const { locateGitBash, workspaceDiff } = await import("../src/lib/git");
    const asked = () => request.mock.calls.filter(([method]) => method === "fs/getMetadata").map(([, params]) => (params as { path: string }).path);
    return { platform, request, locateGitBash, workspaceDiff, asked };
  }

  const USUAL = "C:/Program Files/Git/bin/bash.exe";
  const PER_USER = "C:/Users/me/AppData/Local/Programs/Git/bin/bash.exe";
  const SCOOP = "C:/Users/me/scoop/apps/git/current/bin/bash.exe";

  it("finds bash in the usual place with one question", async () => {
    const { locateGitBash, asked, platform } = await locating("windows", { [USUAL]: true, [PER_USER]: true });
    expect(await locateGitBash("C:\\Users\\me")).toBe(USUAL);
    expect(asked()).toEqual([USUAL]);
    expect(platform.gitBashPath()).toBe(USUAL);
  });

  it("finds an install for one user when the usual place has none, and runs scripts through it", async () => {
    const { locateGitBash, platform } = await locating("windows", { [PER_USER]: true });
    expect(await locateGitBash("C:\\Users\\me")).toBe(PER_USER);
    expect(platform.shCommand("true")[0]).toBe(PER_USER);
  });

  it("finds a scoop install last", async () => {
    const { locateGitBash, asked } = await locating("windows", { [SCOOP]: true });
    expect(await locateGitBash("C:\\Users\\me")).toBe(SCOOP);
    expect(asked()).toHaveLength(4);
  });

  it("passes over a folder of that name", async () => {
    const { locateGitBash } = await locating("windows", { [USUAL]: false, [PER_USER]: true });
    expect(await locateGitBash("C:\\Users\\me")).toBe(PER_USER);
  });

  it("answers null and keeps the usual place where Git for Windows is not installed", async () => {
    const { locateGitBash, platform } = await locating("windows", {});
    expect(await locateGitBash("C:\\Users\\me")).toBeNull();
    expect(platform.gitBashPath()).toBe(USUAL);
  });

  it("asks nothing on macOS", async () => {
    const { locateGitBash, asked } = await locating("mac", { [USUAL]: true });
    expect(await locateGitBash("/Users/me")).toBeNull();
    expect(asked()).toEqual([]);
  });
});

describe("nullDevice", () => {
  it("is NUL for a Windows program and /dev/null elsewhere", async () => {
    const { nullDevice } = await on("mac");
    expect(nullDevice(true)).toBe("NUL");
    expect(nullDevice(false)).toBe("/dev/null");
  });

  it("follows the host when none is named", async () => {
    expect((await on("windows")).nullDevice()).toBe("NUL");
    expect((await on("mac")).nullDevice()).toBe("/dev/null");
    expect((await on("linux")).nullDevice()).toBe("/dev/null");
  });
});
