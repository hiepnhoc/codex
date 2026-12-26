// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));
// The pane reads the store through three hooks; the tests hand it the state directly and keep
// every pure function of the store (`agentRows`, `agentLabel`, `displayCommand`) real.
vi.mock("../src/lib/store", async () => ({
  ...(await vi.importActual<typeof import("../src/lib/store")>("../src/lib/store")),
  useThreads: vi.fn(),
  useAllItems: vi.fn(),
  useAgentRows: vi.fn(),
}));
// An icon is told apart by its name here, not by its path data.
vi.mock("../src/components/Icon", async () => {
  const { createElement } = await import("react");
  return { Icon: ({ name }: { name: string }) => createElement("i", { "data-icon": name }) };
});

import { act, fireEvent, render } from "./dom";
import { TasksPane } from "../src/components/TasksPane";
import { agentRows, useAgentRows, useAllItems, useThreads, type ThreadMeta, type UiItem } from "../src/lib/store";
import type { ThreadItem } from "../src/protocol/v2/ThreadItem";

type Command = Extract<ThreadItem, { type: "commandExecution" }>;
type ToolCall = Extract<ThreadItem, { type: "mcpToolCall" }>;
type SubAgent = Extract<ThreadItem, { type: "subAgentActivity" }>;

const NOW = Date.UTC(2026, 11, 19, 3, 0, 0);
const ROOT = "thread-root";
const SUB = "thread-sub-000001";

let threads: Record<string, ThreadMeta>;
let items: Record<string, UiItem[]>;

function meta(id: string, over: Partial<ThreadMeta> = {}): ThreadMeta {
  return {
    id,
    parentId: null,
    title: "",
    cwd: "/work/app",
    provider: "local-proxy",
    model: "gpt-5",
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
    historyLoaded: true,
    ...over,
  };
}

const command = (id: string, over: Partial<Command> = {}): Command => ({
  type: "commandExecution",
  id,
  pluginId: null,
  scriptPath: null,
  command: "ls",
  cwd: "/work/app",
  processId: null,
  source: "agent",
  status: "completed",
  commandActions: [],
  aggregatedOutput: null,
  exitCode: 0,
  durationMs: null,
  ...over,
});

const tool = (id: string, over: Partial<ToolCall> = {}): ToolCall => ({
  type: "mcpToolCall",
  id,
  server: "github",
  environmentId: null,
  tool: "search_issues",
  status: "completed",
  arguments: {},
  appContext: null,
  mcpAppUi: null,
  pluginId: null,
  readOnlyHint: null,
  result: null,
  error: null,
  durationMs: null,
  ...over,
});

const spawned = (id: string, agentThreadId: string, over: Partial<SubAgent> = {}): SubAgent => ({
  type: "subAgentActivity",
  id,
  kind: "started",
  agentThreadId,
  agentPath: "",
  model: null,
  reasoningEffort: null,
  ...over,
});

/** A finished item by default; `startedAt` and `completedAt` are seconds before `NOW`. */
function ui(item: ThreadItem, over: { ago?: number; took?: number | null; stream?: string; done?: boolean } = {}): UiItem {
  const { ago = 60, took = 5, stream = "", done = true } = over;
  const startedAt = NOW - ago * 1000;
  return { item, stream, done, startedAt, completedAt: took == null ? null : startedAt + took * 1000 };
}

const running = (item: ThreadItem, ago: number, stream = ""): UiItem => ui(item, { ago, took: null, stream, done: false });

const onSelectAgent = vi.fn<(threadId: string) => void>();

function show(rootId: string | null = ROOT) {
  return render(<TasksPane rootId={rootId} onSelectAgent={onSelectAgent} />);
}

/** What each row says: label, who ran it, the time or the failure badge. */
const rows = (root: ParentNode) =>
  Array.from(root.querySelectorAll(".task")).map((row) =>
    [row.querySelector(".label")!.textContent, row.querySelector(".who")?.textContent, row.querySelector(".row-time")?.textContent ?? row.querySelector(".badge")?.textContent].filter((x) => x !== undefined),
  );

const groups = (root: ParentNode) => Array.from(root.querySelectorAll(".tasks-group")).map((g) => g.textContent!.trim());

