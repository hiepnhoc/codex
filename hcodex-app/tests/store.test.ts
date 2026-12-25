import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn() } }));

import {
  activityOf,
  agentLabel,
  agentRows,
  configOverrides,
  displayCommand,
  rootOf,
  stateFromStatus,
  titleOf,
  type AgentState,
  type ThreadMeta,
} from "../src/lib/store";
import type { Thread } from "../src/protocol/v2/Thread";
import type { ThreadItem } from "../src/protocol/v2/ThreadItem";

describe("displayCommand", () => {
  it("shows the script of a zsh, bash or sh wrapper", () => {
    expect(displayCommand("/bin/zsh -lc 'ls -la'")).toBe("ls -la");
    expect(displayCommand("zsh -lc 'git status'")).toBe("git status");
    expect(displayCommand("/usr/bin/bash -lc 'cargo test'")).toBe("cargo test");
    expect(displayCommand("bash -c 'make'")).toBe("make");
    expect(displayCommand("/bin/sh -c 'echo hi'")).toBe("echo hi");
  });

  it("shows a double-quoted script, and keeps quotes inside the script", () => {
    expect(displayCommand('/bin/zsh -lc "ls -la"')).toBe("ls -la");
    expect(displayCommand(`/bin/zsh -lc 'echo "a b" | wc -c'`)).toBe('echo "a b" | wc -c');
  });

  it("shows a one-word script, which is passed without quotes", () => {
    expect(displayCommand("/bin/zsh -lc ls")).toBe("ls");
    expect(displayCommand("bash -lc pwd")).toBe("pwd");
  });

  it("keeps every line of a script of several lines", () => {
    expect(displayCommand("/bin/zsh -lc 'cd app\npnpm test'")).toBe("cd app\npnpm test");
  });

  it("shows the script of a Git Bash wrapper whose path has a space and is quoted", () => {
    expect(displayCommand(`"C:/Program Files/Git/bin/bash.exe" -lc 'ls'`)).toBe("ls");
    expect(displayCommand(`"C:/Program Files/Git/bin/bash.exe" -lc "git status --short"`)).toBe("git status --short");
    expect(displayCommand(`'C:/Program Files/Git/bin/bash.exe' -lc 'git log -1'`)).toBe("git log -1");
    expect(displayCommand(`"C:/Program Files/Git/bin/bash.exe" -lc ls`)).toBe("ls");
  });

  it("shows the script of a Git Bash wrapper given with backslashes, single or escaped", () => {
    expect(displayCommand(`"C:\\Program Files\\Git\\bin\\bash.exe" -lc 'ls'`)).toBe("ls");
    expect(displayCommand(`"C:\\\\Program Files\\\\Git\\\\bin\\\\bash.exe" -lc 'ls'`)).toBe("ls");
    expect(displayCommand(`'C:\\Program Files\\Git\\usr\\bin\\sh.exe' -c 'ls'`)).toBe("ls");
  });

  it("shows the script of a Git Bash wrapper whose path is not quoted", () => {
    expect(displayCommand("C:/Program Files/Git/bin/bash.exe -lc 'ls'")).toBe("ls");
    expect(displayCommand("C:\\Git\\bin\\bash.exe -c 'ls'")).toBe("ls");
    expect(displayCommand("bash.exe -lc 'ls'")).toBe("ls");
  });

  it("shows the command of a PowerShell wrapper", () => {
    expect(displayCommand('powershell.exe -Command "Get-ChildItem notes"')).toBe("Get-ChildItem notes");
    expect(displayCommand("powershell -Command 'Get-Date'")).toBe("Get-Date");
    expect(displayCommand("pwsh -c 'ls'")).toBe("ls");
  });

  it("shows a PowerShell command that is not quoted, in full", () => {
    expect(displayCommand("powershell.exe -Command Get-ChildItem notes")).toBe("Get-ChildItem notes");
  });

  it("skips PowerShell's own options before -Command", () => {
    expect(displayCommand('powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-Date"')).toBe("Get-Date");
    expect(displayCommand('powershell.exe -NoLogo -NoProfile -NonInteractive -Command "Get-Date"')).toBe("Get-Date");
  });

  it("shows the command of pwsh given by its quoted full path", () => {
    expect(displayCommand(`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "Get-ChildItem notes"`)).toBe("Get-ChildItem notes");
    expect(displayCommand(`'C:\\Program Files\\PowerShell\\7\\pwsh.exe' -Command 'Get-ChildItem notes'`)).toBe("Get-ChildItem notes");
  });

  it("shows the command when the path's backslashes are escaped", () => {
    expect(displayCommand(`"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -NoProfile -Command "Get-Date"`)).toBe("Get-Date");
    expect(displayCommand("C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe -Command ls")).toBe("ls");
  });

  it("shows the command of PowerShell given by an unquoted full path, even one with a space", () => {
    expect(displayCommand("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -Command Get-Date")).toBe("Get-Date");
    expect(displayCommand("C:\\Program Files\\PowerShell\\7\\pwsh.exe -Command Get-Date")).toBe("Get-Date");
  });

  it("shows the command of a cmd wrapper, whatever the letter case", () => {
    expect(displayCommand("cmd.exe /c dir")).toBe("dir");
    expect(displayCommand('cmd /c "dir /b src"')).toBe("dir /b src");
    expect(displayCommand("C:\\Windows\\System32\\cmd.exe /c type notes.txt")).toBe("type notes.txt");
    expect(displayCommand("CMD.EXE /C dir")).toBe("dir");
  });

  it("leaves a command that is not a shell wrapper as it is", () => {
    for (const command of [
      "git status",
      "bash build.sh",
      "ssh host -c 'uptime'",
      "pnpm exec zsh -lc 'ls'",
      "/opt/tools/fish -c 'ls'",
      "powershell.exe -File deploy.ps1",
      "echo cmd /c dir",
      "",
    ]) {
      expect(displayCommand(command), command).toBe(command);
    }
  });

  it("leaves a shell that is given more than its script as it is", () => {
    expect(displayCommand("sh -c echo hi")).toBe("sh -c echo hi");
  });
});

