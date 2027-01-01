import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/transport", () => ({ transport: { start: vi.fn(), send: vi.fn(), stop: vi.fn() } }));

import { CodexRpc, RpcError } from "../src/lib/rpc";
import { transport, type TransportHandlers } from "../src/lib/transport";

const start = vi.mocked(transport.start);
const send = vi.mocked(transport.send);
const stop = vi.mocked(transport.stop);

const INFO = { codex_bin: "/bin/hcodex", codex_home: null, pid: 7 };

/** What the server would write, handed to the client the way the transport does. */
let fromServer: (message: unknown) => Promise<void>;
let handlers: TransportHandlers;
const sent = () => send.mock.calls.map(([line]) => JSON.parse(line));

async function connected(): Promise<CodexRpc> {
  const rpc = new CodexRpc();
  await rpc.start();
  return rpc;
}

beforeEach(() => {
  start.mockImplementation(async (h) => {
    handlers = h;
    fromServer = async (message) => {
      await (h.onLine(typeof message === "string" ? message : JSON.stringify(message)) as unknown as Promise<void>);
    };
    return INFO;
  });
  send.mockResolvedValue(undefined);
  stop.mockResolvedValue(undefined);
});

describe("request", () => {
  it("writes one JSON line per request, with ids that count up and empty params by default", async () => {
    const rpc = await connected();
    void rpc.request("thread/list");
    void rpc.request("thread/read", { threadId: "t1" });
    expect(sent()).toEqual([
      { id: 1, method: "thread/list", params: {} },
      { id: 2, method: "thread/read", params: { threadId: "t1" } },
    ]);
    expect(send.mock.calls[0][0]).not.toContain("\n");
  });

  it("resolves with the result of the response that carries its id, in any order", async () => {
    const rpc = await connected();
    const first = rpc.request<string>("a");
    const second = rpc.request<string>("b");
    await fromServer({ id: 2, result: "second" });
    await fromServer({ id: 1, result: "first" });
    await expect(first).resolves.toBe("first");
    await expect(second).resolves.toBe("second");
  });

  it("rejects with the server's error: code, data, and a message that names the method", async () => {
    const rpc = await connected();
    const call = rpc.request("thread/fork", { threadId: "t1" });
    await fromServer({ id: 1, error: { code: -32600, message: "no rollout found", data: { threadId: "t1" } } });
    const error = (await call.catch((e) => e)) as RpcError;
    expect(error).toBeInstanceOf(RpcError);
    expect(error.code).toBe(-32600);
    expect(error.message).toBe("thread/fork: no rollout found");
    expect(error.data).toEqual({ threadId: "t1" });
  });

  it("answers each id once: a second response to it is ignored", async () => {
    const rpc = await connected();
    const call = rpc.request<number>("a");
    await fromServer({ id: 1, result: 1 });
    await fromServer({ id: 1, error: { code: 1, message: "late" } });
    await expect(call).resolves.toBe(1);
  });

  it("ignores a response to an id it never sent", async () => {
    await connected();
    await expect(fromServer({ id: 99, result: "stray" })).resolves.toBeUndefined();
  });

  it("rejects when the line cannot be written, with an Error whatever was thrown", async () => {
    const rpc = await connected();
    send.mockRejectedValueOnce("app-server not connected");
    const error = (await rpc.request("a").catch((e) => e)) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe("app-server not connected");

    const failure = new Error("pipe closed");
    send.mockRejectedValueOnce(failure);
    await expect(rpc.request("b")).rejects.toBe(failure);
  });

  it("forgets a request that was never written", async () => {
    const rpc = await connected();
    send.mockRejectedValueOnce(new Error("pipe closed"));
    await rpc.request("a").catch(() => {});
    // Nothing waits for id 1 any more, so this resolves nothing and throws nothing.
    await expect(fromServer({ id: 1, result: "late" })).resolves.toBeUndefined();
  });
});

describe("notify", () => {
  it("sends a message without an id, and without params when none are given", async () => {
    const rpc = await connected();
    await rpc.notify("initialized");
    await rpc.notify("thread/unsubscribe", { threadId: "t1" });
    expect(sent()).toEqual([{ method: "initialized" }, { method: "thread/unsubscribe", params: { threadId: "t1" } }]);
  });
});

