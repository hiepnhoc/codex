// @vitest-environment jsdom
/**
 * A message sent while a turn runs: which request carries it, and where it ends up when the turn
 * is over before the agent has read it. The real store against a fake server; the composer's side
 * of it is in ChatPane.ui.test.tsx.
 */
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("../src/lib/rpc", () => ({ rpc: { request: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn() } }));

import { flush, renderHook } from "./dom";

type Store = typeof import("../src/lib/store");
type Params = Record<string, unknown>;

let store: Store;
let request: Mock<(method: string, params: Params) => Promise<unknown>>;
let replies: Record<string, (params: Params) => unknown>;
let emit: (method: string, params: unknown) => void;

function read<T>(hook: () => T): T {
  const h = renderHook(hook);
  const value = h.result.current;
  h.unmount();
  return value;
}

const T = "t1";
const thread = (id: string) => ({ id, parentThreadId: null, preview: `preview of ${id}`, name: null, modelProvider: "hibox", model: "m", status: { type: "idle" }, cwd: "/w", turns: [] });
const input = (text: string) => [{ type: "text", text, text_elements: [] }];
const calls = (method: string) => request.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
const waiting = (id = T) => read(() => store.usePending(id)).map((p) => p.text);
const returned = (id = T) => read(() => store.useReturned(id));
const notices = (id = T) => read(() => store.useItems(id)).flatMap((x) => (x.item.type === "notice" ? [x.item.text] : []));

const started = (turnId: string, id = T) => emit("turn/started", { threadId: id, turn: { id: turnId, items: [], status: "inProgress" } });
const ended = (turnId: string, status = "completed", id = T) => emit("turn/completed", { threadId: id, turn: { id: turnId, items: [], status, error: status === "failed" ? { message: "provider gone" } : null, durationMs: 1 } });
/** The agent has got to the message: the server puts it in the transcript, under the id the app gave it. */
const readBy = (turnId: string, params: Params, id = T) =>
  emit("item/started", { threadId: id, turnId, item: { type: "userMessage", id: `u-${params.clientUserMessageId}`, clientId: params.clientUserMessageId, content: params.input } });

/** The error of a request as the client raises it. */
const refusal = (message: string, data?: unknown) => Object.assign(new Error(message), { code: -32600, data });
const refuse = (message: string, data?: unknown) => () => {
  throw refusal(message, data);
};
const NO_TURN = "turn/steer: no active turn to steer";
const COMPACTING = { message: "cannot steer a compact turn", codexErrorInfo: { activeTurnNotSteerable: { turnKind: "compact" } }, additionalDetails: null };

function deferred() {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  vi.resetModules();
  const { rpc } = await import("../src/lib/rpc");
  const notifications: Record<string, (params: unknown, method: string) => void> = {};
  vi.mocked(rpc.onNotification).mockImplementation((method, cb) => {
    notifications[method] = cb;
    return () => true;
  });
  replies = { "turn/steer": (p) => ({ turnId: p.expectedTurnId }), "turn/start": () => ({ turn: { id: "turn-next" } }), "turn/interrupt": () => ({}) };
  request = vi.mocked(rpc.request) as unknown as typeof request;
  request.mockReset();
  request.mockImplementation(async (method, params) => {
    if (!replies[method]) throw new Error(`${method}: not found`);
    return replies[method](params);
  });
  emit = (method, params) => notifications[method](params, method);
  store = await import("../src/lib/store");
  store.wireStore();
  emit("thread/started", { thread: thread(T) });
  emit("thread/started", { thread: thread("t2") });
});