const meta = (id: string, over: Partial<ThreadMeta> = {}): ThreadMeta => ({
  id,
  parentId: null,
  title: "",
  cwd: "/work",
  provider: "hibox",
  model: null,
  role: null,
  nickname: null,
  path: null,
  state: "idle",
  turnStartedAt: null,
  turnId: null,
  lastTurnMs: null,
  activity: "",
  directInput: null,
  known: true,
  historyLoaded: false,
  ...over,
});

const byId = (...threads: ThreadMeta[]) => Object.fromEntries(threads.map((t) => [t.id, t]));

describe("rootOf", () => {
  it("is the thread itself when it has no parent", () => {
    expect(rootOf(byId(meta("main")), "main")).toBe("main");
  });

  it("climbs from a sub-agent of a sub-agent to the main thread", () => {
    const threads = byId(meta("main"), meta("child", { parentId: "main" }), meta("grandchild", { parentId: "child" }));
    expect(rootOf(threads, "grandchild")).toBe("main");
    expect(rootOf(threads, "child")).toBe("main");
  });

  it("stops at the highest thread it knows when a parent is not loaded", () => {
    const threads = byId(meta("child", { parentId: "gone" }), meta("grandchild", { parentId: "child" }));
    expect(rootOf(threads, "grandchild")).toBe("child");
  });

  it("is the id itself for a thread it does not know", () => {
    expect(rootOf({}, "stranger")).toBe("stranger");
  });

  it("ends on threads that name each other as parent", () => {
    const threads = byId(meta("a", { parentId: "b" }), meta("b", { parentId: "a" }));
    expect(["a", "b"]).toContain(rootOf(threads, "a"));
  });
});

describe("agentRows", () => {
  it("is empty without a root or for a root that is not loaded", () => {
    const threads = byId(meta("main"));
    expect(agentRows(threads, null)).toEqual([]);
    expect(agentRows(threads, "other")).toEqual([]);
  });

  it("is the main thread alone, at depth 0, when it has no sub-agents", () => {
    expect(agentRows(byId(meta("main")), "main")).toEqual([{ ...meta("main"), depth: 0 }]);
  });

  it("lists sub-agents under their parent, one level deeper each", () => {
    const threads = byId(meta("main"), meta("b", { parentId: "main" }), meta("b1", { parentId: "b" }), meta("a", { parentId: "main" }));
    expect(agentRows(threads, "main").map((r) => [r.id, r.depth])).toEqual([
      ["main", 0],
      ["a", 1],
      ["b", 1],
      ["b1", 2],
    ]);
  });

  it("orders siblings: needs approval, running, failed, finished, closed", () => {
    const sub = (id: string, state: AgentState) => meta(id, { parentId: "main", state });
    const threads = byId(meta("main"), sub("s1", "closed"), sub("s2", "done"), sub("s3", "error"), sub("s4", "running"), sub("s5", "waiting"));
    expect(agentRows(threads, "main").map((r) => r.id)).toEqual(["main", "s5", "s4", "s3", "s2", "s1"]);
  });

  it("orders idle, done and unloaded siblings among themselves by id", () => {
    const sub = (id: string, state: AgentState) => meta(id, { parentId: "main", state });
    const threads = byId(meta("main"), sub("c", "idle"), sub("a", "notLoaded"), sub("b", "done"));
    expect(agentRows(threads, "main").map((r) => r.id)).toEqual(["main", "a", "b", "c"]);
  });

  it("leaves out the threads of another session", () => {
    const threads = byId(meta("main"), meta("mine", { parentId: "main" }), meta("other"), meta("theirs", { parentId: "other" }));
    expect(agentRows(threads, "main").map((r) => r.id)).toEqual(["main", "mine"]);
  });

  it("shows only the sub-tree when started from a sub-agent", () => {
    const threads = byId(meta("main"), meta("child", { parentId: "main" }), meta("grandchild", { parentId: "child" }));
    expect(agentRows(threads, "child").map((r) => [r.id, r.depth])).toEqual([
      ["child", 0],
      ["grandchild", 1],
    ]);
  });
});

