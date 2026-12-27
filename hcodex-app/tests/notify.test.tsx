// @vitest-environment jsdom
/**
 * What the store tells of a session that finishes, fails or asks, and the words of the system's
 * notification for it. When one is shown is the app's decision: App.ui.test.tsx.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn() } }));

import { flush, renderHook } from "./dom";
import { wording } from "../src/lib/notify";
import type { SessionEvent } from "../src/lib/store";

let store: typeof import("../src/lib/store");
let emit: (method: string, params: unknown) => void;
let ask: (method: string, params: unknown, id: number) => void;
let replies: Record<string, (params: Record<string, unknown>) => unknown>;
let told: SessionEvent[];

function read<T>(hook: () => T): T {
  const h = renderHook(hook);
  const value = h.result.current;
  h.unmount();
  return value;
}

const thread = (id: string, over: Record<string, unknown> = {}) => ({ id, parentThreadId: null, preview: "", name: null, modelProvider: "hibox", model: "m", status: { type: "idle" }, cwd: "/w", turns: [], ...over });
/** Opened in the app, as every session that runs in it was. */
const open = (id: string, over: Record<string, unknown> = {}) => {
  replies["thread/resume"] = () => ({ thread: thread(id, over), model: "m", modelProvider: "hibox" });
  return store.resumeThread(id);
};
const started = (id = "t1", turnId = "turn-1") => emit("turn/started", { threadId: id, turn: { id: turnId, items: [], status: "inProgress" } });
const ended = (status = "completed", id = "t1", turnId = "turn-1") =>
  emit("turn/completed", { threadId: id, turn: { id: turnId, items: [], status, error: status === "failed" ? { message: "The provider did not answer" } : null, durationMs: 1 } });
const said = (text: string, id = "t1", turnId = "turn-1") => emit("item/completed", { threadId: id, turnId, item: { type: "agentMessage", id: `m-${text}`, text } });
const typed = (text: string, id = "t1", turnId = "turn-1") => emit("item/completed", { threadId: id, turnId, item: { type: "userMessage", id: `u-${text}`, clientId: null, content: [{ type: "text", text }] } });

beforeEach(async () => {
  vi.resetModules();
  const { rpc } = await import("../src/lib/rpc");
  const notifications: Record<string, (params: unknown, method: string) => void> = {};
  const requests: Record<string, (params: unknown, id: number | string, method: string) => unknown> = {};
  vi.mocked(rpc.onNotification).mockImplementation((method, cb) => {
    notifications[method] = cb;
    return () => true;
  });
  vi.mocked(rpc.onServerRequest).mockImplementation((method, handler) => {
    requests[method] = handler;
  });
  replies = {};
  vi.mocked(rpc.request).mockImplementation((async (method: string, params: Record<string, unknown>) => {
    if (!replies[method]) throw new Error(`${method}: not found`);
    return replies[method](params);
  }) as typeof rpc.request);
  emit = (method, params) => notifications[method](params, method);
  ask = (method, params, id) => void requests[method](params, id, method);
  store = await import("../src/lib/store");
  store.wireStore();
  told = [];
  store.onSessionEvent((e) => told.push(e));
});

describe("a session that comes to its end", () => {
  it("is told of with its name and the first line of the last answer", async () => {
    await open("t1", { name: "Write the README" });
    started();
    said("Reading the sources first.");
    said("\n## I added the install steps\n\nand a table");
    ended();
    expect(told).toEqual([{ kind: "finished", threadId: "t1", title: "Write the README", detail: "I added the install steps" }]);
  });

  it("is named by its first message while the server has no name for it", async () => {
    await open("t1");
    started();
    typed("Sửa trang đăng nhập\nvà chạy test");
    ended();
    expect(told).toMatchObject([{ title: "Sửa trang đăng nhập", detail: "" }]);
  });

  it("does not repeat an answer of an earlier turn", async () => {
    await open("t1", { name: "A" });
    started();
    said("old answer");
    ended();
    started("t1", "turn-2");
    ended("completed", "t1", "turn-2");
    expect(told.map((e) => e.detail)).toEqual(["old answer", ""]);
  });

  it("is told of with the reason when it failed", async () => {
    await open("t1", { name: "Run the tests" });
    started();
    said("I will start");
    ended("failed");
    expect(told).toEqual([{ kind: "failed", threadId: "t1", title: "Run the tests", detail: "The provider did not answer" }]);
  });

  it("is not told of when the user stopped it", async () => {
    await open("t1", { name: "A" });
    started();
    ended("interrupted");
    expect(told).toEqual([]);
  });

  it("is not told of for a sub-agent, nor for a thread the app did not open", async () => {
    await open("t1", { name: "A" });
    emit("thread/started", { thread: thread("kid", { parentThreadId: "t1" }) });
    started("kid", "turn-k");
    ended("completed", "kid", "turn-k");
    emit("thread/started", { thread: thread("internal") });
    started("internal", "turn-i");
    ended("completed", "internal", "turn-i");
    expect(told).toEqual([]);
  });

  it("is not told of while a message is about to start the next turn", async () => {
    await open("t1", { name: "A" });
    started();
    replies["turn/steer"] = () => new Promise(() => {});
    store.addToTurn("t1", "one more thing", null);
    ended();
    expect(told).toEqual([]);
  });

  it("is told of to nobody who has stopped listening", async () => {
    await open("t1", { name: "A" });
    const late = vi.fn();
    store.onSessionEvent(late)();
    started();
    ended();
    expect(late).not.toHaveBeenCalled();
  });
});

