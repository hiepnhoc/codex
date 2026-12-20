// @vitest-environment jsdom
/**
 * The store as the app uses it: server notifications in, hook values out, and the requests its
 * actions send. The pure functions of the same module are in store.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn() } }));

import { flush, renderHook } from "./dom";
import type { Thread } from "../src/protocol/v2/Thread";
import type { ThreadItem } from "../src/protocol/v2/ThreadItem";
import type { Turn } from "../src/protocol/v2/Turn";

type Store = typeof import("../src/lib/store");
type Reply = unknown | ((params: Record<string, unknown>) => unknown);

let store: Store;
let request: Mock<(method: string, params: Record<string, unknown>) => Promise<unknown>>;
/** What the server answers, per method; a method without an entry fails like an unknown thread. */
let replies: Record<string, Reply>;
let emit: (method: string, params: unknown) => void;
let ask: (method: string, params: unknown, id: number | string) => Promise<unknown>;

/** The value a hook has right now. Unmounted at once, so later store changes need no `act`. */
function read<T>(hook: () => T): T {
  const h = renderHook(hook);
  const value = h.result.current;
  h.unmount();
  return value;
}

const thread = (id: string, over: Partial<Thread> = {}): Thread =>
  ({
    id,
    parentThreadId: null,
    preview: `preview of ${id}`,
    name: null,
    modelProvider: "hibox",
    model: "model-a",
    status: { type: "idle" },
    cwd: "/work/app",
    agentNickname: null,
    agentRole: null,
    turns: [],
    ...over,
  }) as unknown as Thread;

const message = (id: string, text: string, over: Record<string, unknown> = {}) => ({ type: "agentMessage", id, text, ...over }) as unknown as ThreadItem;
const command = (id: string, line: string, over: Record<string, unknown> = {}) => ({ type: "commandExecution", id, command: line, ...over }) as unknown as ThreadItem;
const subAgent = (id: string, agentThreadId: string, kind: string, over: Record<string, unknown> = {}) =>
  ({ type: "subAgentActivity", id, agentThreadId, agentPath: `/root/${agentThreadId}`, kind, model: null, ...over }) as unknown as ThreadItem;
const turn = (id: string, items: ThreadItem[], over: Partial<Turn> = {}) => ({ id, items, status: "completed", error: null, durationMs: null, ...over }) as unknown as Turn;

const calls = (method: string) => request.mock.calls.filter(([m]) => m === method).map(([, params]) => params);

beforeEach(async () => {
  vi.resetModules();
  const { rpc } = await import("../src/lib/rpc");
  const notifications: Record<string, (params: unknown, method: string) => void> = {};
  const serverRequests: Record<string, (params: unknown, id: number | string) => unknown> = {};
  vi.mocked(rpc.onNotification).mockImplementation((method, cb) => {
    notifications[method] = cb;
    return () => true;
  });
  vi.mocked(rpc.onServerRequest).mockImplementation((method, handler) => {
    serverRequests[method] = handler;
  });
  replies = {};
  request = vi.mocked(rpc.request) as unknown as typeof request;
  request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (!(method in replies)) throw new Error(`${method}: not found`);
    const reply = replies[method];
    return typeof reply === "function" ? reply(params) : reply;
  });
  emit = (method, params) => notifications[method](params, method);
  ask = async (method, params, id) => serverRequests[method](params, id);
  store = await import("../src/lib/store");
  store.wireStore();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("wireStore", () => {
  it("subscribes once, however often it is called", async () => {
    const { rpc } = await import("../src/lib/rpc");
    const before = vi.mocked(rpc.onNotification).mock.calls.length;
    store.wireStore();
    store.wireStore();
    expect(vi.mocked(rpc.onNotification).mock.calls.length).toBe(before);
    expect(before).toBeGreaterThan(0);
  });

  it("handles both kinds of approval request", async () => {
    const { rpc } = await import("../src/lib/rpc");
    expect(vi.mocked(rpc.onServerRequest).mock.calls.map(([m]) => m).sort()).toEqual([
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
    ]);
  });
});

