import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import type { Transport, TransportHandlers } from "../src/lib/transport";

/** A stand-in for the browser's WebSocket that records what the transport does with it. */
class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket;
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  send(line: string) {
    this.sent.push(line);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
}

const handlers = (): TransportHandlers & { lines: string[]; logs: string[]; exits: number } => {
  const h = { lines: [] as string[], logs: [] as string[], exits: 0, onLine: (l: string) => h.lines.push(l), onLog: (l: string) => h.logs.push(l), onExit: () => h.exits++ };
  return h as never;
};

/** The module picks its transport once, at import: load it under the globals a test set up. */
async function load(): Promise<{ transport: Transport; inTauri: boolean }> {
  vi.resetModules();
  return import("../src/lib/transport");
}

describe("in a browser (no Tauri shell)", () => {
  const browser = (search = "") => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("location", { host: "localhost:1421", search });
    vi.stubGlobal("WebSocket", FakeSocket);
  };

  it("is the WebSocket transport", async () => {
    browser();
    expect((await load()).inTauri).toBe(false);
  });

  it("connects to the dev server's /codex-ws on the page's own host", async () => {
    browser();
    const { transport } = await load();
    const started = transport.start(handlers());
    expect(FakeSocket.last.url).toBe("ws://localhost:1421/codex-ws");
    FakeSocket.last.open();
    expect(await started).toEqual({ codex_bin: "ws://localhost:1421/codex-ws", codex_home: null, pid: 0 });
  });

  it("connects to the endpoint named in ?ws= instead", async () => {
    browser("?cwd=F%3A%2Fwork&ws=ws%3A%2F%2F127.0.0.1%3A4599");
    const { transport } = await load();
    void transport.start(handlers());
    expect(FakeSocket.last.url).toBe("ws://127.0.0.1:4599");
  });

  it("fails with where it tried and where the setup is described, when the server is not there", async () => {
    browser();
    const { transport } = await load();
    const started = transport.start(handlers());
    FakeSocket.last.onerror?.();
    await expect(started).rejects.toThrow("cannot reach app-server at ws://localhost:1421/codex-ws (see src/lib/transport.ts for the browser setup)");
  });

  it("hands every message to the client as a string, and reports the close as the server's exit", async () => {
    browser();
    const { transport } = await load();
    const h = handlers();
    void transport.start(h);
    FakeSocket.last.open();
    FakeSocket.last.onmessage?.({ data: '{"method":"turn/started"}' });
    FakeSocket.last.onmessage?.({ data: 42 });
    expect(h.lines).toEqual(['{"method":"turn/started"}', "42"]);
    expect(h.exits).toBe(0);
    FakeSocket.last.onclose?.();
    expect(h.exits).toBe(1);
  });

  it("refuses to send before it was started", async () => {
    browser();
    const { transport } = await load();
    await expect(transport.send("{}")).rejects.toThrow("app-server not connected");
  });

  it("refuses to send while the socket is still connecting", async () => {
    browser();
    const { transport } = await load();
    void transport.start(handlers());
    await expect(transport.send("{}")).rejects.toThrow("app-server not connected");
    expect(FakeSocket.last.sent).toEqual([]);
  });

  it("sends a line once the socket is open", async () => {
    browser();
    const { transport } = await load();
    void transport.start(handlers());
    FakeSocket.last.open();
    await transport.send('{"id":1,"method":"initialize"}');
    expect(FakeSocket.last.sent).toEqual(['{"id":1,"method":"initialize"}']);
  });

  it("closes the socket on stop and sends nothing afterwards", async () => {
    browser();
    const { transport } = await load();
    void transport.start(handlers());
    const socket = FakeSocket.last;
    socket.open();
    await transport.stop();
    expect(socket.closed).toBe(true);
    await expect(transport.send("{}")).rejects.toThrow("app-server not connected");
  });

  it("stops without having started", async () => {
    browser();
    const { transport } = await load();
    await expect(transport.stop()).resolves.toBeUndefined();
  });

  it("takes the workspace from ?cwd=, decoded", async () => {
    browser("?cwd=F%3A%2FPROJECT%20GIT%2Fd%E1%BB%B1%20%C3%A1n");
    const { transport } = await load();
    expect(await transport.defaultCwd()).toBe("F:/PROJECT GIT/dự án");
  });

  it("names no start folder when the page names no workspace: the app opens the one of last time", async () => {
    browser();
    const { transport } = await load();
    expect(await transport.defaultCwd()).toBe("");
  });

  it("has no window to hold open or close: the browser asks by itself", async () => {
    browser();
    const { transport } = await load();
    const asked = vi.fn();
    transport.setUnsaved(true);
    transport.onCloseRequest(asked)();
    transport.closeWindow();
    expect(asked).not.toHaveBeenCalled();
  });

  it("is in front while the page has the focus, and leaves notifications to the desktop app", async () => {
    browser();
    vi.stubGlobal("document", { hasFocus: () => false });
    const { transport } = await load();
    expect(await transport.inFront()).toBe(false);
    vi.stubGlobal("document", { hasFocus: () => true });
    expect(await transport.inFront()).toBe(true);
    const clicked = vi.fn();
    transport.onNotificationClick(clicked)();
    transport.notify({ threadId: "t1", title: "Finished: A", body: "" });
    expect(clicked).not.toHaveBeenCalled();
  });

  it("has nowhere to write the frontend log, and does not mind", async () => {
    browser();
    const { transport } = await load();
    expect(() => transport.log("error", "boom")).not.toThrow();
  });
});

