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