describe("threads", () => {
  it("are empty before anything happened", () => {
    expect(read(() => store.useThreads())).toEqual({});
    expect(read(() => store.useThread("t1"))).toBeNull();
    expect(read(() => store.useThread(null))).toBeNull();
  });

  it("appear with their metadata on thread/started", () => {
    emit("thread/started", { thread: thread("t1", { name: "Sửa lỗi đăng nhập", agentRole: "worker", agentNickname: "Lan" }) });
    expect(read(() => store.useThread("t1"))).toMatchObject({
      id: "t1",
      parentId: null,
      title: "Sửa lỗi đăng nhập",
      cwd: "/work/app",
      provider: "hibox",
      model: "model-a",
      role: "worker",
      nickname: "Lan",
      state: "idle",
      known: true,
      historyLoaded: false,
    });
  });

  it("keep the model they had when the server later reports none", () => {
    emit("thread/started", { thread: thread("t1") });
    emit("thread/started", { thread: thread("t1", { model: null }) });
    expect(read(() => store.useThread("t1"))?.model).toBe("model-a");
  });

  it("seen first in an event are registered at once and looked up once", async () => {
    replies["thread/read"] = { thread: thread("t9", { name: "Found later", modelProvider: "openrouter" }) };
    emit("thread/status/changed", { threadId: "t9", status: { type: "active", activeFlags: [] } });
    emit("item/started", { threadId: "t9", item: message("m1", "hi") });

    expect(read(() => store.useThread("t9"))).toMatchObject({ known: false, state: "running", title: "" });
    await flush();
    expect(calls("thread/read")).toEqual([{ threadId: "t9" }]);
    expect(read(() => store.useThread("t9"))).toMatchObject({ known: true, title: "Found later", provider: "openrouter" });
  });

  it("stay as placeholders when the server does not know them, and may be looked up again", async () => {
    emit("item/started", { threadId: "ghost", item: message("m1", "hi") });
    await flush();
    expect(read(() => store.useThread("ghost"))).toMatchObject({ known: false });
    emit("item/completed", { threadId: "ghost", item: message("m1", "hi") });
    await flush();
    expect(calls("thread/read")).toHaveLength(2);
  });

  it("show waiting when an active thread raised a flag, running otherwise", () => {
    emit("thread/started", { thread: thread("t1") });
    emit("thread/status/changed", { threadId: "t1", status: { type: "active", activeFlags: ["waitingOnApproval"] } });
    expect(read(() => store.useThread("t1"))?.state).toBe("waiting");
    emit("thread/status/changed", { threadId: "t1", status: { type: "active", activeFlags: [] } });
    expect(read(() => store.useThread("t1"))?.state).toBe("running");
    emit("thread/status/changed", { threadId: "t1", status: { type: "systemError" } });
    expect(read(() => store.useThread("t1"))?.state).toBe("error");
  });

  it("are closed by thread/closed, which also ends their running turn", () => {
    emit("thread/started", { thread: thread("t1") });
    emit("turn/started", { threadId: "t1", turn: { id: "turn-1" } });
    emit("thread/closed", { threadId: "t1" });
    expect(read(() => store.useThread("t1"))).toMatchObject({ state: "closed", turnStartedAt: null });
  });

  it("are not created by a thread/closed for a thread never seen", () => {
    emit("thread/closed", { threadId: "nobody" });
    expect(read(() => store.useThreads())).toEqual({});
  });
});