const EMPTY_TEXT = "Commands, tools and sub-agents of this session show here as they run.";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  threads = { [ROOT]: meta(ROOT) };
  items = {};
  vi.mocked(useThreads).mockImplementation(() => threads);
  vi.mocked(useAllItems).mockImplementation(() => items);
  vi.mocked(useAgentRows).mockImplementation((rootId) => agentRows(threads, rootId));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("nothing to show", () => {
  it("explains what the pane is for when no session is open", () => {
    const { container } = show(null);
    expect(container.querySelector(".empty")!.textContent).toBe(EMPTY_TEXT);
    expect(container.querySelector('[data-icon="pulse"]')).not.toBeNull();
    expect(container.querySelector(".tasks")).toBeNull();
  });

  it("explains it for a session that has run nothing yet", () => {
    expect(show().container.querySelector(".empty")!.textContent).toBe(EMPTY_TEXT);
  });

  it("explains it for a session the store does not know", () => {
    items = { unknown: [ui(command("c1"))] };
    expect(show("unknown").container.querySelector(".empty")!.textContent).toBe(EMPTY_TEXT);
  });

  it("does not count messages, reasoning or file changes as tasks", () => {
    items = {
      [ROOT]: [
        ui({ type: "userMessage", id: "u1", clientId: null, content: [{ type: "text", text: "hi", text_elements: [] }] }),
        ui({ type: "reasoning", id: "r1", summary: ["thinking"], content: [] }),
        ui({ type: "fileChange", id: "f1", status: "completed", changes: [{ path: "a.ts", kind: { type: "add" }, diff: "x" }] }),
        ui({ type: "plan", id: "p1", text: "1. do it" }),
      ],
    };
    expect(show().container.querySelector(".empty")).not.toBeNull();
  });

  it("does not list what a sub-agent did later, only that it started", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT });
    items = { [ROOT]: [ui(spawned("s1", SUB, { kind: "interacted" })), ui(spawned("s2", SUB, { kind: "completed" })), ui(spawned("s3", SUB, { kind: "interrupted" }))] };
    expect(show().container.querySelector(".empty")).not.toBeNull();
  });
});