describe("in the desktop app (Tauri shell)", () => {
  type Listener = (e: { payload: string }) => void;
  let listeners: Record<string, Listener>;
  let unlistened: string[];
  let invoke: Mock<(command: string, args?: unknown) => Promise<unknown>>;

  async function desktop() {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const mod = await load();
    // The mocks the freshly loaded module sees.
    invoke = vi.mocked((await import("@tauri-apps/api/core")).invoke) as unknown as typeof invoke;
    const listen = vi.mocked((await import("@tauri-apps/api/event")).listen);
    listeners = {};
    unlistened = [];
    listen.mockImplementation((async (event: string, cb: Listener) => {
      listeners[event] = cb;
      return () => unlistened.push(event);
    }) as never);
    invoke.mockResolvedValue(undefined);
    return mod;
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("is the Tauri transport", async () => {
    expect((await desktop()).inTauri).toBe(true);
  });

  it("listens to the backend's three events, then asks it to spawn the server", async () => {
    const { transport } = await desktop();
    const info = { codex_bin: "C:/Users/me/.hcodex/bin/hcodex.exe", codex_home: null, pid: 4242 };
    invoke.mockResolvedValue(info);
    expect(await transport.start(handlers())).toEqual(info);
    expect(Object.keys(listeners).sort()).toEqual(["codex-exit", "codex-log", "codex-rpc"]);
    // No arguments: which program to run is the backend's decision, not something a page can name.
    expect(invoke).toHaveBeenCalledExactlyOnceWith("start_server");
  });

  it("routes the server's lines, its stderr and its exit to the three handlers", async () => {
    const { transport } = await desktop();
    const h = handlers();
    await transport.start(h);
    listeners["codex-rpc"]({ payload: '{"id":1,"result":{}}' });
    listeners["codex-log"]({ payload: "warn: slow" });
    listeners["codex-exit"]({ payload: "" });
    expect(h.lines).toEqual(['{"id":1,"result":{}}']);
    expect(h.logs).toEqual(["warn: slow"]);
    expect(h.exits).toBe(1);
  });

  it("sends a line through the backend", async () => {
    const { transport } = await desktop();
    await transport.send('{"id":2,"method":"thread/list"}');
    expect(invoke).toHaveBeenCalledExactlyOnceWith("rpc_send", { line: '{"id":2,"method":"thread/list"}' });
  });

  it("lets a failed send reach the caller", async () => {
    const { transport } = await desktop();
    invoke.mockRejectedValue("app-server is not running");
    await expect(transport.send("{}")).rejects.toBe("app-server is not running");
  });

  it("stops listening before it stops the server, and only once", async () => {
    const { transport } = await desktop();
    await transport.start(handlers());
    await transport.stop();
    expect(unlistened.sort()).toEqual(["codex-exit", "codex-log", "codex-rpc"]);
    expect(invoke).toHaveBeenLastCalledWith("stop_server");
    await transport.stop();
    expect(unlistened).toHaveLength(3);
  });

  it("asks the backend for the folder to open", async () => {
    const { transport } = await desktop();
    invoke.mockResolvedValue("C:/Users/me/projects");
    expect(await transport.defaultCwd()).toBe("C:/Users/me/projects");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("default_cwd");
  });

  it("tells the window whether anything is unsaved, and closes it on request", async () => {
    const { transport } = await desktop();
    transport.setUnsaved(true);
    transport.setUnsaved(false);
    transport.closeWindow();
    expect(invoke.mock.calls).toEqual([["set_unsaved", { unsaved: true }], ["set_unsaved", { unsaved: false }], ["close_window"]]);
  });

  it("asks the window whether it is in front, and takes no answer for a no", async () => {
    const { transport } = await desktop();
    invoke.mockResolvedValue(true);
    expect(await transport.inFront()).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("in_front");
    invoke.mockRejectedValue("no window");
    expect(await transport.inFront()).toBe(false);
  });

  it("hands a notification to the system, and hears which one was clicked", async () => {
    const { transport } = await desktop();
    transport.notify({ threadId: "t1", title: "Finished: A", body: "Done." });
    expect(invoke).toHaveBeenCalledExactlyOnceWith("notify", { threadId: "t1", title: "Finished: A", body: "Done." });
    const clicked = vi.fn();
    const off = transport.onNotificationClick(clicked);
    listeners["notification-clicked"]({ payload: "t1" });
    expect(clicked).toHaveBeenCalledExactlyOnceWith("t1");
    off();
    await Promise.resolve();
    expect(unlistened).toEqual(["notification-clicked"]);
  });

  it("does not mind a notification the system refuses", async () => {
    const { transport } = await desktop();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    invoke.mockRejectedValue("notifications are off");
    transport.notify({ threadId: null, title: "T", body: "" });
    await Promise.resolve();
    await Promise.resolve();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  // The window closes at the second try when nobody answers the first.
  it("tells the window that a close was heard before the page asks the user", async () => {
    const { transport } = await desktop();
    const asked = vi.fn();
    const off = transport.onCloseRequest(asked);
    listeners["close-requested"]({ payload: "" });
    expect(invoke.mock.calls).toEqual([["close_heard"]]);
    expect(asked).toHaveBeenCalledOnce();
    off();
    await new Promise((done) => setTimeout(done));
    expect(unlistened).toEqual(["close-requested"]);
  });

  it("does not mind an older shell that knows nothing of this", async () => {
    const { transport } = await desktop();
    invoke.mockRejectedValue("unknown command");
    transport.onCloseRequest(() => {});
    expect(() => {
      transport.setUnsaved(true);
      transport.closeWindow();
      listeners["close-requested"]({ payload: "" });
    }).not.toThrow();
    await new Promise((done) => setTimeout(done));
  });

  it("writes the frontend log through the backend, and swallows a failure to do so", async () => {
    const { transport } = await desktop();
    invoke.mockRejectedValue(new Error("log file locked"));
    expect(() => transport.log("error", "render failed")).not.toThrow();
    expect(invoke).toHaveBeenCalledExactlyOnceWith("frontend_log", { level: "error", message: "render failed" });
    await Promise.resolve();
  });
});