describe("agentLabel", () => {
  it("is Main for the main thread, whatever else it carries", () => {
    expect(agentLabel(meta("t1", { nickname: "Rex", path: "/root" }))).toBe("Main");
  });

  it("is the agent path when there is one", () => {
    expect(agentLabel(meta("t2", { parentId: "t1", path: "/root/reviewer", nickname: "Rex", role: "reviewer" }))).toBe("/root/reviewer");
  });

  it("is the nickname with the role in brackets when both are known", () => {
    expect(agentLabel(meta("t2", { parentId: "t1", nickname: "Rex", role: "reviewer" }))).toBe("Rex [reviewer]");
  });

  it("is the nickname or the role alone when only one is known", () => {
    expect(agentLabel(meta("t2", { parentId: "t1", nickname: "Rex" }))).toBe("Rex");
    expect(agentLabel(meta("t2", { parentId: "t1", role: "reviewer" }))).toBe("reviewer");
  });

  it("falls back to the last six characters of the thread id", () => {
    expect(agentLabel(meta("019b2c4e-7a10-7f3e-9c1d-2f6a8b90abcd", { parentId: "t1" }))).toBe("agent 90abcd");
  });
});

describe("stateFromStatus", () => {
  const was = (state: AgentState) => meta("t", { state });

  it("is running for an active thread and waiting when it waits on the user", () => {
    expect(stateFromStatus({ type: "active", activeFlags: [] }, undefined, false)).toBe("running");
    expect(stateFromStatus({ type: "active", activeFlags: ["waitingOnApproval"] }, was("running"), false)).toBe("waiting");
    expect(stateFromStatus({ type: "active", activeFlags: ["waitingOnUserInput"] }, was("running"), true)).toBe("waiting");
  });

  it("is error for a system error", () => {
    expect(stateFromStatus({ type: "systemError" }, was("running"), false)).toBe("error");
  });

  it("is idle for an idle main thread, also right after it ran", () => {
    expect(stateFromStatus({ type: "idle" }, undefined, false)).toBe("idle");
    expect(stateFromStatus({ type: "idle" }, was("running"), false)).toBe("idle");
  });

  it("is done for an idle sub-agent that ran, and stays done", () => {
    expect(stateFromStatus({ type: "idle" }, was("running"), true)).toBe("done");
    expect(stateFromStatus({ type: "idle" }, was("waiting"), true)).toBe("done");
    expect(stateFromStatus({ type: "idle" }, was("done"), true)).toBe("done");
  });

  it("is idle for an idle sub-agent that has not run yet", () => {
    expect(stateFromStatus({ type: "idle" }, undefined, true)).toBe("idle");
    expect(stateFromStatus({ type: "idle" }, was("idle"), true)).toBe("idle");
  });

  it("keeps error and closed when the thread goes idle afterwards", () => {
    expect(stateFromStatus({ type: "idle" }, was("error"), false)).toBe("error");
    expect(stateFromStatus({ type: "idle" }, was("closed"), true)).toBe("closed");
  });

  it("keeps what was known of an unloaded thread, unless it was still working", () => {
    expect(stateFromStatus({ type: "notLoaded" }, was("done"), true)).toBe("done");
    expect(stateFromStatus({ type: "notLoaded" }, was("error"), true)).toBe("error");
    expect(stateFromStatus({ type: "notLoaded" }, was("running"), true)).toBe("notLoaded");
    expect(stateFromStatus({ type: "notLoaded" }, was("waiting"), true)).toBe("notLoaded");
    expect(stateFromStatus({ type: "notLoaded" }, undefined, false)).toBe("notLoaded");
  });
});