describe("commands", () => {
  it("shows what the shell wrapper actually ran, in monospace, with the time it took", () => {
    items = { [ROOT]: [ui(command("c1", { command: "/bin/zsh -lc 'pnpm test'" }), { took: 134 })] };
    const { container } = show();
    expect(groups(container)).toEqual(["Finished 1"]);
    expect(rows(container)).toEqual([["pnpm test", "2m 14s"]]);
    const label = container.querySelector(".label")!;
    expect(label.classList.contains("mono")).toBe(true);
    expect(label.getAttribute("title")).toBe("pnpm test");
    expect(container.querySelector('.task [data-icon="terminal"]')).not.toBeNull();
  });

  it("lists a command in progress under Running, with how long it has been running", () => {
    items = { [ROOT]: [running(command("c1", { command: "cargo build", status: "inProgress", exitCode: null }), 12)] };
    const { container } = show();
    expect(groups(container)).toEqual(["Running 1"]);
    expect(container.querySelector(".tasks-group .live-dot")).not.toBeNull();
    expect(rows(container)).toEqual([["cargo build", "12s"]]);
  });

  it("counts the running time up every second", () => {
    items = { [ROOT]: [running(command("c1", { status: "inProgress", exitCode: null }), 58)] };
    const { container } = show();
    expect(rows(container)).toEqual([["ls", "58s"]]);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(rows(container)).toEqual([["ls", "59s"]]);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(rows(container)).toEqual([["ls", "1m 00s"]]);
  });

  it("runs no clock when nothing is running", () => {
    items = { [ROOT]: [ui(command("c1"))] };
    show();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("marks a command that failed, was declined, or ended with a non-zero exit code, instead of its time", () => {
    items = {
      [ROOT]: [
        ui(command("c1", { command: "a", status: "failed", exitCode: null }), { ago: 30 }),
        ui(command("c2", { command: "b", status: "declined", exitCode: null }), { ago: 20 }),
        ui(command("c3", { command: "c", status: "completed", exitCode: 2 }), { ago: 10 }),
      ],
    };
    const { container } = show();
    expect(groups(container)).toEqual(["Finished 3"]);
    expect(rows(container)).toEqual([
      ["c", "Failed"],
      ["b", "Failed"],
      ["a", "Failed"],
    ]);
    expect(container.querySelectorAll(".badge.err")).toHaveLength(3);
    expect(container.querySelector(".row-time")).toBeNull();
  });

  it("shows no time for a finished command whose start is unknown, as in a reopened session", () => {
    items = { [ROOT]: [{ item: command("c1"), stream: "", done: true, startedAt: 0, completedAt: null }] };
    expect(rows(show().container)).toEqual([["ls"]]);
  });

  it("shows no time for a finished command whose end is unknown", () => {
    items = { [ROOT]: [ui(command("c1"), { took: null })] };
    expect(rows(show().container)).toEqual([["ls"]]);
  });

  it("keeps a command in Vietnamese as it was typed", () => {
    items = { [ROOT]: [ui(command("c1", { command: `bash -lc 'echo "Xin chào thế giới" > "ghi chú.txt"'` }))] };
    expect(rows(show().container)[0][0]).toBe('echo "Xin chào thế giới" > "ghi chú.txt"');
  });
});

describe("what opens under a command or a tool", () => {
  const body = (root: ParentNode) => root.querySelector(".task .act-body")!;

  it("is a closed block until its line is clicked", () => {
    items = { [ROOT]: [ui(command("c1", { aggregatedOutput: "ok" }))] };
    const details = show().container.querySelector("details.task") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary .label")!.textContent).toBe("ls");
  });

  it("shows the whole output of a finished command", () => {
    items = { [ROOT]: [ui(command("c1", { aggregatedOutput: "line 1\nline 2\n" }), { stream: "line 1\n" })] };
    const el = body(show().container);
    expect(el.tagName).toBe("PRE");
    expect(el.textContent).toBe("line 1\nline 2\n");
  });

  it("shows what was streamed when a finished command carries no output of its own", () => {
    items = { [ROOT]: [ui(command("c1", { aggregatedOutput: null }), { stream: "streamed only" })] };
    expect(body(show().container).textContent).toBe("streamed only");
  });

  it("shows the output so far while a command runs", () => {
    items = { [ROOT]: [running(command("c1", { status: "inProgress", exitCode: null, aggregatedOutput: "stale" }), 3, "Compiling…")] };
    expect(body(show().container).textContent).toBe("Compiling…");
  });

  it("says so when a command printed nothing", () => {
    items = { [ROOT]: [ui(command("c1", { aggregatedOutput: "" }))] };
    const el = body(show().container);
    expect(el.textContent).toBe("No output.");
    expect(el.classList.contains("muted")).toBe(true);
  });

  it("shows why a tool call failed before what it was given", () => {
    items = { [ROOT]: [ui(tool("t1", { status: "failed", error: { message: "HTTP 401: hết hạn đăng nhập" }, arguments: { limit: 5 } }))] };
    expect(body(show().container).textContent).toBe('HTTP 401: hết hạn đăng nhập\n\n{\n  "limit": 5\n}');
  });

  it("shows the arguments of a tool call, indented", () => {
    items = { [ROOT]: [ui(tool("t1", { arguments: { query: "lỗi đăng nhập", limit: 5 } }))] };
    expect(body(show().container).textContent).toBe('{\n  "query": "lỗi đăng nhập",\n  "limit": 5\n}');
  });
});

describe("tool calls", () => {
  it("names the server and the tool, not in monospace", () => {
    items = { [ROOT]: [ui(tool("t1"), { took: 2 })] };
    const { container } = show();
    expect(rows(container)).toEqual([["github.search_issues", "2s"]]);
    expect(container.querySelector(".label")!.classList.contains("mono")).toBe(false);
    expect(container.querySelector('.task [data-icon="tool"]')).not.toBeNull();
  });

  it("is running while in progress and failed when the call failed", () => {
    items = {
      [ROOT]: [running(tool("t1", { tool: "slow", status: "inProgress" }), 7), ui(tool("t2", { tool: "broken", status: "failed" }))],
    };
    const { container } = show();
    expect(groups(container)).toEqual(["Running 1", "Finished 1"]);
    expect(rows(container)).toEqual([
      ["github.slow", "7s"],
      ["github.broken", "Failed"],
    ]);
  });
});

describe("sub-agents", () => {
  const agentRow = (root: ParentNode) => root.querySelector(".task.link") as HTMLElement;

  it("names the agent by its path and its model", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, state: "running", turnStartedAt: NOW - 9000 });
    items = { [ROOT]: [ui(spawned("s1", SUB, { agentPath: "/root/reviewer", model: "gpt-5-mini" }), { ago: 9, took: 0 })] };
    const { container } = show();
    expect(groups(container)).toEqual(["Running 1"]);
    expect(rows(container)).toEqual([["Sub-agent /root/reviewer · gpt-5-mini", "9s"]]);
    expect(container.querySelector('.task [data-icon="agent"]')).not.toBeNull();
  });

  it("falls back to the agent's nickname and role, then to the end of its id", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, nickname: "Ada", role: "reviewer" });
    items = { [ROOT]: [ui(spawned("s1", SUB), { ago: 20 }), ui(spawned("s2", "thread-never-seen-abcdef"), { ago: 10 })] };
    expect(rows(show().container).map((r) => r[0])).toEqual(["Sub-agent abcdef", "Sub-agent Ada [reviewer]"]);
  });

  it("is running while the agent runs or waits for an approval", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, state: "waiting", turnStartedAt: NOW - 3000 });
    items = { [ROOT]: [ui(spawned("s1", SUB, { agentPath: "/root/a" }), { ago: 3, took: 0 })] };
    expect(groups(show().container)).toEqual(["Running 1"]);
  });

  it("is failed when the agent ended in an error", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, state: "error", lastTurnMs: 4000 });
    items = { [ROOT]: [ui(spawned("s1", SUB, { agentPath: "/root/a" }))] };
    expect(rows(show().container)).toEqual([["Sub-agent /root/a", "Failed"]]);
  });

  it("is finished for an agent that is done, idle, closed, unloaded or unknown", () => {
    for (const [i, state] of (["done", "idle", "closed", "notLoaded"] as const).entries()) {
      threads[`sub-${i}`] = meta(`sub-${i}`, { parentId: ROOT, state });
    }
    items = { [ROOT]: [0, 1, 2, 3].map((i) => ui(spawned(`s${i}`, `sub-${i}`, { agentPath: `/root/${i}` }))).concat(ui(spawned("s9", "sub-unknown", { agentPath: "/root/9" }))) };
    const { container } = show();
    expect(groups(container)).toEqual(["Finished 5"]);
    expect(container.querySelector(".badge")).toBeNull();
  });

  it("shows how long the agent's last turn took once it is done", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, state: "done", lastTurnMs: 75_000 });
    items = { [ROOT]: [ui(spawned("s1", SUB, { agentPath: "/root/a" }), { ago: 300, took: 0 })] };
    expect(rows(show().container)).toEqual([["Sub-agent /root/a", "1m 15s"]]);
  });

  it("shows no time for a finished agent whose turn was never timed, rather than a running clock", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, state: "done", lastTurnMs: null });
    items = { [ROOT]: [ui(spawned("s1", SUB, { agentPath: "/root/a" }), { ago: 300, took: 0 })] };
    expect(rows(show().container)).toEqual([["Sub-agent /root/a"]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows no time for an agent read from history, whose start is unknown", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, state: "done", lastTurnMs: 75_000 });
    items = { [ROOT]: [{ item: spawned("s1", SUB, { agentPath: "/root/a" }), stream: "", done: true, startedAt: 0, completedAt: null }] };
    expect(rows(show().container)).toEqual([["Sub-agent /root/a"]]);
  });

  it("opens the agent on a click, and has nothing to unfold", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, state: "done" });
    items = { [ROOT]: [ui(spawned("s1", SUB, { agentPath: "/root/a" }))] };
    const { container } = show();
    const row = agentRow(container);
    expect(row.tagName).toBe("DIV");
    expect(row.getAttribute("title")).toBe("Watch this agent");
    expect(container.querySelector(".act-body")).toBeNull();
    fireEvent.click(row);
    expect(onSelectAgent.mock.calls).toEqual([[SUB]]);
  });

  it("does not call back for a click on a command", () => {
    items = { [ROOT]: [ui(command("c1"))] };
    fireEvent.click(show().container.querySelector(".task summary")!);
    expect(onSelectAgent).not.toHaveBeenCalled();
  });
});