describe("turns", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-19T03:00:00Z"));
    emit("thread/started", { thread: thread("t1") });
  });

  it("start the clock and remember the turn id", () => {
    emit("turn/started", { threadId: "t1", turn: { id: "turn-1" } });
    expect(read(() => store.useThread("t1"))).toMatchObject({ state: "running", turnId: "turn-1", turnStartedAt: Date.parse("2026-12-19T03:00:00Z") });
  });

  it("end idle, with the duration the server measured", () => {
    emit("turn/started", { threadId: "t1", turn: { id: "turn-1" } });
    vi.setSystemTime(new Date("2026-12-19T03:00:09Z"));
    emit("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "completed", durationMs: 8200, error: null } });
    expect(read(() => store.useThread("t1"))).toMatchObject({ state: "idle", lastTurnMs: 8200, turnStartedAt: null });
  });

  it("end with the duration measured here when the server gave none", () => {
    emit("turn/started", { threadId: "t1", turn: { id: "turn-1" } });
    vi.setSystemTime(new Date("2026-12-19T03:00:09Z"));
    emit("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "completed", durationMs: null, error: null } });
    expect(read(() => store.useThread("t1"))?.lastTurnMs).toBe(9000);
  });

  it("have no duration when neither side saw the start", () => {
    emit("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "completed", durationMs: null, error: null } });
    expect(read(() => store.useThread("t1"))?.lastTurnMs).toBeNull();
  });

  it("that fail leave the thread in error, with the provider's message", () => {
    emit("turn/started", { threadId: "t1", turn: { id: "turn-1" } });
    emit("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "failed", durationMs: 10, error: { message: "429: hết hạn mức" } } });
    expect(read(() => store.useThread("t1"))?.state).toBe("error");
    expect(read(() => store.useError("t1"))).toBe("429: hết hạn mức");
  });

  it("that fail without a reason still say so", () => {
    emit("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "failed", durationMs: 10, error: null } });
    expect(read(() => store.useError("t1"))).toBe("turn failed");
  });

  it("clear the previous error when the next one starts, and only this thread's", () => {
    emit("thread/started", { thread: thread("t2") });
    emit("turn/completed", { threadId: "t1", turn: { id: "a", status: "failed", durationMs: 1, error: { message: "first" } } });
    emit("turn/completed", { threadId: "t2", turn: { id: "b", status: "failed", durationMs: 1, error: { message: "second" } } });
    emit("turn/started", { threadId: "t1", turn: { id: "c" } });
    expect(read(() => store.useError("t1"))).toBe("");
    expect(read(() => store.useError("t2"))).toBe("second");
    expect(read(() => store.useError(null))).toBe("");
  });

  it("of a sub-agent end as done, not idle", () => {
    emit("thread/started", { thread: thread("child", { parentThreadId: "t1" }) });
    emit("turn/started", { threadId: "child", turn: { id: "turn-c" } });
    emit("turn/completed", { threadId: "child", turn: { id: "turn-c", status: "completed", durationMs: 5, error: null } });
    expect(read(() => store.useThread("child"))?.state).toBe("done");
  });

  it("publish the agent's plan, the diff and the context in use, per thread", () => {
    const steps = [
      { step: "Đọc mã", status: "completed" },
      { step: "Viết test", status: "inProgress" },
    ];
    emit("turn/plan/updated", { threadId: "t1", turnId: "turn-1", explanation: "two steps", plan: steps });
    emit("turn/diff/updated", { threadId: "t1", turnId: "turn-1", diff: "diff --git a/x b/x\n" });
    emit("thread/tokenUsage/updated", { threadId: "t1", tokenUsage: { last: { totalTokens: 12345 }, modelContextWindow: 200000 } });

    expect(read(() => store.usePlan("t1"))).toEqual({ turnId: "turn-1", explanation: "two steps", steps });
    expect(read(() => store.useDiff("t1"))).toBe("diff --git a/x b/x\n");
    expect(read(() => store.useUsage("t1"))).toEqual({ used: 12345, window: 200000 });

    expect(read(() => store.usePlan("other"))).toBeNull();
    expect(read(() => store.useDiff("other"))).toBeNull();
    expect(read(() => store.useUsage("other"))).toBeNull();
    expect(read(() => store.usePlan(null))).toBeNull();
    expect(read(() => store.useDiff(null))).toBeNull();
    expect(read(() => store.useUsage(null))).toBeNull();
  });

  it("treat an empty diff as no diff", () => {
    emit("turn/diff/updated", { threadId: "t1", turnId: "turn-1", diff: "diff --git a/x b/x\n" });
    emit("turn/diff/updated", { threadId: "t1", turnId: "turn-1", diff: "" });
    expect(read(() => store.useDiff("t1"))).toBeNull();
  });

  it("keep the context window unknown when the provider does not report it", () => {
    emit("thread/tokenUsage/updated", { threadId: "t1", tokenUsage: { last: { totalTokens: 10 }, modelContextWindow: null } });
    expect(read(() => store.useUsage("t1"))).toEqual({ used: 10, window: null });
  });
});

describe("items", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    emit("thread/started", { thread: thread("t1") });
  });

  it("are empty for a thread with none, and the same empty list each time", () => {
    const first = read(() => store.useItems("t1"));
    expect(first).toEqual([]);
    expect(read(() => store.useItems("other"))).toBe(first);
    expect(read(() => store.useItems(null))).toBe(first);
  });

  it("are added running, then marked done in place when they complete", () => {
    emit("item/started", { threadId: "t1", item: command("c1", "/bin/zsh -lc 'pnpm test'") });
    expect(read(() => store.useItems("t1"))).toMatchObject([{ done: false, stream: "", startedAt: 1_000_000, completedAt: null }]);

    vi.setSystemTime(1_004_000);
    emit("item/completed", { threadId: "t1", item: command("c1", "/bin/zsh -lc 'pnpm test'", { exitCode: 0 }) });
    const items = read(() => store.useItems("t1"));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ done: true, startedAt: 1_000_000, completedAt: 1_004_000 });
    expect((items[0].item as { exitCode?: number }).exitCode).toBe(0);
  });

  it("take the server's own times when it gives them", () => {
    emit("item/started", { threadId: "t1", item: message("m1", "", { startedAtMs: 500 }) });
    emit("item/completed", { threadId: "t1", item: message("m1", "done", { startedAtMs: 500, completedAtMs: 900 }) });
    expect(read(() => store.useItems("t1"))[0]).toMatchObject({ startedAt: 500, completedAt: 900 });
  });

  it("that arrive already completed are added done", () => {
    emit("item/completed", { threadId: "t1", item: message("m1", "one shot") });
    expect(read(() => store.useItems("t1"))).toMatchObject([{ done: true, completedAt: 1_000_000 }]);
  });

  it("stay done, with their first completion time, if a late start event repeats them", () => {
    emit("item/completed", { threadId: "t1", item: message("m1", "text") });
    vi.setSystemTime(2_000_000);
    emit("item/started", { threadId: "t1", item: message("m1", "text") });
    emit("item/completed", { threadId: "t1", item: message("m1", "text") });
    expect(read(() => store.useItems("t1"))).toMatchObject([{ done: true, completedAt: 1_000_000 }]);
  });

  it("keep the order they started in", () => {
    emit("item/started", { threadId: "t1", item: message("m1", "") });
    emit("item/started", { threadId: "t1", item: command("c1", "ls") });
    emit("item/completed", { threadId: "t1", item: message("m1", "first") });
    expect(read(() => store.useItems("t1")).map((x) => x.item.id)).toEqual(["m1", "c1"]);
  });

  it("collect streamed text, for an answer and for a command's output alike", () => {
    emit("item/started", { threadId: "t1", item: message("m1", "") });
    emit("item/started", { threadId: "t1", item: command("c1", "ls") });
    emit("item/agentMessage/delta", { threadId: "t1", itemId: "m1", delta: "Xin " });
    emit("item/agentMessage/delta", { threadId: "t1", itemId: "m1", delta: "chào" });
    emit("item/commandExecution/outputDelta", { threadId: "t1", itemId: "c1", delta: "a.txt\n" });
    const [m, c] = read(() => store.useItems("t1"));
    expect(m.stream).toBe("Xin chào");
    expect(c.stream).toBe("a.txt\n");
  });

  it("keep the streamed text when the item completes", () => {
    emit("item/started", { threadId: "t1", item: command("c1", "ls") });
    emit("item/commandExecution/outputDelta", { threadId: "t1", itemId: "c1", delta: "a.txt\n" });
    emit("item/completed", { threadId: "t1", item: command("c1", "ls") });
    expect(read(() => store.useItems("t1"))[0].stream).toBe("a.txt\n");
  });

  it("drop streamed text for an item or a thread that is not there", () => {
    emit("item/agentMessage/delta", { threadId: "t1", itemId: "missing", delta: "x" });
    emit("item/agentMessage/delta", { threadId: "nowhere", itemId: "m1", delta: "x" });
    emit("item/started", { threadId: "t1", item: message("m1", "") });
    emit("item/agentMessage/delta", { threadId: "t1", itemId: "other", delta: "x" });
    expect(read(() => store.useItems("t1"))[0].stream).toBe("");
    expect(read(() => store.useAllItems())).not.toHaveProperty("nowhere");
  });

  it("set what the thread is doing: the command as typed, or the first line said", () => {
    emit("item/started", { threadId: "t1", item: command("c1", "/bin/zsh -lc 'pnpm test'") });
    expect(read(() => store.useThread("t1"))?.activity).toBe("$ pnpm test");
    emit("item/completed", { threadId: "t1", item: message("m1", "Xong rồi.\nChi tiết ở dưới.") });
    expect(read(() => store.useThread("t1"))?.activity).toBe("Xong rồi.");
  });

  it("leave the activity alone for an item that has nothing to show yet", () => {
    emit("item/completed", { threadId: "t1", item: command("c1", "ls") });
    emit("item/started", { threadId: "t1", item: message("m1", "") });
    expect(read(() => store.useThread("t1"))?.activity).toBe("$ ls");
  });

  it("are kept per thread, and all of them are visible to session-wide views", () => {
    emit("thread/started", { thread: thread("t2") });
    emit("item/started", { threadId: "t1", item: message("m1", "a") });
    emit("item/started", { threadId: "t2", item: message("m2", "b") });
    const all = read(() => store.useAllItems());
    expect(Object.keys(all).sort()).toEqual(["t1", "t2"]);
    expect(all.t2.map((x) => x.item.id)).toEqual(["m2"]);
  });
});

