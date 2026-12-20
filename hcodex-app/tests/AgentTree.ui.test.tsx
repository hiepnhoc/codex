// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onAnyNotification: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));
// The tree reads the store through one hook; the tests hand it the threads directly and keep
// the ordering (`agentRows`) and the naming (`agentLabel`) of the store real.
vi.mock("../src/lib/store", async () => ({
  ...(await vi.importActual<typeof import("../src/lib/store")>("../src/lib/store")),
  useAgentRows: vi.fn(),
}));

import { act, fireEvent, render } from "./dom";
import { AgentTree } from "../src/components/AgentTree";
import { agentRows, useAgentRows, type AgentState, type ThreadMeta } from "../src/lib/store";

const NOW = Date.UTC(2026, 11, 19, 3, 0, 0);
const ROOT = "thread-root";

let threads: Record<string, ThreadMeta>;

function meta(id: string, over: Partial<ThreadMeta> = {}): ThreadMeta {
  return {
    id,
    parentId: null,
    title: "",
    cwd: "/work/app",
    provider: "local-proxy",
    model: null,
    role: null,
    nickname: null,
    path: null,
    state: "idle",
    turnStartedAt: null,
    turnId: null,
    lastTurnMs: null,
    activity: "",
    known: true,
    historyLoaded: true,
    ...over,
  };
}

/** A sub-agent of the main thread, named by its path. */
function sub(name: string, over: Partial<ThreadMeta> = {}) {
  threads[name] = meta(name, { parentId: ROOT, path: `/root/${name}`, ...over });
}

const onSelect = vi.fn<(threadId: string) => void>();

function show(props: { rootId?: string | null; viewId?: string | null } = {}) {
  return render(<AgentTree rootId={props.rootId === undefined ? ROOT : props.rootId} viewId={props.viewId ?? null} onSelect={onSelect} />);
}

const names = (root: ParentNode) => Array.from(root.querySelectorAll(".agent-name")).map((n) => n.textContent);
const details = (root: ParentNode) => Array.from(root.querySelectorAll(".agent-detail")).map((n) => n.textContent);
const summary = (root: ParentNode) => root.querySelector(".agents-summary")!.textContent;
const rowOf = (root: ParentNode, name: string) => Array.from(root.querySelectorAll<HTMLElement>(".agent-row")).find((r) => r.querySelector(".agent-name")!.textContent === name)!;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  threads = { [ROOT]: meta(ROOT) };
  vi.mocked(useAgentRows).mockImplementation((rootId) => agentRows(threads, rootId));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("when there is no tree to show", () => {
  it("renders nothing without a session", () => {
    sub("a");
    expect(show({ rootId: null }).container.innerHTML).toBe("");
  });

  it("renders nothing for a session without sub-agents", () => {
    expect(show().container.innerHTML).toBe("");
  });

  it("renders nothing for a session the store does not know", () => {
    sub("a");
    expect(show({ rootId: "unknown" }).container.innerHTML).toBe("");
  });

  it("appears when the first sub-agent does", () => {
    const { container, rerender } = show();
    expect(container.querySelector(".agents")).toBeNull();
    sub("a", { state: "running" });
    rerender(<AgentTree rootId={ROOT} viewId={null} onSelect={onSelect} />);
    expect(names(container)).toEqual(["Main", "/root/a"]);
  });
});

describe("title line", () => {
  it("counts the sub-agents, not the main thread", () => {
    sub("a");
    sub("b");
    sub("c");
    expect(show().container.querySelector(".agents-title")!.textContent).toContain("Agents (3)");
  });

  it("counts a nested sub-agent too", () => {
    sub("a");
    threads.deep = meta("deep", { parentId: "a", path: "/root/a/deep" });
    expect(show().container.querySelector(".agents-title")!.textContent).toContain("Agents (2)");
  });

  it("sums up how many run, are done and failed", () => {
    sub("a", { state: "running" });
    sub("b", { state: "waiting" });
    sub("c", { state: "done" });
    sub("d", { state: "error" });
    expect(summary(show().container)).toBe("2 running · 1 done · 1 failed");
  });

  it("leaves out the counts that are zero", () => {
    sub("a", { state: "running" });
    expect(summary(show().container)).toBe("1 running");
  });

  it("counts idle, closed and unloaded agents as done", () => {
    sub("a", { state: "idle" });
    sub("b", { state: "closed" });
    sub("c", { state: "notLoaded" });
    sub("d", { state: "done" });
    expect(summary(show().container)).toBe("4 done");
  });

  it("does not count the main thread's own state", () => {
    threads[ROOT] = meta(ROOT, { state: "running", turnStartedAt: NOW - 1000 });
    sub("a", { state: "error" });
    expect(summary(show().container)).toBe("1 failed");
  });
});

