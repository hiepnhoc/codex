// @vitest-environment jsdom
/**
 * The store as the app uses it: server notifications in, hook values out, and the requests its
 * actions send. The pure functions of the same module are in store.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn() } }));

import { act, flush, renderHook } from "./dom";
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
  const serverRequests: Record<string, (params: unknown, id: number | string, method: string) => unknown> = {};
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
  ask = async (method, params, id) => (serverRequests[method] ?? serverRequests["*"])(params, id, method);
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

  it("handles every request the protocol has, and has a handler for one it does not", async () => {
    const { rpc } = await import("../src/lib/rpc");
    // The type of the store's own table names a method the protocol gained since.
    expect(vi.mocked(rpc.onServerRequest).mock.calls.map(([m]) => m).sort()).toEqual([
      "*",
      "account/chatgptAuthTokens/refresh",
      "applyPatchApproval",
      "attestation/generate",
      "execCommandApproval",
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
      "item/permissions/requestApproval",
      "item/tool/call",
      "item/tool/requestUserInput",
      "mcpServer/elicitation/request",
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

  it("say when a thread has its first item, once, and not again for the ones after it", () => {
    let renders = 0;
    const h = renderHook(() => {
      renders++;
      return store.useHasItems("t1");
    });
    expect([h.result.current, read(() => store.useHasItems(null))]).toEqual([false, false]);
    act(() => emit("item/started", { threadId: "other", item: command("c0", "ls") }));
    expect([h.result.current, renders]).toEqual([false, 1]);
    act(() => emit("item/started", { threadId: "t1", item: command("c1", "ls") }));
    act(() => emit("item/started", { threadId: "t1", item: command("c2", "pwd") }));
    expect([h.result.current, renders]).toEqual([true, 2]);
    h.unmount();
  });

  it("leave nothing in progress: a command the turn was stopped on is over, with the status the server last gave", () => {
    emit("turn/started", { threadId: "t1", turn: { id: "turn-1" } });
    emit("item/started", { threadId: "t1", item: command("c1", "sleep 40", { status: "inProgress" }) });
    expect(read(() => store.useItems("t1"))).toMatchObject([{ done: false, completedAt: null }]);
    vi.setSystemTime(new Date("2026-12-19T03:00:09Z"));
    emit("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "interrupted", durationMs: null, error: null } });
    expect(read(() => store.useItems("t1"))).toMatchObject([
      { done: true, completedAt: Date.parse("2026-12-19T03:00:09Z"), item: { id: "c1", status: "inProgress" } },
    ]);
  });

  it("leave nothing in progress when the thread goes idle or is closed without a turn/completed", () => {
    emit("item/started", { threadId: "t1", item: command("c1", "sleep 40", { status: "inProgress" }) });
    emit("thread/status/changed", { threadId: "t1", status: { type: "active", activeFlags: ["waitingOnApproval"] } });
    expect(read(() => store.useItems("t1"))[0].done).toBe(false);
    emit("thread/status/changed", { threadId: "t1", status: { type: "idle" } });
    expect(read(() => store.useItems("t1"))[0].done).toBe(true);

    emit("item/started", { threadId: "t1", item: command("c2", "sleep 40", { status: "inProgress" }) });
    emit("thread/closed", { threadId: "t1" });
    expect(read(() => store.useItems("t1")).map((x) => x.done)).toEqual([true, true]);
  });

  it("keep the real ending of an item that completes after its turn did", () => {
    emit("item/started", { threadId: "t1", item: command("c1", "sleep 40", { status: "inProgress" }) });
    emit("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "completed", durationMs: null, error: null } });
    emit("item/completed", { threadId: "t1", item: command("c1", "sleep 40", { status: "failed", exitCode: 1 }) });
    expect(read(() => store.useItems("t1"))).toMatchObject([{ done: true, item: { status: "failed", exitCode: 1 } }]);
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
    const last = { totalTokens: 12345, inputTokens: 12000, cachedInputTokens: 9000, cacheWriteInputTokens: 0, outputTokens: 345, reasoningOutputTokens: 100 };
    const total = { totalTokens: 40000, inputTokens: 38000, cachedInputTokens: 21000, cacheWriteInputTokens: 0, outputTokens: 2000, reasoningOutputTokens: 600 };
    emit("thread/tokenUsage/updated", { threadId: "t1", tokenUsage: { last, total, modelContextWindow: 200000 } });

    expect(read(() => store.usePlan("t1"))).toEqual({ turnId: "turn-1", explanation: "two steps", steps });
    expect(read(() => store.useDiff("t1"))).toBe("diff --git a/x b/x\n");
    // The context in use is the last request; the split of it and the session's sum are kept too.
    expect(read(() => store.useUsage("t1"))).toEqual({ used: 12345, window: 200000, last, total });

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
    emit("thread/tokenUsage/updated", { threadId: "t1", tokenUsage: { last: { totalTokens: 10 }, total: { totalTokens: 10 }, modelContextWindow: null } });
    expect(read(() => store.useUsage("t1"))).toMatchObject({ used: 10, window: null });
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

  it("take a completion that comes after their thread came to rest as their own", () => {
    emit("turn/started", { threadId: "t1", turn: { id: "turn-1" } });
    emit("item/started", { threadId: "t1", turnId: "turn-1", item: command("c1", "sleep 9") });
    vi.setSystemTime(1_003_000);
    emit("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "interrupted", durationMs: null, error: null } });
    expect(read(() => store.useItems("t1"))).toMatchObject([{ done: true, completedAt: 1_003_000 }]);
    vi.setSystemTime(1_009_000);
    emit("item/completed", { threadId: "t1", turnId: "turn-1", item: command("c1", "sleep 9", { exitCode: 130 }) });
    const items = read(() => store.useItems("t1"));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ done: true, completedAt: 1_003_000 });
    expect((items[0].item as { exitCode?: number }).exitCode).toBe(130);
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

  it("collect the summary of thinking while it is written, each part after the first on a line of its own", () => {
    emit("item/started", { threadId: "t1", item: { type: "reasoning", id: "r1", summary: [], content: [] } });
    emit("item/reasoning/summaryPartAdded", { threadId: "t1", itemId: "r1", summaryIndex: 0 });
    emit("item/reasoning/summaryTextDelta", { threadId: "t1", itemId: "r1", delta: "Reading ", summaryIndex: 0 });
    emit("item/reasoning/summaryTextDelta", { threadId: "t1", itemId: "r1", delta: "the store", summaryIndex: 0 });
    emit("item/reasoning/summaryPartAdded", { threadId: "t1", itemId: "r1", summaryIndex: 1 });
    emit("item/reasoning/summaryTextDelta", { threadId: "t1", itemId: "r1", delta: "Then the tests", summaryIndex: 1 });
    emit("item/reasoning/summaryTextDelta", { threadId: "t1", itemId: "nobody", delta: "lost", summaryIndex: 0 });
    expect(read(() => store.useItems("t1"))[0].stream).toBe("Reading the store\nThen the tests");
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

  // The server gives an item the id its provider gave the message or the call, and some
  // providers give every answer one id, or number their calls from zero in each response.
  describe("that share an id", () => {
    const texts = () => read(() => store.useItems("t1")).map((x) => (x.item as { text?: string }).text);
    const say = (turnId: string, id: string, text: string) => {
      emit("item/started", { threadId: "t1", turnId, item: message(id, "") });
      emit("item/completed", { threadId: "t1", turnId, item: message(id, text) });
    };

    it("are two items when the second is in a later turn", () => {
      say("turn-1", "msg-1", "one");
      say("turn-2", "msg-1", "two");
      expect(texts()).toEqual(["one", "two"]);
      expect(read(() => store.useItems("t1")).map((x) => [x.turnId, x.done])).toEqual([
        ["turn-1", true],
        ["turn-2", true],
      ]);
    });

    it("are two items when the second starts after the first was over, in one turn", () => {
      say("turn-1", "msg-1", "one");
      emit("item/started", { threadId: "t1", turnId: "turn-1", item: message("msg-1", "") });
      expect(texts()).toEqual(["one", ""]);
      expect(read(() => store.useItems("t1")).map((x) => x.done)).toEqual([true, false]);
      emit("item/completed", { threadId: "t1", turnId: "turn-1", item: message("msg-1", "two") });
      expect(texts()).toEqual(["one", "two"]);
    });

    it("are two items when both arrive already completed", () => {
      emit("item/completed", { threadId: "t1", turnId: "turn-1", item: message("msg-1", "one") });
      emit("item/completed", { threadId: "t1", turnId: "turn-1", item: message("msg-1", "two") });
      expect(texts()).toEqual(["one", "two"]);
    });

    it("keep the time each one took", () => {
      say("turn-1", "msg-1", "one");
      vi.setSystemTime(1_005_000);
      emit("item/started", { threadId: "t1", turnId: "turn-1", item: message("msg-1", "") });
      vi.setSystemTime(1_007_000);
      emit("item/completed", { threadId: "t1", turnId: "turn-1", item: message("msg-1", "two") });
      expect(read(() => store.useItems("t1")).map((x) => [x.startedAt, x.completedAt])).toEqual([
        [1_000_000, 1_000_000],
        [1_005_000, 1_007_000],
      ]);
    });

    it("send streamed text to the one still under way", () => {
      say("turn-1", "msg-1", "one");
      emit("item/started", { threadId: "t1", turnId: "turn-1", item: message("msg-1", "") });
      emit("item/agentMessage/delta", { threadId: "t1", turnId: "turn-1", itemId: "msg-1", delta: "tw" });
      emit("item/started", { threadId: "t1", turnId: "turn-2", item: message("msg-1", "") });
      emit("item/agentMessage/delta", { threadId: "t1", turnId: "turn-2", itemId: "msg-1", delta: "three" });
      emit("item/agentMessage/delta", { threadId: "t1", turnId: "turn-1", itemId: "msg-1", delta: "o" });
      expect(read(() => store.useItems("t1")).map((x) => x.stream)).toEqual(["", "two", "three"]);
    });

    it("have a key each, which no other entry of the thread has", () => {
      say("turn-1", "msg-1", "one");
      say("turn-1", "msg-1", "two");
      say("turn-1", "msg-1", "three");
      say("turn-2", "msg-1", "four");
      emit("item/completed", { threadId: "t1", item: message("msg-1", "no turn") });
      const keys = read(() => store.useItems("t1")).map(store.itemKey);
      expect(keys).toEqual(["turn-1:msg-1", "turn-1:msg-1#2", "turn-1:msg-1#3", "turn-2:msg-1", "msg-1"]);
      expect(new Set(keys).size).toBe(keys.length);
    });

    it("are told apart by their id alone when an entry has no key", () => {
      expect(store.itemKey({ item: message("m9", ""), stream: "", done: true, startedAt: 0, completedAt: null })).toBe("m9");
    });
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

  it("leave without an answer when the server takes the question back", async () => {
    const first = ask("item/commandExecution/requestApproval", { threadId: "main" }, 1);
    void ask("item/commandExecution/requestApproval", { threadId: "main" }, 2);
    emit("serverRequest/resolved", { threadId: "main", requestId: 1 });
    expect(read(() => store.useApprovals("main")).map((a) => a.key)).toEqual(["2"]);
    await expect(Promise.race([first, Promise.resolve("no answer")])).resolves.toBe("no answer");
  });

  it("stay one card, in its place, when the server asks the same question again, and answer the later asking", async () => {
    // What the server does when a thread that waits for an answer is opened again.
    const first = ask("item/commandExecution/requestApproval", { threadId: "main", command: "ls" }, 7);
    void ask("item/fileChange/requestApproval", { threadId: "main" }, 8);
    const again = ask("item/commandExecution/requestApproval", { threadId: "main", command: "ls -la" }, 7);
    const cards = read(() => store.useApprovals("main"));
    expect(cards.map((a) => [a.key, (a.params as { command?: string }).command])).toEqual([
      ["7", "ls -la"],
      ["8", undefined],
    ]);

    cards[0].resolve("accept");
    await expect(again).resolves.toEqual({ decision: "accept" });
    await expect(Promise.race([first, Promise.resolve("no answer")])).resolves.toBe("no answer");
    expect(read(() => store.useApprovals("main")).map((a) => a.key)).toEqual(["8"]);
  });

  it("stay when the request the server took back is not one of theirs", () => {
    void ask("item/commandExecution/requestApproval", { threadId: "main" }, 1);
    emit("serverRequest/resolved", { threadId: "main", requestId: "1b" });
    emit("serverRequest/resolved", { threadId: "main", requestId: 11 });
    expect(read(() => store.useApprovals("main")).map((a) => a.key)).toEqual(["1"]);
  });

  it("leave when the turn that asked is over, and only that turn's", () => {
    void ask("item/commandExecution/requestApproval", { threadId: "main", turnId: "turn-1" }, 1);
    void ask("item/fileChange/requestApproval", { threadId: "main", turnId: "turn-2" }, 2);
    void ask("item/commandExecution/requestApproval", { threadId: "other", turnId: "turn-1" }, 3);
    emit("turn/completed", { threadId: "main", turn: { id: "turn-1", status: "interrupted", error: null, durationMs: null } });
    expect(read(() => store.useApprovals("main")).map((a) => a.key)).toEqual(["2"]);
    expect(read(() => store.useApprovals("other")).map((a) => a.key)).toEqual(["3"]);
  });

  it("are answered one by one: deciding one leaves the others waiting", async () => {
    const first = ask("item/commandExecution/requestApproval", { threadId: "main" }, 1);
    void ask("item/commandExecution/requestApproval", { threadId: "main" }, 2);
    read(() => store.useApprovals("main"))[0].resolve("decline");
    await expect(first).resolves.toEqual({ decision: "decline" });
    expect(read(() => store.useApprovals("main")).map((a) => a.key)).toEqual(["2"]);
  });
});

/** The app's own lines in a thread's transcript. */
const noticesIn = (threadId: string) =>
  read(() => store.useItems(threadId)).flatMap(({ item }) => (item.type === "notice" ? [item.text] : []));