describe("sub-agents", () => {
  beforeEach(() => {
    emit("thread/started", { thread: thread("main") });
    replies["thread/read"] = (p: Record<string, unknown>) => ({ thread: thread(String(p.threadId), { parentThreadId: "main", agentRole: "reviewer" }) });
  });

  it("are registered under their parent by the parent's activity item, running, with their path", async () => {
    emit("item/started", { threadId: "main", item: subAgent("s1", "kid", "started", { model: "model-b" }) });
    expect(read(() => store.useThread("kid"))).toMatchObject({ parentId: "main", path: "/root/kid", state: "running", model: "model-b", known: false });
    await flush();
    expect(read(() => store.useThread("kid"))).toMatchObject({ known: true, role: "reviewer", path: "/root/kid" });
  });

  it("become done when the parent reports them completed, idle when interrupted", () => {
    emit("item/started", { threadId: "main", item: subAgent("s1", "kid", "started") });
    emit("item/completed", { threadId: "main", item: subAgent("s2", "kid", "completed") });
    expect(read(() => store.useThread("kid"))?.state).toBe("done");
    emit("item/completed", { threadId: "main", item: subAgent("s3", "kid", "interrupted") });
    expect(read(() => store.useThread("kid"))?.state).toBe("idle");
  });

  it("keep the model they were first seen with when a later item names none", () => {
    emit("item/started", { threadId: "main", item: subAgent("s1", "kid", "started", { model: "model-b" }) });
    emit("item/completed", { threadId: "main", item: subAgent("s2", "kid", "completed") });
    expect(read(() => store.useThread("kid"))?.model).toBe("model-b");
  });

  it("are registered for every receiver of a collaboration tool call", () => {
    const call = { type: "collabAgentToolCall", id: "x1", receiverThreadIds: ["a", "b"], model: "model-c" } as unknown as ThreadItem;
    emit("item/started", { threadId: "main", item: call });
    expect(read(() => store.useThread("a"))).toMatchObject({ parentId: "main", model: "model-c" });
    expect(read(() => store.useThread("b"))).toMatchObject({ parentId: "main", model: "model-c" });
  });

  it("form the rows of the agent list, main thread first", () => {
    emit("item/started", { threadId: "main", item: subAgent("s1", "kid", "started") });
    const rows = read(() => store.useAgentRows("main"));
    expect(rows.map((r) => [r.id, r.depth])).toEqual([
      ["main", 0],
      ["kid", 1],
    ]);
    expect(read(() => store.useAgentRows(null))).toEqual([]);
  });

  it("are not asked for twice while the first lookup is on its way", async () => {
    emit("item/started", { threadId: "main", item: subAgent("s1", "kid", "started") });
    emit("item/started", { threadId: "kid", item: message("m1", "working") });
    emit("turn/started", { threadId: "kid", turn: { id: "turn-k" } });
    await flush();
    expect(calls("thread/read")).toEqual([{ threadId: "kid" }]);
  });
});