describe("a message for the running turn", () => {
  beforeEach(() => started("turn-1"));

  it("goes to that turn, with an id of its own to know it again by", async () => {
    store.addToTurn(T, "skip the snapshots", "gpt-5");
    await flush();
    expect(calls("turn/steer")).toEqual([{ threadId: T, input: input("skip the snapshots"), expectedTurnId: "turn-1", clientUserMessageId: expect.any(String) }]);
    expect(calls("turn/start")).toEqual([]);
  });

  it("waits until the agent has read it, and is then the transcript's", async () => {
    store.addToTurn(T, "skip the snapshots", null);
    expect(waiting()).toEqual(["skip the snapshots"]);
    await flush();
    expect(waiting()).toEqual(["skip the snapshots"]);
    readBy("turn-1", calls("turn/steer")[0]);
    expect(waiting()).toEqual([]);
    ended("turn-1");
    expect(returned()).toBe("");
    expect(notices()).toEqual([]);
  });

  it("is told apart from another of the same text", async () => {
    store.addToTurn(T, "again", null);
    store.addToTurn(T, "again", null);
    await flush();
    const [first, second] = calls("turn/steer");
    expect(first.clientUserMessageId).not.toBe(second.clientUserMessageId);
    readBy("turn-1", first);
    expect(waiting()).toEqual(["again"]);
  });

  it("goes in while the turn waits for an approval, and stays there through the answer", async () => {
    emit("thread/status/changed", { threadId: T, status: { type: "active", activeFlags: ["waitingOnApproval"] } });
    store.addToTurn(T, "use pnpm", null);
    await flush();
    expect(calls("turn/steer")).toHaveLength(1);
    emit("thread/status/changed", { threadId: T, status: { type: "active", activeFlags: [] } });
    expect(waiting()).toEqual(["use pnpm"]);
    readBy("turn-1", calls("turn/steer")[0]);
    expect(waiting()).toEqual([]);
  });

  it("belongs to its own session only", async () => {
    store.addToTurn(T, "for t1", null);
    await flush();
    expect(waiting("t2")).toEqual([]);
    started("turn-x", "t2");
    ended("turn-x", "interrupted", "t2");
    expect(waiting()).toEqual(["for t1"]);
    expect(returned("t2")).toBe("");
  });
});

describe("a message that comes too late for the turn", () => {
  beforeEach(() => started("turn-1"));

  it("starts the next turn, on the model chosen when it was sent", async () => {
    replies["turn/steer"] = refuse(NO_TURN);
    store.addToTurn(T, "one more thing", "gpt-5");
    ended("turn-1");
    await flush();
    const [steer] = calls("turn/steer");
    expect(calls("turn/start")).toEqual([{ threadId: T, input: input("one more thing"), model: "gpt-5", clientUserMessageId: steer.clientUserMessageId }]);
    expect(waiting()).toEqual(["one more thing"]);
    started("turn-next");
    readBy("turn-next", steer);
    expect(waiting()).toEqual([]);
    expect(returned()).toBe("");
  });

  it("starts it as well when the refusal is heard before the end of the turn", async () => {
    replies["turn/steer"] = refuse(NO_TURN);
    store.addToTurn(T, "one more thing", null);
    await flush();
    ended("turn-1");
    expect(calls("turn/start")).toHaveLength(1);
    expect(waiting()).toEqual(["one more thing"]);
  });

  it("goes to the turn that runs now, when another one has begun", async () => {
    const answer = deferred();
    replies["turn/steer"] = () => answer.promise;
    store.addToTurn(T, "one more thing", null);
    ended("turn-1");
    started("turn-2");
    replies["turn/steer"] = (p) => ({ turnId: p.expectedTurnId });
    answer.reject(refusal("turn/steer: expected active turn id `turn-1` but found `turn-2`"));
    await flush();
    expect(calls("turn/steer").map((p) => p.expectedTurnId)).toEqual(["turn-1", "turn-2"]);
    expect(calls("turn/start")).toEqual([]);
  });

  it("does not start a turn after a stop, but comes back", async () => {
    replies["turn/steer"] = refuse(NO_TURN);
    store.addToTurn(T, "one more thing", null);
    store.interrupt(T);
    ended("turn-1", "interrupted");
    await flush();
    expect(calls("turn/start")).toEqual([]);
    expect(waiting()).toEqual([]);
    expect(returned()).toBe("one more thing");
  });

  it("comes back when the turn started for it is over before the agent has read it", async () => {
    replies["turn/steer"] = refuse(NO_TURN);
    const answer = deferred();
    replies["turn/start"] = () => answer.promise;
    store.addToTurn(T, "one more thing", null);
    ended("turn-1");
    await flush();
    started("turn-next");
    ended("turn-next", "failed");
    answer.resolve({ turn: { id: "turn-next" } });
    await flush();
    expect(waiting()).toEqual([]);
    expect(returned()).toBe("one more thing");
  });

  it("comes back with the reason when the next turn cannot be started either", async () => {
    replies["turn/steer"] = refuse(NO_TURN);
    replies["turn/start"] = refuse("turn/start: quota exhausted");
    store.addToTurn(T, "one more thing", null);
    ended("turn-1");
    await flush();
    expect(waiting()).toEqual([]);
    expect(returned()).toBe("one more thing");
    expect(read(() => store.useError(T))).toContain("quota exhausted");
  });
});