describe("who ran it", () => {
  it("names nobody for the main thread and the sub-agent for what it ran", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, path: "/root/reviewer", state: "done" });
    items = {
      [ROOT]: [ui(command("c1", { command: "git status" }), { ago: 30 })],
      [SUB]: [ui(command("c2", { command: "pnpm test" }), { ago: 20 }), ui(tool("t1"), { ago: 10 })],
    };
    expect(rows(show().container)).toEqual([
      ["github.search_issues", "/root/reviewer", "5s"],
      ["pnpm test", "/root/reviewer", "5s"],
      ["git status", "5s"],
    ]);
  });

  it("includes what an agent's own sub-agent ran", () => {
    threads[SUB] = meta(SUB, { parentId: ROOT, path: "/root/a" });
    threads.deep = meta("deep", { parentId: SUB, path: "/root/a/b" });
    items = { deep: [ui(command("c1", { command: "make" }))] };
    expect(rows(show().container)).toEqual([["make", "/root/a/b", "5s"]]);
  });

  it("leaves out the threads of another session", () => {
    threads.other = meta("other");
    threads["other-sub"] = meta("other-sub", { parentId: "other" });
    items = { [ROOT]: [ui(command("c1", { command: "mine" }))], other: [ui(command("c2", { command: "theirs" }))], "other-sub": [ui(command("c3", { command: "theirs too" }))] };
    expect(rows(show().container).map((r) => r[0])).toEqual(["mine"]);
  });

  it("shows the tasks of the session it is switched to", () => {
    threads.other = meta("other");
    items = { [ROOT]: [ui(command("c1", { command: "mine" }))], other: [ui(command("c2", { command: "theirs" }))] };
    const { container, rerender } = show();
    rerender(<TasksPane rootId="other" onSelectAgent={onSelectAgent} />);
    expect(rows(container).map((r) => r[0])).toEqual(["theirs"]);
  });
});