describe("approvals", () => {
  beforeEach(() => {
    emit("thread/started", { thread: thread("main") });
    emit("thread/started", { thread: thread("kid", { parentThreadId: "main" }) });
    emit("thread/started", { thread: thread("other") });
  });

  it("wait in the list until the user decides, then answer the server and leave the list", async () => {
    const answer = ask("item/commandExecution/requestApproval", { threadId: "main", command: "rm -rf build" }, 7);
    const [approval] = read(() => store.useApprovals("main"));
    expect(approval).toMatchObject({ key: "7", kind: "command", threadId: "main", params: { command: "rm -rf build" } });

    approval.resolve("accept");
    await expect(answer).resolves.toEqual({ decision: "accept" });
    expect(read(() => store.useApprovals("main"))).toEqual([]);
  });

  it("carry the kind of what is asked: a command or a file change", () => {
    void ask("item/commandExecution/requestApproval", { threadId: "main" }, 1);
    void ask("item/fileChange/requestApproval", { threadId: "main" }, 2);
    expect(read(() => store.useApprovals("main")).map((a) => [a.key, a.kind])).toEqual([
      ["1", "command"],
      ["2", "file"],
    ]);
  });

  it("of a sub-agent show in its session, and not in another session", () => {
    void ask("item/fileChange/requestApproval", { threadId: "kid" }, "srv-1");
    expect(read(() => store.useApprovals("main")).map((a) => a.key)).toEqual(["srv-1"]);
    expect(read(() => store.useApprovals("other"))).toEqual([]);
    expect(read(() => store.useApprovals(null))).toEqual([]);
  });

  it("are answered one by one: deciding one leaves the others waiting", async () => {
    const first = ask("item/commandExecution/requestApproval", { threadId: "main" }, 1);
    void ask("item/commandExecution/requestApproval", { threadId: "main" }, 2);
    read(() => store.useApprovals("main"))[0].resolve("decline");
    await expect(first).resolves.toEqual({ decision: "decline" });
    expect(read(() => store.useApprovals("main")).map((a) => a.key)).toEqual(["2"]);
  });
});