describe("rows", () => {
  it("lists the main thread first, then agents that wait, run, failed, finished and closed", () => {
    sub("e-closed", { state: "closed" });
    sub("d-done", { state: "done" });
    sub("c-error", { state: "error" });
    sub("b-running", { state: "running" });
    sub("a-waiting", { state: "waiting" });
    expect(names(show().container)).toEqual(["Main", "/root/a-waiting", "/root/b-running", "/root/c-error", "/root/d-done", "/root/e-closed"]);
  });

  it("names an agent by its path, else by nickname and role, else by the end of its id", () => {
    threads["agent-1"] = meta("agent-1", { parentId: ROOT, path: "/root/planner", nickname: "Ada", role: "planner" });
    threads["agent-2"] = meta("agent-2", { parentId: ROOT, nickname: "Bình", role: "người duyệt" });
    threads["agent-3"] = meta("agent-3", { parentId: ROOT, role: "tester" });
    threads["agent-4-abcdef"] = meta("agent-4-abcdef", { parentId: ROOT });
    expect(names(show().container)).toEqual(["Main", "/root/planner", "Bình [người duyệt]", "tester", "agent abcdef"]);
  });

  it("indents each level of the tree by 14 pixels", () => {
    sub("a");
    threads.deep = meta("deep", { parentId: "a", path: "/root/a/deep" });
    const { container } = show();
    expect(names(container)).toEqual(["Main", "/root/a", "/root/a/deep"]);
    expect(Array.from(container.querySelectorAll<HTMLElement>(".agent-row")).map((r) => r.style.paddingLeft)).toEqual(["8px", "22px", "36px"]);
  });

  it("colours the dot by the agent's state", () => {
    const states: AgentState[] = ["running", "waiting", "idle", "done", "error", "closed", "notLoaded"];
    for (const state of states) sub(state, { state });
    const { container } = show();
    for (const state of states) {
      expect(rowOf(container, `/root/${state}`).querySelector(".dot")!.className, state).toBe(`dot agent-${state}`);
    }
  });

  it("says the state in words, with an unloaded agent as done", () => {
    const states: AgentState[] = ["waiting", "running", "error", "done", "idle", "notLoaded", "closed"];
    for (const [i, state] of states.entries()) sub(`${i}`, { state });
    // Rows are ordered by state, then by id; the three finished states keep the order above.
    expect(details(show().container)).toEqual(["idle", "needs approval", "running", "error", "done", "idle", "done", "closed"]);
  });

  it("adds the model, and how long the running turn has taken", () => {
    threads[ROOT] = meta(ROOT, { state: "running", model: "gpt-5", turnStartedAt: NOW - 134_000 });
    sub("a", { state: "running", model: "gpt-5-mini", turnStartedAt: NOW - 12_000 });
    expect(details(show().container)).toEqual(["running · gpt-5 · 2m 14s", "running · gpt-5-mini · 12s"]);
  });

  it("shows how long the last turn took once the agent stopped", () => {
    sub("a", { state: "done", model: "gpt-5-mini", lastTurnMs: 61_000 });
    sub("b", { state: "error", lastTurnMs: 0 });
    expect(details(show().container)).toEqual(["idle", "error · 0s", "done · gpt-5-mini · 1m 01s"]);
  });

  it("shows what a sub-agent is doing under its name, and as tooltip", () => {
    sub("a", { state: "running", activity: "$ pnpm test" });
    const row = rowOf(show().container, "/root/a");
    expect(row.querySelector(".agent-activity")!.textContent).toBe("$ pnpm test");
    expect(row.getAttribute("title")).toBe("$ pnpm test");
  });

  it("keeps the main thread's activity to its tooltip", () => {
    threads[ROOT] = meta(ROOT, { activity: "Đã sửa xong lỗi đăng nhập." });
    sub("a");
    const { container } = show();
    const main = rowOf(container, "Main");
    expect(main.getAttribute("title")).toBe("Đã sửa xong lỗi đăng nhập.");
    expect(main.querySelector(".agent-activity")).toBeNull();
    // A sub-agent that did nothing yet has no activity line either.
    expect(container.querySelector(".agent-activity")).toBeNull();
  });
});