describe("a turn that is over before the agent has read the message", () => {
  beforeEach(() => started("turn-1"));

  it.each(["interrupted", "failed"])("gives every message back, in order, when it is %s", async (status) => {
    store.addToTurn(T, "first", null);
    store.addToTurn(T, "second", null);
    await flush();
    ended("turn-1", status);
    expect(waiting()).toEqual([]);
    expect(returned()).toBe("first\nsecond");
    expect(notices()).toHaveLength(1);
    expect(calls("turn/start")).toEqual([]);
  });

  it("gives it back when the server's yes is heard after the end of the turn", async () => {
    const answer = deferred();
    replies["turn/steer"] = () => answer.promise;
    store.addToTurn(T, "late yes", null);
    ended("turn-1", "interrupted");
    expect(waiting()).toEqual(["late yes"]);
    answer.resolve({ turnId: "turn-1" });
    await flush();
    expect(waiting()).toEqual([]);
    expect(returned()).toBe("late yes");
  });

  it("gives it back when the thread is closed", async () => {
    store.addToTurn(T, "anyone there?", null);
    await flush();
    emit("thread/closed", { threadId: T });
    expect(returned()).toBe("anyone there?");
  });

  it("does not send it as well, when a refusal is heard after it was given back", async () => {
    const answer = deferred();
    replies["turn/steer"] = () => answer.promise;
    store.addToTurn(T, "anyone there?", null);
    emit("thread/closed", { threadId: T });
    answer.reject(refusal(NO_TURN));
    await flush();
    expect(returned()).toBe("anyone there?");
    expect(calls("turn/start")).toEqual([]);
  });

  it("keeps it for its session until that one takes it, once", async () => {
    store.addToTurn(T, "mine", null);
    await flush();
    ended("turn-1", "interrupted");
    expect(returned("t2")).toBe("");
    expect(store.takeReturned(T)).toBe("mine");
    expect(store.takeReturned(T)).toBe("");
    expect(returned()).toBe("");
  });

  it("gives it back with the server's reason when the message is refused for good", async () => {
    replies["turn/steer"] = refuse("turn/steer: input is too large");
    store.addToTurn(T, "a novel", null);
    await flush();
    expect(returned()).toBe("a novel");
    expect(read(() => store.useError(T))).toContain("input is too large");
    expect(read(() => store.useThread(T))!.state).toBe("running");
  });
});

describe("a turn that takes no message", () => {
  it("lets it wait for the end of a compaction, then starts a turn with it", async () => {
    started("turn-c");
    replies["turn/steer"] = refuse("turn/steer: cannot steer a compact turn", COMPACTING);
    store.addToTurn(T, "then the tests", null);
    await flush();
    expect(waiting()).toEqual(["then the tests"]);
    expect(calls("turn/start")).toEqual([]);
    ended("turn-c");
    await flush();
    expect(calls("turn/start").map((p) => p.input)).toEqual([input("then the tests")]);
  });

  it("starts one turn for two of them: the second goes into it", async () => {
    started("turn-c");
    replies["turn/steer"] = refuse("turn/steer: cannot steer a compact turn", COMPACTING);
    store.addToTurn(T, "one", null);
    store.addToTurn(T, "two", null);
    await flush();
    replies["turn/steer"] = (p) => ({ turnId: p.expectedTurnId });
    ended("turn-c");
    await flush();
    started("turn-next");
    await flush();
    expect(calls("turn/start").map((p) => p.input)).toEqual([input("one")]);
    expect(calls("turn/steer").pop()).toMatchObject({ input: input("two"), expectedTurnId: "turn-next" });
  });
});

describe("a turn that is only starting", () => {
  it("gets the message once its id is known", async () => {
    await store.sendTurn(T, "do it", null);
    store.addToTurn(T, "and quickly", null);
    await flush();
    expect(calls("turn/steer")).toEqual([]);
    expect(waiting()).toEqual(["and quickly"]);
    started("turn-9");
    await flush();
    expect(calls("turn/steer")).toMatchObject([{ input: input("and quickly"), expectedTurnId: "turn-9" }]);
  });

  it("gives both messages back, in order, when it does not start", async () => {
    const answer = deferred();
    replies["turn/start"] = () => answer.promise;
    const sent = store.sendTurn(T, "do it", null);
    store.addToTurn(T, "and quickly", null);
    answer.reject(refusal("turn/start: quota exhausted"));
    expect(await sent).toBe(false);
    expect(returned()).toBe("do it\nand quickly");
    expect(waiting()).toEqual([]);
  });

  it("is the running turn after all, when the server put the message into that one", async () => {
    started("turn-1");
    replies["turn/steer"] = refuse(NO_TURN);
    replies["turn/start"] = () => ({ turn: { id: "turn-1" } });
    store.addToTurn(T, "one more thing", null);
    await flush();
    // No `turn/started` follows; the next message and a stop must still find the turn.
    store.interrupt(T);
    expect(calls("turn/interrupt")).toEqual([{ threadId: T, turnId: "turn-1" }]);
  });
});