const notices = () => read(() => store.useNotices()).map((n) => n.text);

describe("the other questions of the server", () => {
  const FORM = { mode: "form", message: "Which project?", requestedSchema: { type: "object", properties: { key: { type: "string" } } }, _meta: null };
  const elicit = (over: Record<string, unknown> = {}) => ({ threadId: "main", turnId: "turn-1", serverName: "jira", ...FORM, ...over });

  beforeEach(() => {
    emit("thread/started", { thread: thread("main") });
  });

  it.each([
    ["mcpServer/elicitation/request", elicit(), "elicitation"],
    ["item/tool/requestUserInput", { threadId: "main", turnId: "turn-1", itemId: "i1", questions: [] }, "input"],
    ["item/permissions/requestApproval", { threadId: "main", turnId: "turn-1", itemId: "i1", permissions: {} }, "permissions"],
  ])("wait for the user like an approval: %s", async (method, params, kind) => {
    const answer = ask(method, params, 5);
    const [approval] = read(() => store.useApprovals("main"));
    expect(approval).toMatchObject({ key: "5", kind, threadId: "main", params });
    // The answer goes out whole, not wrapped as a decision.
    approval.resolve({ answers: { q: { answers: ["yes"] } } });
    await expect(answer).resolves.toEqual({ answers: { q: { answers: ["yes"] } } });
    expect(read(() => store.useApprovals("main"))).toEqual([]);
  });

  it("leave when the server takes them back, and when their turn is over", () => {
    void ask("mcpServer/elicitation/request", elicit(), 1);
    void ask("item/tool/requestUserInput", { threadId: "main", turnId: "turn-1", itemId: "i1", questions: [] }, 2);
    void ask("item/permissions/requestApproval", { threadId: "main", turnId: "turn-2", itemId: "i1", permissions: {} }, 3);
    emit("serverRequest/resolved", { threadId: "main", requestId: 1 });
    expect(read(() => store.useApprovals("main")).map((a) => a.key)).toEqual(["2", "3"]);
    emit("turn/completed", { threadId: "main", turn: { id: "turn-1", status: "interrupted", error: null, durationMs: null } });
    expect(read(() => store.useApprovals("main")).map((a) => a.key)).toEqual(["3"]);
  });

  it("are put to the user when an MCP tool asks to run, whatever its form looks like", () => {
    const meta = { codex_approval_kind: "mcp_tool_call", persist: ["session", "always"] };
    void ask("mcpServer/elicitation/request", elicit({ _meta: meta, requestedSchema: { type: "object", properties: {} } }), 1);
    expect(read(() => store.useApprovals("main"))).toHaveLength(1);
  });

  it("are declined, with the reason in the transcript, when a form has a field the app cannot draw", async () => {
    const requestedSchema = { type: "object", properties: { labels: { type: "array", items: { type: "string", enum: ["a", "b"] } } } };
    await expect(ask("mcpServer/elicitation/request", elicit({ requestedSchema }), 1)).resolves.toEqual({ action: "decline", content: null, _meta: null });
    expect(read(() => store.useApprovals("main"))).toEqual([]);
    expect(noticesIn("main")).toEqual(['The MCP server jira asked a question that was declined, because the field "labels" takes a list: Which project?']);
  });

  it("are declined when they are of a kind newer than the app", async () => {
    await expect(ask("mcpServer/elicitation/request", elicit({ mode: "hologram" }), 1)).resolves.toMatchObject({ action: "decline" });
    expect(noticesIn("main")[0]).toContain('questions of the kind "hologram"');
  });
});