describe("startThread", () => {
  beforeEach(() => {
    replies["thread/start"] = { thread: thread("new"), modelProvider: "hibox", model: "model-a" };
  });

  it("starts a code session writable in its workspace, asking before what needs a grant", async () => {
    const id = await store.startThread("/work/app", { provider: "hibox", model: "model-a" }, { defaultProvider: "hibox" });
    expect(id).toBe("new");
    expect(calls("thread/start")).toEqual([
      { cwd: "/work/app", model: "model-a", modelProvider: "hibox", approvalPolicy: "on-request", sandbox: "workspace-write" },
    ]);
  });

  it("starts a chat session read-only, never asking, and tells the model so", async () => {
    await store.startThread("/chat", null, { kind: "chat" });
    const [params] = calls("thread/start") as Array<Record<string, unknown>>;
    expect(params).toMatchObject({ cwd: "/chat", model: null, modelProvider: null, approvalPolicy: "never", sandbox: "read-only" });
    expect(String(params.developerInstructions)).toContain("read-only");
    expect(params).not.toHaveProperty("config");
  });

  it("leaves model and provider to the config when none is chosen", async () => {
    await store.startThread("/work/app", { provider: "", model: "" });
    expect(calls("thread/start")[0]).toMatchObject({ model: null, modelProvider: null });
  });

  it("makes sub-agents use the session's model on a provider that is not the default", async () => {
    await store.startThread("/work/app", { provider: "openrouter", model: "model-x" }, { defaultProvider: "hibox" });
    expect(calls("thread/start")[0]).toMatchObject({ config: { "agents.default_subagent_model": "model-x" } });
  });

  it("records the provider and model the server settled on, not the ones asked for", async () => {
    replies["thread/start"] = { thread: thread("new", { modelProvider: "stale", model: null }), modelProvider: "openrouter", model: "model-real" };
    const id = await store.startThread("/work/app", { provider: "openrouter", model: "alias" });
    expect(read(() => store.useThread(id))).toMatchObject({ provider: "openrouter", model: "model-real", known: true });
  });

  it("lets a refused start reach the caller", async () => {
    delete replies["thread/start"];
    await expect(store.startThread("/work/app", null)).rejects.toThrow("thread/start: not found");
  });
});

