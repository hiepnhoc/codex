import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn() } }));

import { failureDetail, listFiles, workspaceDiff } from "../src/lib/git";
import { shCommand } from "../src/lib/platform";
import { rpc } from "../src/lib/rpc";

const request = vi.mocked(rpc.request);
const exec = (stdout: string, exitCode = 0, stderr = "") => ({ exitCode, stdout, stderr });

type ExecParams = { command: string[]; cwd: string; timeoutMs: number; outputBytesCap: number; env: Record<string, string> };
const params = (call = 0) => request.mock.calls[call][1] as ExecParams;
const script = (call = 0) => params(call).command[2];

const TWO_FILES = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1 +1 @@",
  "-old",
  "+new",
  "diff --git a/ghi chú.md b/ghi chú.md",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/ghi chú.md",
  "@@ -0,0 +1 @@",
  "+xin chào",
  "",
].join("\n");

beforeEach(() => {
  request.mockResolvedValue(exec(""));
});

describe("workspaceDiff", () => {
  it("runs one shell script in the workspace, through command/exec", async () => {
    await workspaceDiff("/work/app");
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe("command/exec");
    expect(params().cwd).toBe("/work/app");
    expect(params().command).toEqual(shCommand(script()));
  });

  it("never takes git's index lock away from the agent", async () => {
    await workspaceDiff("/work/app");
    expect(params().env).toMatchObject({ GIT_OPTIONAL_LOCKS: "0" });
  });

  // "not a git repository" is told from a real failure by git's words.
  it("asks git to speak English, whatever the machine's language", async () => {
    await workspaceDiff("/work/app");
    expect(params().env).toEqual({ GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" });
  });

  // Without it git writes `ghi chú.txt` as "ghi ch\303\272.txt", quotes included.
  it("asks for every file name as it is, in each of its three diffs", async () => {
    await workspaceDiff("/work/app");
    expect(script().match(/git -c core\.quotepath=off diff /g)).toHaveLength(3);
    expect(script().match(/git diff /g)).toBeNull();
  });

  it("limits how long it waits and how much it reads", async () => {
    await workspaceDiff("/work/app");
    expect(params().timeoutMs).toBe(15000);
    expect(params().outputBytesCap).toBe(2_000_000);
  });

  it("asks for tracked changes against HEAD and for untracked files, relative to the folder", async () => {
    await workspaceDiff("/work/app");
    expect(script()).toContain("git rev-parse --is-inside-work-tree");
    expect(script()).toContain("diff HEAD --no-color --relative");
    expect(script()).toContain("git ls-files -z --others --exclude-standard");
    expect(script()).toContain("--no-index /dev/null");
  });

  it("ends the script with `true`: `git diff --no-index` exits 1 whenever it has something to show", async () => {
    await workspaceDiff("/work/app");
    expect(script().endsWith("; true")).toBe(true);
  });

  it("returns the diff and counts its files", async () => {
    request.mockResolvedValue(exec(TWO_FILES));
    expect(await workspaceDiff("/work/app")).toEqual({ kind: "diff", text: TWO_FILES, files: 2 });
  });

  it("counts only headers at the start of a line, not the same words inside a change", async () => {
    const text = ["diff --git a/notes.md b/notes.md", "@@ -1 +1 @@", "+see the line `diff --git a/x b/x` above", " diff --git a/y b/y", ""].join("\n");
    request.mockResolvedValue(exec(text));
    expect(await workspaceDiff("/work/app")).toMatchObject({ kind: "diff", files: 1 });
  });

  it("is an empty diff of no files in a clean workspace", async () => {
    expect(await workspaceDiff("/work/app")).toEqual({ kind: "diff", text: "", files: 0 });
  });

  it("is unavailable, with git's own words, outside a repository", async () => {
    request.mockResolvedValue(exec("", 3, "fatal: not a git repository (or any of the parent directories): .git\n"));
    expect(await workspaceDiff("/tmp/plain")).toEqual({
      kind: "unavailable",
      reason: "fatal: not a git repository (or any of the parent directories): .git",
    });
  });

  it("says so when the script failed without a word", async () => {
    request.mockResolvedValue(exec("", 3, "  \n"));
    expect(await workspaceDiff("/tmp/plain")).toEqual({ kind: "unavailable", reason: "not a git repository" });
  });

  it("is unavailable whatever case git writes it in", async () => {
    request.mockResolvedValue(exec("", 3, "fatal: Not a git repository: '.git'\n"));
    expect((await workspaceDiff("/tmp/plain")).kind).toBe("unavailable");
  });

  it("is a failure, not an exception, when the request itself fails", async () => {
    request.mockRejectedValue(new Error("command/exec: timed out"));
    expect(await workspaceDiff("/work/app")).toEqual({ kind: "failed", reason: "command/exec: timed out" });
  });

  it("is a failure in the words of what was thrown, when that is not an Error", async () => {
    request.mockRejectedValue("program not found");
    expect(await workspaceDiff("/work/app")).toEqual({ kind: "failed", reason: "program not found" });
  });

  // The server stops the command at its limit and answers with this code and no other word.
  it("is a failure that names the time limit when git was stopped at it, not an empty reason", async () => {
    request.mockResolvedValue(exec("", 124));
    expect(await workspaceDiff("/work/app")).toEqual({ kind: "failed", reason: expect.stringContaining("stopped after 15 seconds") });
  });

  it("does not take what a stopped git had written for the whole diff", async () => {
    request.mockResolvedValue(exec(TWO_FILES, 124));
    expect((await workspaceDiff("/work/app")).kind).toBe("failed");
  });

  it("is a failure, with the shell's own words, where git is not installed", async () => {
    request.mockResolvedValue(exec("", 3, "bash: line 1: git: command not found\n"));
    expect(await workspaceDiff("/work/app")).toEqual({ kind: "failed", reason: "bash: line 1: git: command not found" });
  });

  it("is a failure, with git's own words, when git refuses the repository", async () => {
    const said = "fatal: detected dubious ownership in repository at 'C:/work/app'";
    request.mockResolvedValue(exec("", 3, `${said}\n`));
    expect(await workspaceDiff("C:\\work\\app")).toEqual({ kind: "failed", reason: said });
  });
});

describe("failureDetail", () => {
  it("is the reason alone on macOS and Linux", () => {
    expect(failureDetail("git: command not found", false)).toBe("git: command not found");
  });

  it("adds the bash git runs through on Windows: a missing Git for Windows is the usual cause", () => {
    expect(failureDetail("program not found", true)).toBe("program not found (git runs through C:/Program Files/Git/bin/bash.exe)");
  });
});

describe("listFiles", () => {
  it("lists what git tracks or would track, else every file outside the build folders", async () => {
    await listFiles("/work/app");
    expect(request.mock.calls[0][0]).toBe("command/exec");
    expect(params().cwd).toBe("/work/app");
    expect(params().command).toEqual(shCommand(script()));
    // Names as they are: git would quote a name with a letter outside ASCII.
    expect(script()).toContain("git -c core.quotepath=off ls-files -co --exclude-standard");
    expect(script()).toContain("find . -type f");
    for (const skipped of ["*/.git/*", "*/node_modules/*", "*/target/*"]) expect(script()).toContain(`-not -path '${skipped}'`);
    expect(params().env).toEqual({ GIT_OPTIONAL_LOCKS: "0" });
    expect(params().outputBytesCap).toBe(4_000_000);
  });

  it("returns one path per line, without the empty ones", async () => {
    request.mockResolvedValue(exec("src/a.ts\n\ndocs/ghi chú.md\nREADME.md\n"));
    expect(await listFiles("/work/app")).toEqual(["src/a.ts", "docs/ghi chú.md", "README.md"]);
  });

  it("is an empty list for an empty folder", async () => {
    expect(await listFiles("/work/empty")).toEqual([]);
  });

  it("fails when nothing was listed by the time limit, and gives what there is otherwise", async () => {
    request.mockResolvedValue(exec("", 124));
    await expect(listFiles("/work/app")).rejects.toThrow("not ready after 15 seconds");
    request.mockResolvedValue(exec("src/a.ts\n", 124));
    expect(await listFiles("/work/app")).toEqual(["src/a.ts"]);
  });

  it("lets a failed request reach the caller", async () => {
    request.mockRejectedValue(new Error("command/exec: timed out"));
    await expect(listFiles("/work/app")).rejects.toThrow("timed out");
  });
});