describe("requests the app refuses", () => {
  beforeEach(() => {
    emit("thread/started", { thread: thread("main") });
  });

  it("tells the agent that a tool of another program was not run, and the user too", async () => {
    const params = { threadId: "main", turnId: "turn-1", callId: "c1", namespace: "ide", tool: "open_tab", arguments: {} };
    const text = "The tool ide.open_tab was not run: it belongs to another program, and this app has no tools of its own.";
    await expect(ask("item/tool/call", params, 1)).resolves.toEqual({ contentItems: [{ type: "inputText", text }], success: false });
    expect(noticesIn("main")).toEqual([text]);
  });

  it.each([
    ["account/chatgptAuthTokens/refresh", {}, "Sign in again with `hcodex login`"],
    ["attestation/generate", {}, "proof of the device"],
  ])("answers %s with an error that every session shows", async (method, params, words) => {
    await expect(ask(method, params, 1)).rejects.toThrow(words);
    expect(notices()).toEqual([expect.stringContaining(words)]);
  });

  it.each([
    ["applyPatchApproval", "A file change was refused"],
    ["execCommandApproval", "A command was refused"],
  ])("answers %s of the old protocol with an error, in the transcript of its thread", async (method, words) => {
    await expect(ask(method, { conversationId: "main", callId: "c1" }, 1)).rejects.toThrow(words);
    expect(noticesIn("main")).toEqual([expect.stringContaining(words)]);
    expect(notices()).toEqual([]);
  });

  it("refuses a request newer than the app by its name, in the thread it came from when it names one", async () => {
    await expect(ask("item/hologram/request", { threadId: "main" }, 1)).rejects.toThrow("(item/hologram/request)");
    await expect(ask("server/hologram", null, 2)).rejects.toThrow("(server/hologram)");
    expect(noticesIn("main")).toEqual([expect.stringContaining("(item/hologram/request)")]);
    expect(notices()).toEqual([expect.stringContaining("(server/hologram)")]);
  });
});