describe("notifications from the server", () => {
  it("reach the handlers of their method, and no other", async () => {
    const rpc = await connected();
    const turn = vi.fn();
    const item = vi.fn();
    rpc.onNotification("turn/started", turn);
    rpc.onNotification("item/started", item);

    await fromServer({ method: "turn/started", params: { threadId: "t1" } });

    expect(turn).toHaveBeenCalledExactlyOnceWith({ threadId: "t1" }, "turn/started");
    expect(item).not.toHaveBeenCalled();
  });

  it("reach every handler of the same method", async () => {
    const rpc = await connected();
    const a = vi.fn();
    const b = vi.fn();
    rpc.onNotification("turn/completed", a);
    rpc.onNotification("turn/completed", b);
    await fromServer({ method: "turn/completed", params: {} });
    expect(a).toHaveBeenCalledOnce();
    expect(b).toHaveBeenCalledOnce();
  });

  it("stop reaching a handler once it unsubscribes", async () => {
    const rpc = await connected();
    const one = vi.fn();
    const other = vi.fn();
    const offOne = rpc.onNotification("turn/started", one);
    rpc.onNotification("turn/started", other);
    offOne();
    await fromServer({ method: "turn/started", params: {} });
    expect(one).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledOnce();
  });

  it("treat a null id as no id", async () => {
    const rpc = await connected();
    const handler = vi.fn();
    rpc.onNotification("thread/closed", handler);
    await fromServer({ id: null, method: "thread/closed", params: { threadId: "t1" } });
    expect(handler).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("requests from the server", () => {
  it("are answered with what the handler returns, under the server's id", async () => {
    const rpc = await connected();
    const handler = vi.fn(async () => ({ decision: "accept" }));
    rpc.onServerRequest("item/commandExecution/requestApproval", handler);

    await fromServer({ id: "srv-3", method: "item/commandExecution/requestApproval", params: { threadId: "t1" } });

    expect(handler).toHaveBeenCalledExactlyOnceWith({ threadId: "t1" }, "srv-3");
    expect(sent()).toEqual([{ id: "srv-3", result: { decision: "accept" } }]);
  });

  it("are refused with -32601 when nothing handles the method, so the server does not wait", async () => {
    await connected();
    await fromServer({ id: 4, method: "item/tool/requestUserInput", params: {} });
    expect(sent()).toEqual([{ id: 4, error: { code: -32601, message: "unhandled server request item/tool/requestUserInput" } }]);
  });

  it('go to the handler of "*" with their name when they have none of their own', async () => {
    const rpc = await connected();
    const any = vi.fn((_params: unknown, _id: number | string, method: string) => `any ${method}`);
    rpc.onServerRequest("*", any);
    rpc.onServerRequest("known", () => "own");
    await fromServer({ id: 7, method: "known", params: {} });
    await fromServer({ id: 8, method: "item/hologram", params: { threadId: "t1" } });
    expect(any).toHaveBeenCalledExactlyOnceWith({ threadId: "t1" }, 8, "item/hologram");
    expect(sent()).toEqual([
      { id: 7, result: "own" },
      { id: 8, result: "any item/hologram" },
    ]);
  });

  it("are answered with -32000 when the handler throws", async () => {
    const rpc = await connected();
    rpc.onServerRequest("item/fileChange/requestApproval", () => {
      throw new Error("window closed");
    });
    await fromServer({ id: 5, method: "item/fileChange/requestApproval", params: {} });
    expect(sent()).toEqual([{ id: 5, error: { code: -32000, message: "Error: window closed" } }]);
  });

  it("are handled by the last handler registered for the method", async () => {
    const rpc = await connected();
    rpc.onServerRequest("x", () => "old");
    rpc.onServerRequest("x", () => "new");
    await fromServer({ id: 6, method: "x" });
    expect(sent()).toEqual([{ id: 6, result: "new" }]);
  });
});

describe("a line that is not JSON", () => {
  it("is logged and dropped", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await connected();
    await fromServer("Listening on stdio");
    expect(warn).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("start and stop", () => {
  it("spawns the server once, however many callers ask", async () => {
    const rpc = new CodexRpc();
    const [a, b] = await Promise.all([rpc.start(), rpc.start()]);
    expect(a).toBe(INFO);
    expect(b).toBe(INFO);
    await rpc.start();
    expect(start).toHaveBeenCalledOnce();
    // The handlers and nothing else: the page names no program and no home.
    expect(start.mock.calls[0]).toHaveLength(1);
  });

  it("can be tried again after a failed start", async () => {
    const rpc = new CodexRpc();
    start.mockRejectedValueOnce(new Error("hcodex not found"));
    await expect(rpc.start()).rejects.toThrow("hcodex not found");
    await expect(rpc.start()).resolves.toBe(INFO);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("starts the server again after a stop", async () => {
    const rpc = await connected();
    await rpc.stop();
    expect(stop).toHaveBeenCalledOnce();
    await rpc.start();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("passes the server's log lines and its exit to whoever listens, until they stop listening", async () => {
    const rpc = await connected();
    const log = vi.fn();
    const exit = vi.fn();
    const offLog = rpc.onLog(log);
    const offExit = rpc.onExit(exit);

    handlers.onLog("warn: slow model list");
    handlers.onExit();
    expect(log).toHaveBeenCalledExactlyOnceWith("warn: slow model list");
    expect(exit).toHaveBeenCalledOnce();

    offLog();
    offExit();
    handlers.onLog("again");
    handlers.onExit();
    expect(log).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledOnce();
  });

  it("ends what is still waited for with an error when the server exits, before it tells who listens", async () => {
    const rpc = await connected();
    const order: string[] = [];
    const waited = Promise.allSettled([rpc.request("turn/start"), rpc.request("thread/list")]).then((results) => {
      order.push("ended");
      return results;
    });
    rpc.onExit(() => order.push("told"));
    handlers.onExit();
    const results = await waited;
    expect(results.map((r) => (r.status === "rejected" ? (r.reason as Error).message : "answered"))).toEqual([
      "turn/start: app-server exited before it answered",
      "thread/list: app-server exited before it answered",
    ]);
    expect(order).toEqual(["told", "ended"]);
    // A line that comes late for one of them finds nobody waiting.
    await fromServer({ id: 1, result: "late" });
  });
});

describe("initialize", () => {
  const client = { name: "hcodex-app", title: "hcodex", version: "0.1.0" };

  it("does the handshake once: the request, then the `initialized` notification", async () => {
    const rpc = await connected();
    const first = rpc.initialize(client);
    const second = rpc.initialize(client);
    expect(second).toBe(first);

    await fromServer({ id: 1, result: { userAgent: "hcodex/0.1.7" } });
    await expect(first).resolves.toEqual({ userAgent: "hcodex/0.1.7" });

    expect(sent()).toEqual([
      { id: 1, method: "initialize", params: { clientInfo: client, capabilities: { experimentalApi: true, requestAttestation: false } } },
      { method: "initialized" },
    ]);
  });

  it("does not announce `initialized` when the server refused, and can be tried again", async () => {
    const rpc = await connected();
    const first = rpc.initialize(client);
    await fromServer({ id: 1, error: { code: -32600, message: "unsupported client" } });
    await expect(first).rejects.toThrow("initialize: unsupported client");
    expect(sent()).toHaveLength(1);

    const second = rpc.initialize(client);
    expect(second).not.toBe(first);
    await fromServer({ id: 2, result: {} });
    await expect(second).resolves.toEqual({});
  });

  it("does the handshake again after a stop", async () => {
    const rpc = await connected();
    const first = rpc.initialize(client);
    await fromServer({ id: 1, result: {} });
    await first;
    await rpc.stop();
    await rpc.start();
    const again = rpc.initialize(client);
    expect(again).not.toBe(first);
    expect(sent().filter((m) => m.method === "initialize")).toHaveLength(2);
  });
});