describe("resumeThread", () => {
  const saved = () => thread("old", { turns: [turn("turn-1", [message("m1", "trước đó", { startedAtMs: 10, completedAtMs: 20 })])] });

  it("reopens a code session writable, whatever it was recorded with, and fills its history", async () => {
    replies["thread/resume"] = { thread: saved(), modelProvider: "hibox", model: "model-a" };
    expect(await store.resumeThread("old")).toBe("old");
    expect(calls("thread/resume")).toEqual([{ threadId: "old", approvalPolicy: "on-request", sandbox: "workspace-write" }]);
    expect(read(() => store.useItems("old"))).toEqual([{ item: saved().turns[0].items[0], stream: "", done: true, startedAt: 10, completedAt: 20 }]);
    expect(read(() => store.useThread("old"))?.historyLoaded).toBe(true);
  });

  it("reopens a chat session read-only", async () => {
    replies["thread/resume"] = { thread: saved(), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old", "chat");
    expect(calls("thread/resume")[0]).toMatchObject({ threadId: "old", approvalPolicy: "never", sandbox: "read-only" });
  });

  it("marks history items without times as unknown rather than as now", async () => {
    replies["thread/resume"] = { thread: thread("old", { turns: [turn("turn-1", [message("m1", "old")])] }), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    expect(read(() => store.useItems("old"))[0]).toMatchObject({ startedAt: 0, completedAt: null, done: true });
  });

  it("puts history first and keeps live items that were not saved yet, without duplicates", async () => {
    emit("thread/started", { thread: thread("old") });
    emit("item/started", { threadId: "old", item: message("m1", "") });
    emit("item/started", { threadId: "old", item: message("live", "") });
    replies["thread/resume"] = { thread: saved(), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    const items = read(() => store.useItems("old"));
    expect(items.map((x) => [x.item.id, x.done])).toEqual([
      ["m1", true],
      ["live", false],
    ]);
  });

  it("registers the sub-agents its history mentions", async () => {
    replies["thread/resume"] = { thread: thread("old", { turns: [turn("turn-1", [subAgent("s1", "kid", "completed")])] }), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    expect(read(() => store.useThread("kid"))).toMatchObject({ parentId: "old", state: "done", path: "/root/kid" });
  });
});

describe("switchProvider", () => {
  const choice = { provider: "openrouter", model: "model-x" };

  it("forks the conversation onto the other provider, with the session's permissions", async () => {
    replies["thread/fork"] = { thread: thread("fork", { turns: [turn("turn-1", [message("m1", "kept")])] }), modelProvider: "openrouter", model: "model-x" };
    const id = await store.switchProvider("old", "/work/app", choice, { kind: "code", defaultProvider: "hibox" });
    expect(id).toBe("fork");
    expect(calls("thread/fork")).toEqual([
      {
        threadId: "old",
        modelProvider: "openrouter",
        model: "model-x",
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        config: { "agents.default_subagent_model": "model-x" },
      },
    ]);
    expect(read(() => store.useItems("fork")).map((x) => x.item.id)).toEqual(["m1"]);
    expect(read(() => store.useThread("fork"))).toMatchObject({ provider: "openrouter", model: "model-x", historyLoaded: true });
  });

  it("starts a fresh thread instead when the conversation has no turn to fork from", async () => {
    replies["thread/fork"] = () => {
      throw new Error("thread/fork: no rollout found for thread old");
    };
    replies["thread/start"] = { thread: thread("fresh"), modelProvider: "openrouter", model: "model-x" };
    const id = await store.switchProvider("old", "/work/app", choice, { kind: "chat", defaultProvider: "hibox" });
    expect(id).toBe("fresh");
    expect(calls("thread/start")[0]).toMatchObject({ cwd: "/work/app", modelProvider: "openrouter", model: "model-x", sandbox: "read-only" });
  });

  it("lets any other failure reach the caller, without starting anything", async () => {
    replies["thread/fork"] = () => {
      throw new Error("thread/fork: provider openrouter is not configured");
    };
    replies["thread/start"] = { thread: thread("fresh"), modelProvider: "openrouter", model: "model-x" };
    await expect(store.switchProvider("old", "/work/app", choice)).rejects.toThrow("not configured");
    expect(calls("thread/start")).toEqual([]);
  });
});

describe("loadHistory", () => {
  it("reads the thread with its turns and fills the items", async () => {
    replies["thread/read"] = { thread: thread("kid", { parentThreadId: "main", turns: [turn("turn-1", [command("c1", "ls")])] }) };
    await store.loadHistory("kid");
    expect(calls("thread/read")).toEqual([{ threadId: "kid", includeTurns: true }]);
    expect(read(() => store.useItems("kid")).map((x) => x.item.id)).toEqual(["c1"]);
    expect(read(() => store.useThread("kid"))).toMatchObject({ parentId: "main", historyLoaded: true, known: true });
  });

  it("settles for the live items when the thread was never saved", async () => {
    emit("thread/started", { thread: thread("kid") });
    emit("item/started", { threadId: "kid", item: message("live", "") });
    await store.loadHistory("kid");
    expect(read(() => store.useThread("kid"))?.historyLoaded).toBe(true);
    expect(read(() => store.useItems("kid")).map((x) => x.item.id)).toEqual(["live"]);
  });
});

describe("sendTurn", () => {
  beforeEach(() => {
    emit("thread/started", { thread: thread("t1") });
  });

  it("sends the text as one input, with the model picked for this turn", async () => {
    replies["turn/start"] = {};
    await store.sendTurn("t1", "Viết test cho hàm này", "model-x");
    expect(calls("turn/start")).toEqual([
      { threadId: "t1", input: [{ type: "text", text: "Viết test cho hàm này", text_elements: [] }], model: "model-x" },
    ]);
  });

  it("leaves the model to the thread when none is picked", async () => {
    replies["turn/start"] = {};
    await store.sendTurn("t1", "hi", "");
    await store.sendTurn("t1", "hi", null);
    expect(calls("turn/start").map((p) => (p as { model: unknown }).model)).toEqual([null, null]);
  });

  it("shows the thread running at once and forgets the previous turn's diff", async () => {
    emit("turn/diff/updated", { threadId: "t1", turnId: "turn-0", diff: "diff --git a/x b/x\n" });
    let seen: unknown;
    replies["turn/start"] = () => {
      seen = { state: read(() => store.useThread("t1"))?.state, diff: read(() => store.useDiff("t1")) };
      return {};
    };
    await store.sendTurn("t1", "next", null);
    expect(seen).toEqual({ state: "running", diff: null });
  });

  it("puts the thread in error, with the reason, when the turn cannot start", async () => {
    await store.sendTurn("t1", "hi", null);
    expect(read(() => store.useThread("t1"))).toMatchObject({ state: "error", turnStartedAt: null });
    expect(read(() => store.useError("t1"))).toBe("Error: turn/start: not found");
  });
});

describe("interrupt", () => {
  it("asks the server to stop the thread's turn, and ignores a refusal", async () => {
    store.interrupt("t1");
    await flush();
    expect(calls("turn/interrupt")).toEqual([{ threadId: "t1" }]);
  });
});