describe("selection", () => {
  const selected = (root: ParentNode) => Array.from(root.querySelectorAll(".agent-row.selected")).map((r) => r.querySelector(".agent-name")!.textContent);

  it("marks the main thread while no sub-agent is being watched", () => {
    sub("a");
    expect(selected(show().container)).toEqual(["Main"]);
  });

  it("marks the sub-agent being watched, and only it", () => {
    sub("a");
    sub("b");
    expect(selected(show({ viewId: "b" }).container)).toEqual(["/root/b"]);
  });

  it("marks nothing when the watched thread is not in the tree", () => {
    sub("a");
    expect(selected(show({ viewId: "gone" }).container)).toEqual([]);
  });

  it("selects the thread whose row is clicked, the main thread included", () => {
    sub("a");
    sub("b");
    const { container } = show();
    fireEvent.click(rowOf(container, "/root/b"));
    fireEvent.click(rowOf(container, "Main"));
    expect(onSelect.mock.calls).toEqual([["b"], [ROOT]]);
  });

  it("selects the agent when its activity line is clicked", () => {
    sub("a", { activity: "$ ls" });
    fireEvent.click(show().container.querySelector(".agent-activity")!);
    expect(onSelect.mock.calls).toEqual([["a"]]);
  });
});

describe("folding", () => {
  const caret = (root: ParentNode) => root.querySelector(".agents-title .caret")!;

  it("starts open", () => {
    sub("a");
    const { container } = show();
    expect(caret(container).classList.contains("open")).toBe(true);
    expect(container.querySelectorAll(".agent-row")).toHaveLength(2);
  });

  it("hides the rows on a click on the title and keeps the summary", () => {
    sub("a", { state: "running" });
    const { container } = show();
    fireEvent.click(container.querySelector(".agents-title")!);
    expect(container.querySelectorAll(".agent-row")).toHaveLength(0);
    expect(caret(container).classList.contains("open")).toBe(false);
    expect(summary(container)).toBe("1 running");
  });

  it("shows the rows again on the next click", () => {
    sub("a");
    const { container } = show();
    const title = container.querySelector(".agents-title")!;
    fireEvent.click(title);
    fireEvent.click(title);
    expect(names(container)).toEqual(["Main", "/root/a"]);
  });

  it("does not select anything when the title is clicked", () => {
    sub("a");
    fireEvent.click(show().container.querySelector(".agents-title")!);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("clock", () => {
  it("counts a running agent's time up every second", () => {
    sub("a", { state: "running", turnStartedAt: NOW - 58_000 });
    const { container } = show();
    expect(details(container)[1]).toBe("running · 58s");
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(details(container)[1]).toBe("running · 1m 00s");
  });

  it("ticks for an agent that waits for an approval", () => {
    sub("a", { state: "waiting", turnStartedAt: NOW - 5000 });
    const { container } = show();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(details(container)[1]).toBe("needs approval · 6s");
  });

  it("ticks while only the main thread runs", () => {
    threads[ROOT] = meta(ROOT, { state: "running", turnStartedAt: NOW });
    sub("a", { state: "done" });
    const { container } = show();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(details(container)[0]).toBe("running · 3s");
  });

  it("runs no clock when no agent is active", () => {
    sub("a", { state: "done", lastTurnMs: 1000 });
    show();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops the clock when the tree goes away", () => {
    sub("a", { state: "running", turnStartedAt: NOW });
    const { unmount } = show();
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