describe("errors and warnings of the server", () => {
  const failing = (over: Record<string, unknown> = {}) => ({
    threadId: "t1",
    turnId: "turn-1",
    willRetry: true,
    error: { message: "Reconnecting... 2/5", additionalDetails: "stream disconnected: hết giờ", codexErrorInfo: null },
    ...over,
  });
  const retry = () => read(() => store.useRetry("t1"));

  beforeEach(() => {
    emit("thread/started", { thread: thread("t1") });
    emit("turn/started", { threadId: "t1", turn: { id: "turn-1" } });
  });

  it("keep why a request is tried again, with the provider's own words, and only for that thread", () => {
    emit("error", failing());
    expect(retry()).toBe("Reconnecting... 2/5\nstream disconnected: hết giờ");
    expect(read(() => store.useRetry("other"))).toBe("");
    expect(read(() => store.useRetry(null))).toBe("");
    // The turn has not failed.
    expect(read(() => store.useError("t1"))).toBe("");
    expect(read(() => store.useThread("t1"))?.state).toBe("running");
  });

  it.each([
    ["an item starts", "item/started", { threadId: "t1", turnId: "turn-1", item: message("m1", "") }],
    ["an item completes", "item/completed", { threadId: "t1", turnId: "turn-1", item: message("m1", "ok") }],
    ["the answer goes on", "item/agentMessage/delta", { threadId: "t1", turnId: "turn-1", itemId: "m1", delta: "o" }],
    ["the next turn starts", "turn/started", { threadId: "t1", turn: { id: "turn-2" } }],
    ["the turn is over", "turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "completed", error: null, durationMs: 1 } }],
  ])("forget it as soon as %s", (_, method, params) => {
    emit("error", failing());
    emit(method, params);
    expect(retry()).toBe("");
  });

  it("show an error that is not tried again as the turn's own, in place of the retry", () => {
    emit("error", failing());
    emit("error", failing({ willRetry: false, error: { message: "401: sai khoá", additionalDetails: null, codexErrorInfo: null } }));
    expect(retry()).toBe("");
    expect(read(() => store.useError("t1"))).toBe("401: sai khoá");
  });

  it("keep the provider's details of a turn that failed, once", () => {
    const failed = (error: Record<string, unknown>) =>
      emit("turn/completed", { threadId: "t1", turn: { id: "turn-1", status: "failed", durationMs: 1, error } });
    failed({ message: "stream failed", additionalDetails: "HTTP 503: đang bảo trì" });
    expect(read(() => store.useError("t1"))).toBe("stream failed\nHTTP 503: đang bảo trì");
    failed({ message: "stream failed (HTTP 503)", additionalDetails: "HTTP 503" });
    expect(read(() => store.useError("t1"))).toBe("stream failed (HTTP 503)");
  });

  it.each(["warning", "guardianWarning"])("put a %s of a thread where its transcript has got to", (method) => {
    emit("item/completed", { threadId: "t1", turnId: "turn-1", item: message("m1", "ok") });
    emit(method, { threadId: "t1", message: "Sắp hết hạn mức." });
    emit("item/completed", { threadId: "t1", turnId: "turn-1", item: message("m2", "ok") });
    expect(read(() => store.useItems("t1")).map((x) => x.item.type)).toEqual(["agentMessage", "notice", "agentMessage"]);
    expect(noticesIn("t1")).toEqual(["Sắp hết hạn mức."]);
    expect(read(() => store.useItems("t1"))[1]).toMatchObject({ turnId: "turn-1", done: true });
  });

  it("say the same thing twice in a row once, and again after something else", () => {
    for (const text of ["a", "a", "b", "a"]) emit("warning", { threadId: "t1", message: text });
    expect(noticesIn("t1")).toEqual(["a", "b", "a"]);
  });

  it("keep a warning without a thread for every session, until the user has read it", () => {
    emit("warning", { threadId: null, message: "one" });
    emit("warning", { threadId: null, message: "one" });
    emit("configWarning", {
      summary: "Unknown key",
      details: "`modle` is not a key",
      path: "C:\\work\\config.toml",
      range: { start: { line: 3, column: 1 }, end: { line: 3, column: 6 } },
    });
    emit("configWarning", { summary: "Plain", details: null });
    expect(notices()).toEqual(["one", "Unknown key\n`modle` is not a key\nC:\\work\\config.toml:3", "Plain"]);

    store.dismissNotice(read(() => store.useNotices())[0].id);
    expect(notices()).toEqual(["Unknown key\n`modle` is not a key\nC:\\work\\config.toml:3", "Plain"]);
  });

  it("survive a read of the thread's history", async () => {
    emit("warning", { threadId: "t1", message: "still here" });
    replies["thread/read"] = { thread: thread("t1", { turns: [turn("turn-0", [message("m0", "earlier")])] }) };
    await store.loadHistory("t1");
    expect(noticesIn("t1")).toEqual(["still here"]);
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
    expect(read(() => store.useItems("old"))).toEqual([
      { item: saved().turns[0].items[0], key: "turn-1:m1", turnId: "turn-1", stream: "", done: true, closed: true, startedAt: 10, completedAt: 20 },
    ]);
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

  // The history numbers its messages itself, so no id of it is the id the message had live.
  it("does not show a session's messages twice when it is opened again", async () => {
    emit("thread/started", { thread: thread("old") });
    emit("turn/started", { threadId: "old", turn: { id: "turn-1" } });
    emit("item/started", { threadId: "old", turnId: "turn-1", item: message("msg-1", "") });
    emit("item/agentMessage/delta", { threadId: "old", turnId: "turn-1", itemId: "msg-1", delta: "trước" });
    emit("item/completed", { threadId: "old", turnId: "turn-1", item: message("msg-1", "trước đó") });
    replies["thread/resume"] = { thread: thread("old", { turns: [turn("turn-1", [message("item-1", "trước đó")])] }), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    await store.resumeThread("old");
    expect(read(() => store.useItems("old")).map((x) => [x.item.id, x.stream])).toEqual([["msg-1", "trước"]]);
    expect(read(() => store.useThread("old"))?.historyLoaded).toBe(true);
  });

  it("fills in the turns it has nothing of, in the history's order", async () => {
    emit("thread/started", { thread: thread("old") });
    emit("turn/started", { threadId: "old", turn: { id: "turn-2" } });
    emit("item/completed", { threadId: "old", turnId: "turn-2", item: message("msg-1", "hai") });
    replies["thread/resume"] = {
      thread: thread("old", { turns: [turn("turn-1", [message("item-1", "một")]), turn("turn-2", [message("item-2", "hai")]), turn("turn-3", [message("item-3", "ba")])] }),
      modelProvider: "hibox",
      model: "model-a",
    };
    await store.resumeThread("old");
    expect(read(() => store.useItems("old")).map((x) => [x.turnId, x.item.id])).toEqual([
      ["turn-1", "item-1"],
      ["turn-2", "msg-1"],
      ["turn-3", "item-3"],
    ]);
  });

  it("keeps a turn the history does not have yet, after the saved ones", async () => {
    emit("thread/started", { thread: thread("old") });
    emit("turn/started", { threadId: "old", turn: { id: "turn-2" } });
    emit("item/started", { threadId: "old", turnId: "turn-2", item: message("live", "") });
    replies["thread/resume"] = { thread: saved(), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    expect(read(() => store.useItems("old")).map((x) => [x.item.id, x.done])).toEqual([
      ["m1", true],
      ["live", false],
    ]);
  });

  it("takes the history's part of a turn it only saw the end of, then what the history does not have", async () => {
    emit("thread/started", { thread: thread("old") });
    emit("item/completed", { threadId: "old", turnId: "turn-1", item: command("c1", "ls", { exitCode: 0 }) });
    emit("item/started", { threadId: "old", turnId: "turn-1", item: message("live", "") });
    replies["thread/resume"] = {
      thread: thread("old", { turns: [turn("turn-1", [message("item-1", "trước đó"), command("c1", "ls")], { status: "inProgress" })] }),
      modelProvider: "hibox",
      model: "model-a",
    };
    await store.resumeThread("old");
    expect(read(() => store.useItems("old")).map((x) => [x.item.id, x.done])).toEqual([
      ["item-1", true],
      ["c1", true],
      ["live", false],
    ]);
    // From here on the turn is the store's: reading the history again changes nothing.
    emit("item/completed", { threadId: "old", turnId: "turn-1", item: message("live", "xong") });
    await store.resumeThread("old");
    expect(read(() => store.useItems("old")).map((x) => x.item.id)).toEqual(["item-1", "c1", "live"]);
  });

  it("leaves what came after a history was read where it is when the history is read again", async () => {
    replies["thread/resume"] = { thread: saved(), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    emit("turn/started", { threadId: "old", turn: { id: "turn-2" } });
    emit("item/completed", { threadId: "old", turnId: "turn-2", item: message("msg-1", "mới") });
    replies["thread/resume"] = {
      thread: thread("old", { turns: [...saved().turns, turn("turn-2", [message("item-2", "mới")])] }),
      modelProvider: "hibox",
      model: "model-a",
    };
    await store.resumeThread("old");
    expect(read(() => store.useItems("old")).map((x) => x.item.id)).toEqual(["m1", "msg-1"]);
  });

  it("keeps a live item of a later turn that has the id of a saved one", async () => {
    emit("thread/started", { thread: thread("old") });
    emit("item/completed", { threadId: "old", turnId: "turn-1", item: message("m1", "trước đó") });
    emit("item/started", { threadId: "old", turnId: "turn-2", item: message("m1", "") });
    replies["thread/resume"] = { thread: saved(), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    expect(read(() => store.useItems("old")).map((x) => [x.turnId, x.done])).toEqual([
      ["turn-1", true],
      ["turn-2", false],
    ]);
  });

  it("keeps a turn it saw whole as it numbered it, repeated ids and all", async () => {
    emit("thread/started", { thread: thread("old") });
    emit("turn/started", { threadId: "old", turn: { id: "turn-1" } });
    for (const text of ["one", "two"]) emit("item/completed", { threadId: "old", turnId: "turn-1", item: message("m1", text) });
    emit("item/started", { threadId: "old", turnId: "turn-1", item: message("m1", "") });
    replies["thread/resume"] = { thread: thread("old", { turns: [turn("turn-1", [message("m1", "one"), message("m1", "two")])] }), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    const items = read(() => store.useItems("old"));
    expect(items.map((x) => [(x.item as { text?: string }).text, x.done])).toEqual([
      ["one", true],
      ["two", true],
      ["", false],
    ]);
    expect(items.map(store.itemKey)).toEqual(["turn-1:m1", "turn-1:m1#2", "turn-1:m1#3"]);
  });

  it("lets what a saved turn was still doing be completed in place", async () => {
    replies["thread/resume"] = { thread: thread("old", { turns: [turn("turn-1", [command("c1", "pnpm test")], { status: "inProgress" })] }), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    emit("item/completed", { threadId: "old", turnId: "turn-1", item: command("c1", "pnpm test", { exitCode: 0 }) });
    const items = read(() => store.useItems("old"));
    expect(items).toHaveLength(1);
    expect((items[0].item as { exitCode?: number }).exitCode).toBe(0);
  });

  it("takes the same id after a saved turn that was over as another item", async () => {
    replies["thread/resume"] = { thread: saved(), modelProvider: "hibox", model: "model-a" };
    await store.resumeThread("old");
    emit("item/completed", { threadId: "old", turnId: "turn-1", item: message("m1", "again") });
    expect(read(() => store.useItems("old"))).toHaveLength(2);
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

  it("leaves a sub-agent it watched work as it is", async () => {
    emit("thread/started", { thread: thread("kid", { parentThreadId: "main" }) });
    emit("turn/started", { threadId: "kid", turn: { id: "turn-k" } });
    emit("item/completed", { threadId: "kid", turnId: "turn-k", item: message("msg-1", "xong") });
    replies["thread/read"] = { thread: thread("kid", { parentThreadId: "main", turns: [turn("turn-k", [message("item-1", "xong")])] }) };
    await store.loadHistory("kid");
    expect(read(() => store.useItems("kid")).map((x) => x.item.id)).toEqual(["msg-1"]);
    expect(read(() => store.useThread("kid"))?.historyLoaded).toBe(true);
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
  beforeEach(() => {
    emit("thread/started", { thread: thread("t1") });
  });

  it("names the running turn, which the server requires, and ignores a refusal", async () => {
    emit("turn/started", { threadId: "t1", turn: turn("turn-7", [], { status: "inProgress" }) });
    store.interrupt("t1");
    await flush();
    expect(calls("turn/interrupt")).toEqual([{ threadId: "t1", turnId: "turn-7" }]);
  });

  it("sends an empty turn id while the turn it asked for has not been announced", async () => {
    emit("turn/started", { threadId: "t1", turn: turn("turn-7", [], { status: "inProgress" }) });
    emit("turn/completed", { threadId: "t1", turn: turn("turn-7", []) });
    replies["turn/start"] = {};
    await store.sendTurn("t1", "next", null);
    // The last turn the store heard of is over; naming it would be refused.
    store.interrupt("t1");
    emit("turn/started", { threadId: "t1", turn: turn("turn-8", [], { status: "inProgress" }) });
    store.interrupt("t1");
    await flush();
    expect(calls("turn/interrupt")).toEqual([
      { threadId: "t1", turnId: "" },
      { threadId: "t1", turnId: "turn-8" },
    ]);
  });

  it("names the turn again after one that could not start", async () => {
    emit("turn/started", { threadId: "t1", turn: turn("turn-7", [], { status: "inProgress" }) });
    await store.sendTurn("t1", "next", null);
    store.interrupt("t1");
    await flush();
    expect(calls("turn/interrupt")).toEqual([{ threadId: "t1", turnId: "turn-7" }]);
  });

  it("sends an empty turn id for a thread it knows no turn of", async () => {
    store.interrupt("t1");
    await flush();
    expect(calls("turn/interrupt")).toEqual([{ threadId: "t1", turnId: "" }]);
  });
});

describe("messageAgent", () => {
  const input = (text: string) => [{ type: "text", text, text_elements: [] }];
  const mail = (recipient: string, text: string) => [{ type: "agent_message", author: "/root", recipient, content: [{ type: "input_text", text }] }];

  beforeEach(() => {
    emit("thread/started", { thread: thread("t1") });
    replies["turn/start"] = {};
    replies["turn/steer"] = {};
    replies["thread/inject_items"] = {};
  });

  /** A sub-agent of t1 that its parent owns: the server says it takes no direct input. */
  const owned = (over: Record<string, unknown> = {}) => {
    emit("item/completed", { threadId: "t1", turnId: "turn-1", item: subAgent("s1", "kid", "started", { agentPath: "/root/kid" }) });
    emit("thread/started", { thread: { ...thread("kid", { parentThreadId: "t1" }), canAcceptDirectInput: false, ...over } });
  };

  it("sends mail to a sub-agent its parent owns, from the root to the agent's path", async () => {
    owned();
    await expect(store.messageAgent("kid", "Skip the vendored files")).resolves.toBe("mail");
    expect(calls("thread/inject_items")).toEqual([{ threadId: "kid", items: mail("/root/kid", "Skip the vendored files") }]);
    expect(calls("turn/start")).toEqual([]);
    expect(calls("turn/steer")).toEqual([]);
  });

  it("treats a sub-agent with a path as owned when the server does not say", async () => {
    owned({ canAcceptDirectInput: null });
    await expect(store.messageAgent("kid", "hello")).resolves.toBe("mail");
    expect(calls("thread/inject_items")).toHaveLength(1);
  });

  it("starts a turn on a sub-agent that takes direct input, on the agent's own model", async () => {
    emit("thread/started", { thread: { ...thread("kid", { parentThreadId: "t1" }), canAcceptDirectInput: true } });
    await expect(store.messageAgent("kid", "Also check the tests")).resolves.toBe("turn");
    expect(calls("turn/start")).toEqual([{ threadId: "kid", input: input("Also check the tests"), model: null }]);
    expect(calls("thread/inject_items")).toEqual([]);
  });

  it("steers the running turn of such an agent instead of starting another", async () => {
    emit("thread/started", { thread: { ...thread("kid", { parentThreadId: "t1" }), canAcceptDirectInput: true } });
    emit("turn/started", { threadId: "kid", turn: turn("turn-k", [], { status: "inProgress" }) });
    await expect(store.messageAgent("kid", "Stop after the first file")).resolves.toBe("turn");
    expect(calls("turn/steer")).toEqual([{ threadId: "kid", input: input("Stop after the first file"), expectedTurnId: "turn-k" }]);
    expect(calls("turn/start")).toEqual([]);
  });

  it("fails with the server's reason and leaves the agent's state alone", async () => {
    owned();
    replies["thread/inject_items"] = () => {
      throw new Error("thread not found: kid");
    };
    const before = read(() => store.useThread("kid"))!.state;
    await expect(store.messageAgent("kid", "hello")).rejects.toThrow("thread not found: kid");
    expect(read(() => store.useThread("kid"))!.state).toBe(before);
    expect(read(() => store.useError("kid"))).toBe("");
  });

  it("refuses an agent that is not in the store, and one without an address", async () => {
    await expect(store.messageAgent("nobody", "hello")).rejects.toThrow("not part of the open session");
    emit("thread/started", { thread: { ...thread("kid", { parentThreadId: "t1" }), canAcceptDirectInput: false } });
    await expect(store.messageAgent("kid", "hello")).rejects.toThrow("no address");
    expect(request.mock.calls.filter(([m]) => m !== "thread/read")).toEqual([]);
  });
});

describe("compactThread", () => {
  it("asks the server to compact that thread", async () => {
    replies["thread/compact/start"] = {};
    await store.compactThread("t1");
    expect(calls("thread/compact/start")).toEqual([{ threadId: "t1" }]);
  });
});