describe("titleOf", () => {
  const thread = (name: string | null, preview: string | null) => ({ name, preview }) as unknown as Thread;

  it("is the session's name when it has one", () => {
    expect(titleOf(thread("Fix the login bug", "please fix the login bug in auth.ts"))).toBe("Fix the login bug");
  });

  it("is the first line of the first message otherwise, without the space around it", () => {
    expect(titleOf(thread(null, "  add a test suite  \nfor every pure function\n"))).toBe("add a test suite");
  });

  it("leaves no carriage return on a title cut from text with Windows line ends", () => {
    expect(titleOf(thread(null, "add a test suite\r\nfor every pure function\r\n"))).toBe("add a test suite");
    expect(titleOf(thread("Fix the login bug\r\n", null))).toBe("Fix the login bug");
  });

  it("is (untitled) for a session with neither, or with only blank text", () => {
    expect(titleOf(thread(null, null))).toBe("(untitled)");
    expect(titleOf(thread(null, " \n "))).toBe("(untitled)");
  });
});

describe("activityOf", () => {
  const item = (fields: Record<string, unknown>) => ({ id: "i1", ...fields }) as unknown as ThreadItem;
  const change = (path: string) => ({ path, kind: { type: "update", move_path: null }, diff: "" });

  it("is the command an agent runs, without the shell wrapper", () => {
    expect(activityOf(item({ type: "commandExecution", command: "/bin/zsh -lc 'pnpm test'" }))).toBe("$ pnpm test");
    expect(activityOf(item({ type: "commandExecution", command: `"C:/Program Files/Git/bin/bash.exe" -lc 'pnpm test'` }))).toBe("$ pnpm test");
  });

  it("is the first line of what the agent said", () => {
    expect(activityOf(item({ type: "agentMessage", text: "\n  Done.\nThe tests pass." }))).toBe("Done.");
    expect(activityOf(item({ type: "agentMessage", text: "Done.\r\nThe tests pass." }))).toBe("Done.");
  });

  it("is nothing for a message with no text yet", () => {
    expect(activityOf(item({ type: "agentMessage", text: "" }))).toBeNull();
  });

  it("names the edited files without their folders", () => {
    expect(activityOf(item({ type: "fileChange", changes: [change("/work/src/a.ts"), change("docs/b.md")] }))).toBe("edit a.ts, b.md");
  });

  it("names the edited files of a Windows workspace without their folders", () => {
    expect(activityOf(item({ type: "fileChange", changes: [change("C:\\work\\app\\src\\a.ts"), change("C:\\work\\app/docs/b.md")] }))).toBe("edit a.ts, b.md");
  });

  it("is nothing for a file change without files", () => {
    expect(activityOf(item({ type: "fileChange", changes: [] }))).toBeNull();
  });

  it("names the server and tool of a tool call", () => {
    expect(activityOf(item({ type: "mcpToolCall", server: "github", tool: "create_issue" }))).toBe("tool github.create_issue");
  });

  it("is nothing for items that are not activity, like the user's message or reasoning", () => {
    expect(activityOf(item({ type: "userMessage", content: [] }))).toBeNull();
    expect(activityOf(item({ type: "reasoning", summary: [], content: [] }))).toBeNull();
  });
});

describe("configOverrides", () => {
  const override = (model: string) => ({ config: { "agents.default_subagent_model": model } });

  it("makes sub-agents use the session's model on a provider other than the default", () => {
    expect(configOverrides({ provider: "ollama", model: "llama3" }, "hibox")).toEqual(override("llama3"));
  });

  it("overrides nothing on the default provider", () => {
    expect(configOverrides({ provider: "hibox", model: "gpt-5" }, "hibox")).toEqual({});
  });

  it("overrides nothing without a choice, a model or a provider", () => {
    expect(configOverrides(null, "hibox")).toEqual({});
    expect(configOverrides({ provider: "ollama", model: "" }, "hibox")).toEqual({});
    expect(configOverrides({ provider: "", model: "llama3" }, "hibox")).toEqual({});
  });

  it("overrides when the default provider is not known, since any provider may then be another one", () => {
    expect(configOverrides({ provider: "ollama", model: "llama3" }, "")).toEqual(override("llama3"));
  });
});