describe("order", () => {
  it("puts what is running first, the most recently started at the top", () => {
    items = {
      [ROOT]: [
        running(command("c1", { command: "old", status: "inProgress" }), 90),
        ui(command("c2", { command: "done" }), { ago: 5, took: 1 }),
        running(command("c3", { command: "new", status: "inProgress" }), 4),
        running(tool("t1", { status: "inProgress" }), 30),
      ],
    };
    const { container } = show();
    expect(groups(container)).toEqual(["Running 3", "Finished 1"]);
    expect(rows(container)).toEqual([
      ["new", "4s"],
      ["github.search_issues", "30s"],
      ["old", "1m 30s"],
      ["done", "1s"],
    ]);
  });

  it("puts what finished last at the top of Finished", () => {
    items = {
      [ROOT]: [
        ui(command("c1", { command: "started first, ended last" }), { ago: 100, took: 95 }),
        ui(command("c2", { command: "quick" }), { ago: 50, took: 1 }),
        ui(command("c3", { command: "latest" }), { ago: 3, took: 1 }),
      ],
    };
    expect(rows(show().container).map((r) => r[0])).toEqual(["latest", "started first, ended last", "quick"]);
  });

  it("places a finished task without a known end by when it started", () => {
    items = {
      [ROOT]: [ui(command("c1", { command: "ended 40s ago" }), { ago: 60, took: 20 }), ui(command("c2", { command: "started 30s ago" }), { ago: 30, took: null })],
    };
    expect(rows(show().container).map((r) => r[0])).toEqual(["started 30s ago", "ended 40s ago"]);
  });

  // Two calls a provider gave one id are two entries of the store, each with its own key.
  it("lists two commands that share an id, each with what it printed", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    items = {
      [ROOT]: [
        { ...ui(command("call-0", { command: "ls", aggregatedOutput: "a.txt" }), { ago: 50, took: 1 }), key: "turn-1:call-0", turnId: "turn-1" },
        { ...ui(command("call-0", { command: "pwd", aggregatedOutput: "/work/app" }), { ago: 20, took: 1 }), key: "turn-1:call-0#2", turnId: "turn-1" },
        { ...running(command("call-0", { command: "date", status: "inProgress" }), 3), key: "turn-2:call-0", turnId: "turn-2" },
      ],
    };
    const { container } = show();
    expect(groups(container)).toEqual(["Running 1", "Finished 2"]);
    expect(rows(container).map((r) => r[0])).toEqual(["date", "pwd", "ls"]);
    expect(Array.from(container.querySelectorAll("details.task pre.act-body")).map((p) => p.textContent)).toEqual(["/work/app", "a.txt"]);
    // React reports two children with one key through console.error.
    expect(errors.mock.calls).toEqual([]);
    errors.mockRestore();
  });

  it("moves a task from Running to Finished when it completes", () => {
    items = { [ROOT]: [running(command("c1", { status: "inProgress", exitCode: null }), 10)] };
    const { container, rerender } = show();
    expect(groups(container)).toEqual(["Running 1"]);
    items = { [ROOT]: [ui(command("c1", { aggregatedOutput: "done" }), { ago: 10, took: 10 })] };
    rerender(<TasksPane rootId={ROOT} onSelectAgent={onSelectAgent} />);
    expect(groups(container)).toEqual(["Finished 1"]);
    expect(rows(container)).toEqual([["ls", "10s"]]);
  });
});