describe("a session that asks", () => {
  it.each([
    ["item/commandExecution/requestApproval", {}, "Wants to run a command"],
    ["item/fileChange/requestApproval", {}, "Wants to change files"],
    ["item/permissions/requestApproval", {}, "Asks for more permissions"],
    ["item/tool/requestUserInput", { questions: [] }, "Asks you a question"],
    ["mcpServer/elicitation/request", { serverName: "github", mode: "form", message: "Which repo?", requestedSchema: { type: "object", properties: {} } }, "github asks you a question"],
  ])("is told of by what it asks for: %s", async (method, params, detail) => {
    await open("t1", { name: "Update dependencies" });
    started();
    ask(method, { threadId: "t1", turnId: "turn-1", itemId: "i", ...params }, 1);
    expect(told).toEqual([{ kind: "question", threadId: "t1", title: "Update dependencies", detail }]);
  });

  it("is the session itself when one of its sub-agents asks", async () => {
    await open("t1", { name: "Main work" });
    emit("thread/started", { thread: thread("kid", { parentThreadId: "t1" }) });
    ask("item/commandExecution/requestApproval", { threadId: "kid", turnId: "x", itemId: "i" }, 1);
    expect(told).toMatchObject([{ kind: "question", threadId: "t1", title: "Main work" }]);
  });

  it("is no session at all when the app does not know who asks", async () => {
    ask("item/commandExecution/requestApproval", { threadId: "stranger", turnId: "x", itemId: "i" }, 1);
    await flush();
    expect(told).toMatchObject([{ kind: "question", threadId: null }]);
  });
});

describe("the mark of a session nobody has looked at since", () => {
  const mark = () => read(() => store.useThread("t1"))!.unread ?? null;

  it("is set and taken off", async () => {
    await open("t1");
    store.markUnread("t1", "failed");
    expect(mark()).toBe("failed");
    store.markRead("t1");
    expect(mark()).toBeNull();
  });

  it("goes when the session works again", async () => {
    await open("t1");
    store.markUnread("t1", "finished");
    started();
    expect(mark()).toBeNull();
  });

  it("makes no thread out of one the store does not have", () => {
    store.markUnread("nobody", "finished");
    store.markRead("nobody");
    expect(read(() => store.useThread("nobody"))).toBeNull();
  });
});

describe("wording", () => {
  const event = (over: Partial<SessionEvent>): SessionEvent => ({ kind: "finished", threadId: "t1", title: "Write the README", detail: "Done.", ...over });

  it("says first what happened, then where", () => {
    expect(wording(event({}))).toEqual({ threadId: "t1", title: "Finished: Write the README", body: "Done." });
    expect(wording(event({ kind: "failed" })).title).toBe("Failed: Write the README");
    expect(wording(event({ kind: "question" })).title).toBe("Needs your answer: Write the README");
  });

  it("has words for a session without a name", () => {
    expect(wording(event({ title: "" })).title).toBe("Finished: Untitled session");
  });

  it("cuts what the system would cut, at whole characters", () => {
    const { title, body } = wording(event({ title: "ộ".repeat(300), detail: "😀".repeat(300) }));
    expect([...title].length).toBeLessThanOrEqual(80);
    expect([...body].length).toBeLessThanOrEqual(160);
    expect(body.endsWith("😀…")).toBe(true);
  });
});
