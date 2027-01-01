// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from "vitest";
import { act, fireEvent, flush, render, screen, waitFor, within } from "./dom";
import { askUser } from "../src/lib/dialog";

import type { ChatPane } from "../src/components/ChatPane";
import type { RightPane } from "../src/components/RightPane";

type ChatProps = ComponentProps<typeof ChatPane>;
type RightProps = ComponentProps<typeof RightPane>;

vi.mock("../src/lib/rpc", () => ({
  rpc: {
    request: vi.fn(),
    notify: vi.fn(),
    onNotification: vi.fn(),
    onServerRequest: vi.fn(),
    onLog: vi.fn(),
    onExit: vi.fn(),
    start: vi.fn(),
    initialize: vi.fn(),
    stop: vi.fn(),
  },
}));
vi.mock("../src/lib/transport", () => ({
  inTauri: false,
  transport: { start: vi.fn(), send: vi.fn(), stop: vi.fn(), defaultCwd: vi.fn(), log: vi.fn(), setUnsaved: vi.fn(), onCloseRequest: vi.fn(), closeWindow: vi.fn(), inFront: vi.fn(), notify: vi.fn(), onNotificationClick: vi.fn(() => () => {}) },
}));
// jsdom reports no platform; say so outright rather than depend on its user agent.
vi.mock("../src/lib/platform", async (original) => ({ ...(await original<typeof import("../src/lib/platform")>()), isWindows: false }));
// The store has its own tests. Here its hooks return what a test says the session looks like.
vi.mock("../src/lib/store", async (original) => ({
  ...(await original<typeof import("../src/lib/store")>()),
  wireStore: vi.fn(),
  resumeThread: vi.fn(),
  onSessionEvent: vi.fn(),
  markUnread: vi.fn(),
  markRead: vi.fn(),
  useThread: vi.fn(),
  useThreads: vi.fn(),
  useDiff: vi.fn(),
  useHasItems: vi.fn(),
  useAgentRows: vi.fn(),
}));

// The two heavy panes are stand-ins that keep the props the app gave them: a test reads what
// the app passed down, and calls a callback to play what the pane would do.
const chat = vi.hoisted(() => ({ props: null as ChatProps | null }));
const right = vi.hoisted(() => ({ props: null as RightProps | null }));
vi.mock("../src/components/ChatPane", () => ({
  ChatPane: (props: ChatProps) => {
    chat.props = props;
    return <div data-testid="chat-pane" />;
  },
}));
vi.mock("../src/components/RightPane", () => ({
  RightPane: (props: RightProps) => {
    right.props = props;
    return <div data-testid="right-pane" />;
  },
}));
// Monaco and xterm need a real browser. Nothing here mounts them, and nothing should load them.
vi.mock("../src/components/Editor", () => ({ Editor: () => null, useReloadOnChange: vi.fn() }));
vi.mock("../src/components/Terminal", () => ({ Terminal: () => null }));
vi.mock("../src/components/ProxiesPage", () => ({
  ProxiesPage: ({ home }: { home: string }) => <div data-testid="proxies-page">{home}</div>,
}));

import App from "../src/App";
import { rpc } from "../src/lib/rpc";
import { markRead, markUnread, onSessionEvent, resumeThread, useAgentRows, useDiff, useHasItems, useThread, useThreads, wireStore, type AgentRow, type AgentState, type SessionEvent, type ThreadMeta } from "../src/lib/store";
import { transport } from "../src/lib/transport";
import type { InitializeResponse } from "../src/protocol/InitializeResponse";
import type { Thread } from "../src/protocol/v2/Thread";

type Handler = (params: Record<string, unknown>) => unknown;

const HOME = "/home/me/.hcodex";
const CHAT_DIR = "/home/me/.hcodex/chat";
const CWD = "/work/app";
const STARTED = "pid 4242 · /usr/local/bin/hcodex";

const request = vi.mocked(rpc.request);
/** What the server answers, by method. A method without an entry fails the request. */
let routes: Record<string, Handler>;
/** The sessions `thread/list` answers with. */
let sessions: Thread[];
/** What the app subscribed with, so a test can play a log line or the server's exit. */
let server: { log: (line: string) => void; exit: () => void; closeWindow: () => void; tell: (e: SessionEvent) => void; clickNotification: (threadId: string | null) => void; offLog: Mock<() => void>; offExit: Mock<() => void> };
/** Live state of threads, as the store would report it. */
let threadStates: Record<string, AgentState>;
/** Threads that have a message by now. */
let begun: Set<string>;

const calls = (method: string) => request.mock.calls.filter(([m]) => m === method).map(([, params]) => params as Record<string, unknown>);
const last = <T,>(list: T[]): T | undefined => list[list.length - 1];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function thread(id: string, over: Partial<Thread> = {}): Thread {
  return {
    id,
    sessionId: id,
    forkedFromId: null,
    parentThreadId: null,
    preview: "",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "legacy",
    modelProvider: "hibox",
    model: "claude-opus-4",
    reasoningEffort: null,
    createdAt: 1_797_000_000,
    updatedAt: 1_797_000_000,
    recencyAt: null,
    status: { type: "notLoaded" },
    path: null,
    cwd: CWD,
    cliVersion: "0.1.7",
    originator: null,
    source: "appServer",
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: id,
    turns: [],
    ...over,
  };
}

const initResponse = (codexHome = HOME): InitializeResponse => ({ userAgent: "hcodex/0.1.7", codexHome, platformFamily: "unix", platformOs: "linux" });

/** Lets promises that are already resolved, and the timers they start, reach the app. */
const settle = () => act(flush);

const chatProps = () => chat.props!;
const rightProps = () => right.props!;
const layout = () => document.querySelector<HTMLElement>(".layout")!;
const columns = () => layout().style.gridTemplateColumns;
/** The grid without the workspace pane. jsdom may write the zero of `minmax(0, 1fr)` back as `0px`. */
const twoColumns = (side: number) => new RegExp(`^${side}px minmax\\(0(px)?, 1fr\\)$`);
const bootScreen = () => document.querySelector<HTMLElement>(".boot");
const footer = () => document.querySelector(".side-footer .ellipsis")?.textContent;
const rightHost = () => screen.getByTestId("right-pane").parentElement!;
const navRow = (label: string) => {
  const row = Array.from(document.querySelectorAll<HTMLElement>(".nav-row")).find((r) => r.textContent?.trim() === label);
  if (!row) throw new Error(`no nav row "${label}"`);
  return row;
};
const pageTitle = () => document.querySelector(".page .chat-title")?.textContent ?? null;
const sessionRow = (title: string) => {
  const row = Array.from(document.querySelectorAll<HTMLElement>(".session-row")).find((r) => r.querySelector(".session-title")?.textContent === title);
  if (!row) throw new Error(`no session "${title}"`);
  return row;
};
const tabIds = () => rightProps().panes.tabs.map((t) => t.id);

/** Renders the app and waits until it is past the boot screen and the session list is in. */
async function ready() {
  const view = render(<App />);
  await screen.findByTestId("chat-pane");
  // The sidebar asks for its list from a timer it sets after this render, which a busy machine
  // may only do after the `settle` below.
  await waitFor(() => expect(calls("thread/list")).not.toHaveLength(0));
  await settle();
  return view;
}

const clickTab = async (name: "Chat" | "Code") => {
  fireEvent.click(screen.getByRole("tab", { name }));
  await settle();
};

/** Opens a saved session from the sidebar and waits for the app to take it in. */
const openSession = async (title: string) => {
  fireEvent.click(sessionRow(title));
  // Once for the resume, once for the session list it makes the sidebar fetch again.
  await settle();
  await settle();
};

beforeEach(() => {
  localStorage.clear();
  chat.props = null;
  right.props = null;
  sessions = [];
  threadStates = {};
  begun = new Set();
  // jsdom has no pointer capture; the resizers ask for it.
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();

  server = { log: () => {}, exit: () => {}, closeWindow: () => {}, tell: () => {}, clickNotification: () => {}, offLog: vi.fn<() => void>(), offExit: vi.fn<() => void>() };
  vi.mocked(rpc.onLog).mockImplementation((handler) => {
    server.log = handler;
    return server.offLog;
  });
  vi.mocked(rpc.onExit).mockImplementation((handler) => {
    server.exit = handler;
    return server.offExit;
  });
  vi.mocked(rpc.start).mockResolvedValue({ pid: 4242, codex_bin: "/usr/local/bin/hcodex", codex_home: null });
  vi.mocked(rpc.initialize).mockResolvedValue(initResponse());
  vi.mocked(transport.defaultCwd).mockResolvedValue(CWD);
  vi.mocked(transport.onCloseRequest).mockImplementation((cb) => {
    server.closeWindow = cb;
    return () => {};
  });
  vi.mocked(transport.inFront).mockResolvedValue(true);
  vi.mocked(transport.onNotificationClick).mockImplementation((cb) => {
    server.clickNotification = cb;
    return () => {};
  });
  vi.mocked(onSessionEvent).mockImplementation((cb) => {
    server.tell = cb;
    return () => true;
  });

  routes = {
    "fs/createDirectory": () => ({}),
    "config/read": () => ({ config: { model_provider: "hibox", model: "claude-opus-4" } }),
    "model/list": ({ modelProvider }) => ({
      data: (modelProvider === "ollama" ? ["qwen3"] : ["claude-opus-4", "gpt-5"]).map((model) => ({ model })),
      nextCursor: null,
    }),
    "modelProvider/list": () => ({
      data: [
        { id: "hibox", name: "HiBox", canEdit: true, baseUrl: "https://hibox.example.dev/v1", settings: { type: "openai" } },
        { id: "ollama", name: "Ollama", canEdit: true, baseUrl: "http://localhost:11434/v1", settings: { type: "openai" } },
      ],
      defaultProviderId: "hibox",
      canChangeDefault: true,
    }),
    "thread/list": () => ({ data: sessions, nextCursor: null, backwardsCursor: null }),
  };
  request.mockImplementation(((method: string, params?: unknown) => {
    const handler = routes[method];
    if (!handler) return Promise.reject(new Error(`unexpected request ${method}`));
    return Promise.resolve(handler((params ?? {}) as Record<string, unknown>));
  }) as typeof rpc.request);

  vi.mocked(useThreads).mockReturnValue({});
  vi.mocked(useThread).mockImplementation((id) => (id && threadStates[id] ? ({ id, state: threadStates[id] } as ThreadMeta) : null));
  vi.mocked(useDiff).mockReturnValue(null);
  vi.mocked(useHasItems).mockImplementation((id) => !!id && begun.has(id));
  vi.mocked(useAgentRows).mockReturnValue([]);
  vi.mocked(resumeThread).mockImplementation(async (id) => id);
});

describe("App: starting", () => {
  it("says the server is starting until it has started", async () => {
    const start = deferred<Awaited<ReturnType<typeof rpc.start>>>();
    vi.mocked(rpc.start).mockReturnValue(start.promise);
    render(<App />);
    await settle();
    expect(bootScreen()?.classList.contains("status-booting")).toBe(true);
    expect(bootScreen()?.textContent).toBe(" hcodexstarting app-server…");
    expect(screen.queryByTestId("chat-pane")).toBeNull();
    expect(rpc.initialize).not.toHaveBeenCalled();
    // No log dump on a start that has not failed.
    expect(document.querySelector(".logs-pre")).toBeNull();
  });

  it("shows the server's process and binary while the handshake is on its way", async () => {
    const init = deferred<InitializeResponse>();
    vi.mocked(rpc.initialize).mockReturnValue(init.promise);
    render(<App />);
    await settle();
    expect(bootScreen()?.querySelector(".muted")?.textContent).toBe(STARTED);
    expect(bootScreen()?.classList.contains("status-booting")).toBe(true);
  });

  it("introduces itself to the server as hcodex-app", async () => {
    await ready();
    expect(rpc.start).toHaveBeenCalledTimes(1);
    expect(rpc.initialize).toHaveBeenCalledTimes(1);
    expect(rpc.initialize).toHaveBeenCalledWith({ name: "hcodex-app", title: "hcodex", version: "0.1.0" });
  });

  it("subscribes the store to the server's events once the handshake is done, not before", async () => {
    const init = deferred<InitializeResponse>();
    vi.mocked(rpc.initialize).mockReturnValue(init.promise);
    render(<App />);
    await settle();
    expect(wireStore).not.toHaveBeenCalled();
    init.resolve(initResponse());
    await screen.findByTestId("chat-pane");
    expect(wireStore).toHaveBeenCalledTimes(1);
  });

  it("makes sure the chat folder exists, under the hcodex home", async () => {
    await ready();
    expect(calls("fs/createDirectory")).toEqual([{ path: CHAT_DIR, recursive: true }]);
  });

  it("puts the chat folder under a Windows home with a forward slash, which Windows takes", async () => {
    vi.mocked(rpc.initialize).mockResolvedValue(initResponse("C:\\Users\\Người Dùng\\.hcodex"));
    await ready();
    expect(calls("fs/createDirectory")).toEqual([{ path: "C:\\Users\\Người Dùng\\.hcodex/chat", recursive: true }]);
  });

  it("goes on when the chat folder cannot be created, with a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    routes["fs/createDirectory"] = () => Promise.reject(new Error("read-only file system"));
    await ready();
    expect(screen.getByTestId("chat-pane")).not.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe("chat folder:");
  });

  it("reads the configuration and the models of the folder the app was started in", async () => {
    await ready();
    expect(transport.defaultCwd).toHaveBeenCalledTimes(1);
    expect(calls("config/read")).toEqual([{ cwd: CWD }]);
  });

  it("opens in Code, in the start folder, on the configured provider and model", async () => {
    await ready();
    expect(bootScreen()).toBeNull();
    expect(chatProps().kind).toBe("code");
    expect(chatProps().cwd).toBe(CWD);
    expect(chatProps().choice).toEqual({ provider: "hibox", model: "claude-opus-4" });
    expect(chatProps().catalog.providers.map((p) => [p.id, p.models])).toEqual([
      ["hibox", ["claude-opus-4", "gpt-5"]],
      ["ollama", ["qwen3"]],
    ]);
    expect(screen.getByRole("tab", { name: "Code" }).getAttribute("aria-selected")).toBe("true");
  });

  it("opens with no session, no sub-agent picked and no page", async () => {
    await ready();
    expect(chatProps().rootId).toBeNull();
    expect(rightProps().agentId).toBeNull();
    expect(rightProps().rootId).toBeNull();
    expect(pageTitle()).toBeNull();
    expect(document.querySelectorAll(".session-row.selected")).toHaveLength(0);
  });

  it("keeps the server's process and binary in the sidebar's footer", async () => {
    await ready();
    expect(footer()).toBe(STARTED);
  });

  it("lists the saved sessions of every folder in the sidebar", async () => {
    sessions = [thread("t-1", { name: "Fix login" }), thread("t-2", { name: "Viết unit test", cwd: "/work/site" })];
    await ready();
    expect(calls("thread/list")).toEqual([{ limit: 60, sortKey: "recency_at", cursor: null, searchTerm: null, modelProviders: [], cwd: null }]);
    expect(Array.from(document.querySelectorAll(".session-title")).map((t) => t.textContent)).toEqual(["Fix login", "Viết unit test"]);
  });
});

describe("App: a start that fails", () => {
  let error: MockInstance<typeof console.error>;
  beforeEach(() => {
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("shows why the server could not start, and no workspace", async () => {
    vi.mocked(rpc.start).mockRejectedValue(new Error("hcodex binary not found"));
    render(<App />);
    await settle();
    expect(bootScreen()?.classList.contains("status-error")).toBe(true);
    expect(bootScreen()?.querySelector(".muted")?.textContent).toBe("Error: hcodex binary not found");
    expect(screen.queryByTestId("chat-pane")).toBeNull();
    expect(rpc.initialize).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith("boot failed:", expect.any(Error));
  });

  it("offers to start again, by loading the page again", async () => {
    vi.mocked(rpc.start).mockRejectedValue(new Error("hcodex binary not found"));
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    render(<App />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(reload).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("shows a failure that is not an Error as it came", async () => {
    vi.mocked(rpc.start).mockRejectedValue("cannot reach app-server at ws://localhost:1420/codex-ws");
    render(<App />);
    await settle();
    expect(bootScreen()?.querySelector(".muted")?.textContent).toBe("cannot reach app-server at ws://localhost:1420/codex-ws");
  });

  it("shows why the handshake failed", async () => {
    vi.mocked(rpc.initialize).mockRejectedValue(new Error("Already initialized"));
    render(<App />);
    await settle();
    expect(bootScreen()?.classList.contains("status-error")).toBe(true);
    expect(bootScreen()?.querySelector(".muted")?.textContent).toBe("Error: Already initialized");
    expect(wireStore).not.toHaveBeenCalled();
  });

  it("shows why the configuration could not be read", async () => {
    routes["config/read"] = () => Promise.reject(new Error("config.toml: invalid TOML at line 3"));
    render(<App />);
    await settle();
    expect(bootScreen()?.querySelector(".muted")?.textContent).toBe("Error: config.toml: invalid TOML at line 3");
    expect(screen.queryByTestId("chat-pane")).toBeNull();
  });

  it("starts all the same when the models cannot be listed: the picker says which provider failed", async () => {
    routes["model/list"] = () => Promise.reject(new Error("502 Bad Gateway"));
    await ready();
    expect(chatProps().catalog.providers.map((p) => [p.id, p.models, p.error])).toEqual([
      ["hibox", ["claude-opus-4"], "Error: 502 Bad Gateway"],
      ["ollama", [], "Error: 502 Bad Gateway"],
    ]);
    expect(error).not.toHaveBeenCalled();
  });

  it("shows the server's last log lines under the error", async () => {
    const start = deferred<Awaited<ReturnType<typeof rpc.start>>>();
    vi.mocked(rpc.start).mockReturnValue(start.promise);
    render(<App />);
    await settle();
    act(() => {
      server.log("listening on stdio");
      server.log("error: lỗi đọc cấu hình ~/.hcodex/config.toml");
    });
    expect(document.querySelector(".logs-pre")).toBeNull();
    start.reject(new Error("exited with code 1"));
    await settle();
    expect(document.querySelector(".logs-pre")?.textContent).toBe("listening on stdio\nerror: lỗi đọc cấu hình ~/.hcodex/config.toml");
  });

  it("shows the last thirty of many log lines", async () => {
    vi.mocked(rpc.start).mockRejectedValue(new Error("exited"));
    render(<App />);
    await settle();
    act(() => {
      for (let i = 1; i <= 250; i++) server.log(`line ${i}`);
    });
    const lines = document.querySelector(".logs-pre")!.textContent!.split("\n");
    expect(lines).toHaveLength(30);
    expect(lines[0]).toBe("line 221");
    expect(lines[29]).toBe("line 250");
  });

  it("shows an empty log box when the server said nothing", async () => {
    vi.mocked(rpc.start).mockRejectedValue(new Error("exited"));
    render(<App />);
    await settle();
    expect(document.querySelector(".logs-pre")?.textContent).toBe("");
  });
});

describe("App: a server that starts and says nothing", () => {
  const said = () => bootScreen()?.textContent ?? "";
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is given 30 seconds, then the screen says so and offers its log and Restart", async () => {
    vi.mocked(rpc.initialize).mockReturnValue(new Promise(() => {}));
    render(<App />);
    await pass(0);
    act(() => server.log("đang đợi khoá của tệp cấu hình"));
    await pass(29_999);
    expect(said()).not.toContain("has not answered");
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    await pass(1);
    expect(said()).toContain("hcodex started but has not answered for 30 seconds.");
    expect(document.querySelector(".logs-pre")!.textContent).toBe("đang đợi khoá của tệp cấu hình");
    expect(screen.getByRole("button", { name: "Restart" })).toBeTruthy();
    // It is not taken for a failure: the answer may still come.
    expect(bootScreen()!.classList.contains("status-booting")).toBe(true);
  });

  it("may still answer after that, and the app opens", async () => {
    const init = deferred<InitializeResponse>();
    vi.mocked(rpc.initialize).mockReturnValue(init.promise);
    render(<App />);
    await pass(31_000);
    init.resolve(initResponse());
    await pass(0);
    expect(bootScreen()).toBeNull();
    expect(screen.queryByTestId("chat-pane")).not.toBeNull();
  });

  it("is not blamed once it has answered, however long the rest of the start takes", async () => {
    routes["config/read"] = () => new Promise(() => {});
    render(<App />);
    await pass(60_000);
    expect(bootScreen()).not.toBeNull();
    expect(said()).not.toContain("has not answered");
  });
});

describe("App: the server going away", () => {
  it("replaces the workspace with an error when the server exits", async () => {
    await ready();
    act(() => server.log("panic: connection reset"));
    act(() => server.exit());
    expect(bootScreen()?.classList.contains("status-error")).toBe(true);
    expect(bootScreen()?.querySelector(".muted")?.textContent).toBe("app-server exited");
    expect(document.querySelector(".logs-pre")?.textContent).toBe("panic: connection reset");
    expect(screen.queryByTestId("chat-pane")).toBeNull();
    expect(document.querySelector(".layout")).toBeNull();
  });

  it("offers Restart there, and none while the app is still starting or once it runs", async () => {
    const init = deferred<InitializeResponse>();
    vi.mocked(rpc.initialize).mockReturnValue(init.promise);
    render(<App />);
    await settle();
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    await act(async () => init.resolve(initResponse()));
    await settle();
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    act(() => server.exit());
    expect(screen.getByRole("button", { name: "Restart" })).toBeTruthy();
  });

  it("starts where there is no storage to read: nothing is remembered, and that is all", async () => {
    const refuse = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    await ready();
    expect(chatProps().cwd).toBe(CWD);
    expect(tabIds()).toEqual(["changes", "files", "terminal-1"]);
    expect(columns()).toContain("252px");
  });

  it("says the server exited when it does so during the start", async () => {
    const init = deferred<InitializeResponse>();
    vi.mocked(rpc.initialize).mockReturnValue(init.promise);
    render(<App />);
    await settle();
    act(() => server.exit());
    expect(bootScreen()?.classList.contains("status-error")).toBe(true);
    expect(bootScreen()?.querySelector(".muted")?.textContent).toBe("app-server exited");
  });

  it("listens for log lines and the exit once, and stops when it is closed", async () => {
    const view = await ready();
    expect(rpc.onLog).toHaveBeenCalledTimes(1);
    expect(rpc.onExit).toHaveBeenCalledTimes(1);
    expect(server.offLog).not.toHaveBeenCalled();
    view.unmount();
    expect(server.offLog).toHaveBeenCalledTimes(1);
    expect(server.offExit).toHaveBeenCalledTimes(1);
  });
});

describe("App: Chat and Code", () => {
  it("switches the conversation to the chat folder on Chat", async () => {
    await ready();
    await clickTab("Chat");
    expect(chatProps().kind).toBe("chat");
    expect(chatProps().cwd).toBe(CHAT_DIR);
    expect(rightProps().kind).toBe("chat");
    expect(screen.getByRole("tab", { name: "Chat" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "New chat" })).not.toBeNull();
  });

  it("lists the chat history, asked for by the chat folder", async () => {
    await ready();
    await clickTab("Chat");
    expect(last(calls("thread/list"))).toEqual({ limit: 60, sortKey: "recency_at", cursor: null, searchTerm: null, modelProviders: [], cwd: CHAT_DIR });
    expect(document.querySelector(".side-heading .grow")?.textContent).toBe("History");
  });

  it("keeps the workspace pane on the code folder while in Chat", async () => {
    await ready();
    await clickTab("Chat");
    expect(rightProps().cwd).toBe(CWD);
  });

  it("goes back to the workspace on Code", async () => {
    await ready();
    await clickTab("Chat");
    await clickTab("Code");
    expect(chatProps().kind).toBe("code");
    expect(chatProps().cwd).toBe(CWD);
    expect(screen.getByRole("button", { name: "New session" })).not.toBeNull();
  });

  it("keeps the open session of each mode while the other is shown", async () => {
    await ready();
    act(() => chatProps().onRootChange("code-thread"));
    await clickTab("Chat");
    expect(chatProps().rootId).toBeNull();
    act(() => chatProps().onRootChange("chat-thread"));
    expect(chatProps().rootId).toBe("chat-thread");
    await clickTab("Code");
    expect(chatProps().rootId).toBe("code-thread");
    expect(rightProps().rootId).toBe("code-thread");
    await clickTab("Chat");
    expect(chatProps().rootId).toBe("chat-thread");
  });

  it("forgets the sub-agent that was picked when the mode changes", async () => {
    await ready();
    act(() => chatProps().onRootChange("code-thread"));
    act(() => chatProps().onOpenAgent("sub-agent"));
    expect(rightProps().agentId).toBe("sub-agent");
    await clickTab("Chat");
    expect(rightProps().agentId).toBeNull();
    await clickTab("Code");
    expect(rightProps().agentId).toBeNull();
  });

  it("keeps the chosen model across the switch", async () => {
    await ready();
    act(() => chatProps().onChoice({ provider: "ollama", model: "qwen3" }));
    await clickTab("Chat");
    expect(chatProps().choice).toEqual({ provider: "ollama", model: "qwen3" });
  });
});

describe("App: the model of each mode", () => {
  const OLLAMA = { provider: "ollama", model: "qwen3" };
  const HIBOX = { provider: "hibox", model: "claude-opus-4" };

  // Sending on another provider would move the session there by a fork, unasked.
  it("is the open session's own again when its mode comes back", async () => {
    sessions = [
      thread("t-code", { name: "Fix login", modelProvider: "ollama", model: "qwen3" }),
      thread("t-chat", { name: "Hỏi đáp", cwd: CHAT_DIR, modelProvider: "hibox", model: "claude-opus-4" }),
    ];
    await ready();
    await openSession("Fix login");
    await clickTab("Chat");
    await openSession("Hỏi đáp");
    expect(chatProps().choice).toEqual(HIBOX);
    await clickTab("Code");
    expect(chatProps().rootId).toBe("t-code");
    expect(chatProps().choice).toEqual(OLLAMA);
    await clickTab("Chat");
    expect(chatProps().rootId).toBe("t-chat");
    expect(chatProps().choice).toEqual(HIBOX);
  });

  it("is kept as well when a session of the other mode is opened straight from the list", async () => {
    sessions = [thread("t-code", { name: "Fix login", modelProvider: "hibox", model: "claude-opus-4" })];
    await ready();
    await clickTab("Chat");
    act(() => void chatProps().onRootChange("t-chat"));
    act(() => chatProps().onChoice(OLLAMA));
    await openSession("Fix login");
    expect([chatProps().kind, chatProps().choice]).toEqual(["code", HIBOX]);
    await clickTab("Chat");
    expect(chatProps().choice).toEqual(OLLAMA);
  });

  it("is what the user picked for that session, when they changed it there", async () => {
    sessions = [thread("t-code", { name: "Fix login", modelProvider: "ollama", model: "qwen3" })];
    await ready();
    await openSession("Fix login");
    act(() => chatProps().onChoice({ provider: "hibox", model: "gpt-5" }));
    await clickTab("Chat");
    act(() => chatProps().onChoice(OLLAMA));
    await clickTab("Code");
    expect(chatProps().choice).toEqual({ provider: "hibox", model: "gpt-5" });
  });

  it("is the last one chosen anywhere where no session is open", async () => {
    sessions = [thread("t-code", { name: "Fix login", modelProvider: "ollama", model: "qwen3" })];
    await ready();
    await openSession("Fix login");
    await clickTab("Chat");
    expect(chatProps().choice).toEqual(OLLAMA);
  });
});

describe("App: the workspace pane", () => {
  it("is shown beside the conversation in Code, in three columns", async () => {
    await ready();
    expect(rightHost().className).toBe("right-host");
    expect(columns()).toBe("252px minmax(320px, 1fr) minmax(320px, 430px)");
  });

  it("is hidden, yet stays mounted, when the conversation's toggle closes it", async () => {
    await ready();
    expect(chatProps().rightOpen).toBe(true);
    act(() => chatProps().onToggleRight());
    expect(chatProps().rightOpen).toBe(false);
    expect(rightHost().className).toBe("hidden");
    expect(screen.getByTestId("right-pane")).not.toBeNull();
    expect(columns()).toMatch(twoColumns(252));
  });

  it("comes back on a second toggle", async () => {
    await ready();
    act(() => chatProps().onToggleRight());
    act(() => chatProps().onToggleRight());
    expect(chatProps().rightOpen).toBe(true);
    expect(rightHost().className).toBe("right-host");
  });

  it("is hidden in a chat without sub-agents: a chat has no workspace", async () => {
    await ready();
    await clickTab("Chat");
    expect(rightHost().className).toBe("hidden");
    expect(columns()).toMatch(twoColumns(252));
    // The conversation still holds it as open, so it is there again back in Code.
    expect(chatProps().rightOpen).toBe(true);
  });

  it("is hidden in a chat whose only agent is the main thread", async () => {
    vi.mocked(useAgentRows).mockReturnValue([{ id: "chat-thread", depth: 0 } as AgentRow]);
    await ready();
    await clickTab("Chat");
    expect(rightHost().className).toBe("hidden");
  });

  it("is shown in a chat that has sub-agents, to list them", async () => {
    vi.mocked(useAgentRows).mockReturnValue([{ id: "chat-thread", depth: 0 } as AgentRow, { id: "sub", depth: 1 } as AgentRow]);
    await ready();
    await clickTab("Chat");
    expect(rightHost().className).toBe("right-host");
    expect(columns()).toBe("252px minmax(320px, 1fr) minmax(320px, 430px)");
  });

  it("asks the store for the agents of the open session of the mode in view", async () => {
    await ready();
    act(() => chatProps().onRootChange("code-thread"));
    expect(vi.mocked(useAgentRows).mock.lastCall).toEqual(["code-thread"]);
    await clickTab("Chat");
    expect(vi.mocked(useAgentRows).mock.lastCall).toEqual([null]);
  });

  it("opens on the Agents tab when the conversation asks to show the agents", async () => {
    await ready();
    act(() => chatProps().onToggleRight());
    act(() => chatProps().onShowAgents());
    expect(chatProps().rightOpen).toBe(true);
    expect(rightHost().className).toBe("right-host");
    expect(rightProps().panes.active).toBe("agents");
  });

  it("opens without changing the workspace tab in front when a chat asks to show the agents", async () => {
    vi.mocked(useAgentRows).mockReturnValue([{ id: "chat-thread", depth: 0 } as AgentRow, { id: "sub", depth: 1 } as AgentRow]);
    await ready();
    await clickTab("Chat");
    act(() => chatProps().onToggleRight());
    act(() => chatProps().onShowAgents());
    expect(rightHost().className).toBe("right-host");
    // A chat shows its agents beside it; the tab in front of the workspace is not its business.
    expect(rightProps().panes.active).toBe("files");
  });

  it("starts with Changes, Files and one Terminal, Files in front", async () => {
    await ready();
    expect(rightProps().panes).toEqual({
      tabs: [
        { id: "changes", kind: "changes" },
        { id: "files", kind: "files" },
        { id: "terminal-1", kind: "terminal", n: 1 },
      ],
      active: "files",
    });
    expect(rightProps().files).toEqual([]);
  });

  it("starts with the tabs that were open the last time", async () => {
    localStorage.setItem(
      "hcodex.panes",
      JSON.stringify({ tabs: [{ id: "files", kind: "files" }, { id: "browser-2", kind: "browser", n: 2, url: "http://localhost:5173/" }], active: "browser-2" }),
    );
    await ready();
    expect(rightProps().panes).toEqual({
      tabs: [
        { id: "files", kind: "files" },
        { id: "browser-2", kind: "browser", n: 2, url: "http://localhost:5173/" },
      ],
      active: "browser-2",
    });
  });

  it("adds a new terminal for every pick in the + menu", async () => {
    await ready();
    act(() => rightProps().onOpenPane("terminal"));
    act(() => rightProps().onOpenPane("terminal"));
    expect(tabIds()).toEqual(["changes", "files", "terminal-1", "terminal-2", "terminal-3"]);
    expect(rightProps().panes.active).toBe("terminal-3");
  });

  it("brings Changes forward, not a second one, from the + menu", async () => {
    await ready();
    act(() => rightProps().onOpenPane("changes"));
    expect(tabIds()).toEqual(["changes", "files", "terminal-1"]);
    expect(rightProps().panes.active).toBe("changes");
  });

  it("opens the pane when a tab is picked while it is hidden", async () => {
    await ready();
    act(() => chatProps().onToggleRight());
    act(() => rightProps().onOpenPane("tasks"));
    expect(rightHost().className).toBe("right-host");
    expect(rightProps().panes.active).toBe("tasks");
  });

  it("closes a tab, moving to its neighbour", async () => {
    await ready();
    act(() => rightProps().onClosePane("files"));
    expect(tabIds()).toEqual(["changes", "terminal-1"]);
    expect(rightProps().panes.active).toBe("terminal-1");
  });

  it("takes a layout the pane sets itself", async () => {
    await ready();
    act(() => rightProps().setPanes((p) => ({ ...p, active: "terminal-1" })));
    expect(rightProps().panes.active).toBe("terminal-1");
  });

  it("remembers the tabs for the next launch", async () => {
    await ready();
    act(() => rightProps().onOpenPane("browser"));
    expect(JSON.parse(localStorage.getItem("hcodex.panes")!)).toEqual({
      tabs: [
        { id: "changes", kind: "changes" },
        { id: "files", kind: "files" },
        { id: "terminal-1", kind: "terminal", n: 1 },
        { id: "browser-1", kind: "browser", n: 1, url: "" },
      ],
      active: "browser-1",
    });
  });
});

describe("App: shortcuts of the workspace pane", () => {
  const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key, metaKey: true, ...init });

  it("brings the terminal forward on ⌘J, reusing the one that is open", async () => {
    await ready();
    expect(press("j")).toBe(false);
    expect(rightProps().panes.active).toBe("terminal-1");
    expect(tabIds()).toEqual(["changes", "files", "terminal-1"]);
  });

  it("brings Changes forward on ⇧⌘D, whose key arrives in upper case", async () => {
    await ready();
    press("D", { shiftKey: true });
    expect(rightProps().panes.active).toBe("changes");
  });

  it("brings Files forward on ⇧⌘F", async () => {
    await ready();
    press("j");
    press("F", { shiftKey: true });
    expect(rightProps().panes.active).toBe("files");
  });

  it("opens Tasks on ⇧⌘T and a browser on ⇧⌘B when there is none yet", async () => {
    await ready();
    press("T", { shiftKey: true });
    expect(rightProps().panes.active).toBe("tasks");
    press("B", { shiftKey: true });
    expect(rightProps().panes.active).toBe("browser-1");
    press("j");
    press("B", { shiftKey: true });
    expect(tabIds()).toEqual(["changes", "files", "terminal-1", "tasks", "browser-1"]);
  });

  it("opens the pane when a shortcut is used while it is hidden", async () => {
    await ready();
    act(() => chatProps().onToggleRight());
    press("j");
    expect(rightHost().className).toBe("right-host");
  });

  it("needs ⇧ where the shortcut has it, and its absence where it has not", async () => {
    await ready();
    expect(press("d")).toBe(true);
    expect(press("J", { shiftKey: true })).toBe(true);
    expect(rightProps().panes.active).toBe("files");
  });

  it("leaves Ctrl+J and Ctrl+D to the shell", async () => {
    await ready();
    expect(press("j", { metaKey: false, ctrlKey: true })).toBe(true);
    expect(press("D", { metaKey: false, ctrlKey: true, shiftKey: true })).toBe(true);
    expect(rightProps().panes.active).toBe("files");
  });

  it("ignores the key with ⌘ and Ctrl, or ⌘ and Alt, held together", async () => {
    await ready();
    expect(press("j", { ctrlKey: true })).toBe(true);
    expect(press("j", { altKey: true })).toBe(true);
    expect(rightProps().panes.active).toBe("files");
  });

  it("leaves the panes alone while a question of the app is on screen, and takes the shortcut again once it is answered", async () => {
    await ready();
    let answered: string | null | undefined;
    act(() => void askUser({ title: "Close?", text: "A file has edits.", choices: [{ id: "save", label: "Save" }] }).then((a) => (answered = a)));
    expect(screen.queryByRole("alertdialog")).not.toBeNull();
    // The app's listener hears the key first, on the window: the question cannot stop it there.
    expect(press("j")).toBe(true);
    expect(rightProps().panes.active).toBe("files");
    await act(async () => fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" })));
    expect(answered).toBeNull();
    expect(press("j")).toBe(false);
    expect(rightProps().panes.active).toBe("terminal-1");
  });

  it("ignores a bare key and ⌘ with a key that is no shortcut", async () => {
    await ready();
    expect(press("j", { metaKey: false })).toBe(true);
    expect(press("k")).toBe(true);
    expect(rightProps().panes.active).toBe("files");
  });

  it("has no shortcuts in Chat, and has them again back in Code", async () => {
    await ready();
    await clickTab("Chat");
    expect(press("j")).toBe(true);
    expect(rightProps().panes.active).toBe("files");
    await clickTab("Code");
    press("j");
    expect(rightProps().panes.active).toBe("terminal-1");
  });

  it("stops listening when the app is closed", async () => {
    const view = await ready();
    const remove = vi.spyOn(window, "removeEventListener");
    view.unmount();
    expect(remove.mock.calls.some(([type, , capture]) => type === "keydown" && capture === true)).toBe(true);
  });
});

describe("App: the turn's diff", () => {
  const DIFF = "diff --git a/src/main.ts b/src/main.ts\n--- a/src/main.ts\n+++ b/src/main.ts\n@@ -1 +1 @@\n-old\n+new\n";

  it("hands the workspace pane the diff of the code session, in Chat too", async () => {
    const view = await ready();
    act(() => chatProps().onRootChange("code-thread"));
    expect(vi.mocked(useDiff).mock.lastCall).toEqual(["code-thread"]);
    vi.mocked(useDiff).mockReturnValue(DIFF);
    view.rerender(<App />);
    expect(rightProps().turnDiff).toBe(DIFF);
    await clickTab("Chat");
    expect(vi.mocked(useDiff).mock.lastCall).toEqual(["code-thread"]);
    expect(rightProps().turnDiff).toBe(DIFF);
  });

  it("brings Changes forward as soon as a turn produces a diff", async () => {
    const view = await ready();
    expect(rightProps().panes.active).toBe("files");
    vi.mocked(useDiff).mockReturnValue(DIFF);
    view.rerender(<App />);
    expect(rightProps().panes.active).toBe("changes");
  });

  it("opens Changes again for the diff when its tab was closed", async () => {
    const view = await ready();
    act(() => rightProps().onClosePane("changes"));
    vi.mocked(useDiff).mockReturnValue(DIFF);
    view.rerender(<App />);
    expect(tabIds()).toEqual(["files", "terminal-1", "changes"]);
    expect(rightProps().panes.active).toBe("changes");
  });

  it("leaves a terminal in front: the user is in the middle of something", async () => {
    const view = await ready();
    act(() => rightProps().setPanes((p) => ({ ...p, active: "terminal-1" })));
    vi.mocked(useDiff).mockReturnValue(DIFF);
    view.rerender(<App />);
    expect(rightProps().panes.active).toBe("terminal-1");
  });

  it("leaves a browser in front", async () => {
    const view = await ready();
    act(() => rightProps().onOpenPane("browser"));
    vi.mocked(useDiff).mockReturnValue(DIFF);
    view.rerender(<App />);
    expect(rightProps().panes.active).toBe("browser-1");
  });

  it("does not take the front again while the same turn's diff grows", async () => {
    const view = await ready();
    vi.mocked(useDiff).mockReturnValue(DIFF);
    view.rerender(<App />);
    act(() => rightProps().setPanes((p) => ({ ...p, active: "files" })));
    vi.mocked(useDiff).mockReturnValue(`${DIFF}+one more line\n`);
    view.rerender(<App />);
    expect(rightProps().panes.active).toBe("files");
  });

  it("takes the front again for the next diff, after the first one was gone", async () => {
    const view = await ready();
    vi.mocked(useDiff).mockReturnValue(DIFF);
    view.rerender(<App />);
    act(() => rightProps().setPanes((p) => ({ ...p, active: "files" })));
    vi.mocked(useDiff).mockReturnValue(null);
    view.rerender(<App />);
    expect(rightProps().panes.active).toBe("files");
    vi.mocked(useDiff).mockReturnValue(DIFF);
    view.rerender(<App />);
    expect(rightProps().panes.active).toBe("changes");
  });

  it("does not open a hidden pane for a diff", async () => {
    const view = await ready();
    act(() => chatProps().onToggleRight());
    vi.mocked(useDiff).mockReturnValue(DIFF);
    view.rerender(<App />);
    expect(rightHost().className).toBe("hidden");
    expect(rightProps().panes.active).toBe("changes");
  });
});

describe("App: the session in the conversation", () => {
  it("takes the thread the conversation started as the open session, everywhere", async () => {
    sessions = [thread("t-1", { name: "Fix login" })];
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    await settle();
    expect(chatProps().rootId).toBe("t-1");
    expect(rightProps().rootId).toBe("t-1");
    expect(sessionRow("Fix login").classList.contains("selected")).toBe(true);
    expect(vi.mocked(useThread).mock.lastCall).toEqual(["t-1"]);
  });

  it("fetches the session list again when a session starts, to show it", async () => {
    await ready();
    const before = rightProps().refreshKey;
    sessions = [thread("t-new", { name: "Brand new" })];
    act(() => chatProps().onRootChange("t-new"));
    await settle();
    expect(calls("thread/list")).toHaveLength(2);
    expect(rightProps().refreshKey).toBe(before + 1);
    expect(sessionRow("Brand new")).not.toBeNull();
  });

  it("fetches it once more at the first message: the server lists a session only from then on", async () => {
    const view = await ready();
    act(() => chatProps().onRootChange("t-new"));
    await settle();
    expect(document.querySelector(".session-row")).toBeNull();
    const before = { key: rightProps().refreshKey, lists: calls("thread/list").length };
    sessions = [thread("t-new", { name: null, preview: "Fix the login" })];
    begun.add("t-new");
    view.rerender(<App />);
    await settle();
    expect(sessionRow("Fix the login").classList.contains("selected")).toBe(true);
    // Every further message is no news to the list.
    view.rerender(<App />);
    await settle();
    expect(rightProps().refreshKey).toBe(before.key + 1);
    expect(calls("thread/list")).toHaveLength(before.lists + 1);
  });

  it("does not do so for a session opened with its history, nor for the next one", async () => {
    await ready();
    const asked = () => rightProps().refreshKey;
    const before = asked();
    begun.add("t-old").add("t-older");
    act(() => chatProps().onRootChange("t-old"));
    expect(asked()).toBe(before + 1);
    act(() => chatProps().onRootChange("t-older"));
    expect(asked()).toBe(before + 2);
    // A blank one left for one with a history: that history is not its first message.
    act(() => chatProps().onRootChange("t-blank"));
    act(() => chatProps().onRootChange("t-old"));
    expect(asked()).toBe(before + 4);
  });

  it("does not fetch the list for a conversation that was cleared", async () => {
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    await settle();
    act(() => chatProps().onRootChange(null));
    await settle();
    expect(chatProps().rootId).toBeNull();
    expect(calls("thread/list")).toHaveLength(2);
  });

  it("shows the sub-agent the conversation or the side pane picked, in the Agents tab", async () => {
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    expect(tabIds()).not.toContain("agents");
    act(() => chatProps().onOpenAgent("sub-1"));
    expect(rightProps().agentId).toBe("sub-1");
    expect(tabIds()).toContain("agents");
    expect(rightProps().panes.active).toBe("agents");
    act(() => rightProps().onSelectAgent("sub-2"));
    expect(rightProps().agentId).toBe("sub-2");
  });

  it("opens the side pane for a sub-agent picked while it was hidden", async () => {
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    act(() => chatProps().onToggleRight());
    expect(rightHost().className).toBe("hidden");
    act(() => chatProps().onOpenAgent("sub-1"));
    expect(rightHost().className).toBe("right-host");
  });

  it("stays where it is when the main thread is named: that is the conversation in the centre", async () => {
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    act(() => rightProps().onSelectAgent("sub-1"));
    act(() => rightProps().onSelectAgent("t-1"));
    expect(rightProps().agentId).toBe("sub-1");
  });

  it("gives the session's sub-agents a tab as soon as there are any, behind what is in front", async () => {
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    expect(tabIds()).toEqual(["changes", "files", "terminal-1"]);
    vi.mocked(useAgentRows).mockReturnValue([{ id: "t-1", depth: 0 } as AgentRow, { id: "sub", depth: 1 } as AgentRow]);
    act(() => chatProps().onRootChange("t-1"));
    expect(tabIds()).toEqual(["changes", "files", "terminal-1", "agents"]);
    expect(rightProps().panes.active).toBe("files");
  });

  it("forgets the sub-agent that was picked when another session becomes the open one", async () => {
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    act(() => chatProps().onOpenAgent("sub-1"));
    act(() => chatProps().onRootChange("t-2"));
    expect(rightProps().agentId).toBeNull();
  });

  it("takes the model the conversation chose", async () => {
    await ready();
    act(() => chatProps().onChoice({ provider: "ollama", model: "qwen3" }));
    expect(chatProps().choice).toEqual({ provider: "ollama", model: "qwen3" });
  });
});

describe("App: when the main thread finishes a turn", () => {
  async function running(state: AgentState = "running") {
    const view = await ready();
    threadStates["t-1"] = state;
    act(() => chatProps().onRootChange("t-1"));
    await settle();
    return view;
  }

  it.each(["running", "waiting"] as const)("fetches the session list again once a %s turn is over: new title, new order", async (state) => {
    const view = await running(state);
    const before = { key: rightProps().refreshKey, lists: calls("thread/list").length };
    threadStates["t-1"] = "idle";
    view.rerender(<App />);
    await settle();
    expect(rightProps().refreshKey).toBe(before.key + 1);
    expect(calls("thread/list")).toHaveLength(before.lists + 1);
  });

  it("does so when the turn ends in an error too", async () => {
    const view = await running();
    const before = rightProps().refreshKey;
    threadStates["t-1"] = "error";
    view.rerender(<App />);
    expect(rightProps().refreshKey).toBe(before + 1);
  });

  it("fetches nothing while the turn goes from running to waiting for an approval and back", async () => {
    const view = await running();
    const before = { key: rightProps().refreshKey, lists: calls("thread/list").length };
    threadStates["t-1"] = "waiting";
    view.rerender(<App />);
    threadStates["t-1"] = "running";
    view.rerender(<App />);
    await settle();
    expect(rightProps().refreshKey).toBe(before.key);
    expect(calls("thread/list")).toHaveLength(before.lists);
  });

  it("fetches nothing for a thread that was idle all along", async () => {
    const view = await running("idle");
    const before = rightProps().refreshKey;
    view.rerender(<App />);
    threadStates["t-1"] = "done";
    view.rerender(<App />);
    expect(rightProps().refreshKey).toBe(before);
  });

  it("fetches once per turn, not once per render after it", async () => {
    const view = await running();
    const before = rightProps().refreshKey;
    threadStates["t-1"] = "idle";
    view.rerender(<App />);
    view.rerender(<App />);
    view.rerender(<App />);
    expect(rightProps().refreshKey).toBe(before + 1);
  });
});

describe("App: a thread whose start is answered late", () => {
  it.each([
    ["New session was clicked", () => fireEvent.click(screen.getByRole("button", { name: "New session" }))],
    [
      "another folder was opened",
      () => {
        fireEvent.click(screen.getByRole("button", { name: "Open another folder" }));
        const input = document.querySelector<HTMLInputElement>("input.add-folder")!;
        fireEvent.change(input, { target: { value: "/work/site" } });
        fireEvent.keyDown(input, { key: "Enter" });
      },
    ],
  ])("is not opened once %s, but listed", async (_, goOn) => {
    await ready();
    // What the conversation holds while the server makes the thread.
    const made = chatProps().onRootChange;
    goOn();
    await settle();
    const lists = calls("thread/list").length;
    let adopted: boolean | void = undefined;
    act(() => {
      adopted = made("t-late");
    });
    await settle();
    expect(adopted).toBe(false);
    expect(chatProps().rootId).toBeNull();
    expect(calls("thread/list").length).toBeGreaterThan(lists);
  });

  it("is opened in its own mode while the other one is looked at", async () => {
    await ready();
    const made = chatProps().onRootChange;
    await clickTab("Chat");
    let adopted: boolean | void = undefined;
    act(() => {
      adopted = made("t-code");
    });
    expect(adopted).toBe(true);
    expect(chatProps().rootId).toBeNull();
    await clickTab("Code");
    expect(chatProps().rootId).toBe("t-code");
  });
});

describe("App: New session", () => {
  it("clears the conversation of the mode in view, and leaves the other mode's", async () => {
    await ready();
    act(() => chatProps().onRootChange("code-thread"));
    await clickTab("Chat");
    act(() => chatProps().onRootChange("chat-thread"));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(chatProps().rootId).toBeNull();
    await clickTab("Code");
    expect(chatProps().rootId).toBe("code-thread");
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(chatProps().rootId).toBeNull();
    expect(rightProps().rootId).toBeNull();
  });

  it("forgets the sub-agent that was picked", async () => {
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    act(() => chatProps().onOpenAgent("sub-1"));
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(rightProps().agentId).toBeNull();
  });

  it("keeps the model that is chosen", async () => {
    await ready();
    act(() => chatProps().onChoice({ provider: "ollama", model: "qwen3" }));
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(chatProps().choice).toEqual({ provider: "ollama", model: "qwen3" });
  });

  it("goes back to the configured model when none is chosen", async () => {
    await ready();
    act(() => chatProps().onChoice({ provider: "ollama", model: "" }));
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(chatProps().choice).toEqual({ provider: "hibox", model: "claude-opus-4" });
  });

  it("closes an open page", async () => {
    routes["skills/list"] = () => ({ data: [] });
    await ready();
    fireEvent.click(navRow("Skills"));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(pageTitle()).toBeNull();
  });

  it("does not fetch the session list: nothing was saved yet", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    await settle();
    expect(calls("thread/list")).toHaveLength(1);
  });
});

describe("App: pages", () => {
  beforeEach(() => {
    routes["skills/list"] = () => ({ data: [] });
    routes["plugin/list"] = () => ({ marketplaces: [], marketplaceLoadErrors: [], featuredPluginIds: [] });
    routes["mcpServerStatus/list"] = () => ({ data: [], nextCursor: null });
  });

  const open = async (label: string) => {
    fireEvent.click(navRow(label));
    await settle();
  };

  it("shows the page in place of the conversation, which stays mounted", async () => {
    await ready();
    const pane = screen.getByTestId("chat-pane");
    expect(pane.parentElement?.className).toBe("center-chat");
    await open("Skills");
    expect(pageTitle()).toBe("Skills");
    expect(navRow("Skills").classList.contains("selected")).toBe(true);
    expect(screen.getByTestId("chat-pane")).toBe(pane);
    expect(pane.parentElement?.className).toBe("hidden");
  });

  it("asks for the skills of the workspace in Code", async () => {
    await ready();
    await open("Skills");
    expect(calls("skills/list")).toEqual([{ cwds: [CWD], forceReload: false }]);
  });

  it("asks for the skills and plugins of the chat folder in Chat", async () => {
    await ready();
    await clickTab("Chat");
    await open("Skills");
    expect(calls("skills/list")).toEqual([{ cwds: [CHAT_DIR], forceReload: false }]);
    await open("Plugins");
    expect(calls("plugin/list")).toEqual([{ cwds: [CHAT_DIR] }]);
  });

  it("lists on the Providers page the providers of the model picker", async () => {
    await ready();
    await open("Providers");
    expect(Array.from(document.querySelectorAll(".page .list-name")).map((n) => n.textContent)).toEqual(["hibox", "ollama"]);
    expect(Array.from(document.querySelectorAll(".page .list-detail")).map((n) => n.textContent)).toEqual([
      "2 models · https://hibox.example.dev/v1",
      "1 model · http://localhost:11434/v1",
    ]);
  });

  it("gives the Proxies page the hcodex home", async () => {
    await ready();
    await open("Proxies");
    expect(screen.getByTestId("proxies-page").textContent).toBe(HOME);
  });

  it("goes back to the conversation on Back", async () => {
    await ready();
    await open("Skills");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(pageTitle()).toBeNull();
    expect(screen.getByTestId("chat-pane").parentElement?.className).toBe("center-chat");
    expect(document.querySelectorAll(".nav-row.selected")).toHaveLength(0);
  });

  it("closes the page when its row in the sidebar is clicked again", async () => {
    await ready();
    await open("MCP servers");
    expect(pageTitle()).toBe("MCP servers");
    await open("MCP servers");
    expect(pageTitle()).toBeNull();
  });

  it("goes from one page straight to another", async () => {
    await ready();
    await open("Skills");
    await open("Plugins");
    expect(pageTitle()).toBe("Plugins");
    expect(document.querySelectorAll(".page")).toHaveLength(1);
  });

  it("closes the page when Chat or Code is clicked, the mode already on included", async () => {
    await ready();
    await open("Skills");
    await clickTab("Code");
    expect(pageTitle()).toBeNull();
    await open("Skills");
    await clickTab("Chat");
    expect(pageTitle()).toBeNull();
  });

  it("closes the page when a saved session is opened", async () => {
    sessions = [thread("t-1", { name: "Fix login" })];
    await ready();
    await open("Skills");
    await openSession("Fix login");
    expect(pageTitle()).toBeNull();
    expect(chatProps().rootId).toBe("t-1");
  });

  it("closes the page when a workspace is clicked, the current one included", async () => {
    await ready();
    await open("Skills");
    fireEvent.click(document.querySelector(".workspace-row.current")!);
    expect(pageTitle()).toBeNull();
    expect(chatProps().cwd).toBe(CWD);
  });

  it("keeps the workspace pane beside an open page", async () => {
    await ready();
    await open("Skills");
    expect(rightHost().className).toBe("right-host");
  });
});

describe("App: opening a saved session", () => {
  it("resumes a session of the workspace as a code session and shows it", async () => {
    sessions = [thread("t-1", { name: "Fix login", modelProvider: "ollama", model: "qwen3" })];
    await ready();
    await openSession("Fix login");
    expect(resumeThread).toHaveBeenCalledTimes(1);
    expect(resumeThread).toHaveBeenCalledWith("t-1", "code");
    expect(chatProps().kind).toBe("code");
    expect(chatProps().rootId).toBe("t-1");
    expect(rightProps().rootId).toBe("t-1");
    expect(sessionRow("Fix login").classList.contains("selected")).toBe(true);
  });

  it("shows the thread the server resumed, when its id is not the one asked for", async () => {
    sessions = [thread("t-1", { name: "Fix login" })];
    vi.mocked(resumeThread).mockResolvedValue("t-1-resumed");
    await ready();
    await openSession("Fix login");
    expect(chatProps().rootId).toBe("t-1-resumed");
  });

  it("keeps the session on the provider and model it was recorded with", async () => {
    sessions = [thread("t-1", { name: "Fix login", modelProvider: "ollama", model: "qwen3" })];
    await ready();
    await openSession("Fix login");
    expect(chatProps().choice).toEqual({ provider: "ollama", model: "qwen3" });
  });

  it("leaves the model empty for a session whose model the server does not know", async () => {
    sessions = [thread("t-1", { name: "Fix login", modelProvider: "ollama", model: null })];
    await ready();
    await openSession("Fix login");
    expect(chatProps().choice).toEqual({ provider: "ollama", model: "" });
  });

  it("keeps the current choice for a session recorded without a provider", async () => {
    sessions = [thread("t-1", { name: "Fix login", modelProvider: "", model: "gpt-5" })];
    await ready();
    await openSession("Fix login");
    expect(chatProps().choice).toEqual({ provider: "hibox", model: "claude-opus-4" });
  });

  it("forgets the sub-agent that was picked and fetches the session list again", async () => {
    sessions = [thread("t-1", { name: "Fix login" })];
    await ready();
    act(() => chatProps().onRootChange("t-0"));
    act(() => chatProps().onOpenAgent("sub-1"));
    await settle();
    const lists = calls("thread/list").length;
    await openSession("Fix login");
    expect(rightProps().agentId).toBeNull();
    expect(calls("thread/list")).toHaveLength(lists + 1);
  });

  it("moves to the folder of a session of another workspace", async () => {
    sessions = [thread("t-2", { name: "Site work", cwd: "/work/site" })];
    await ready();
    await openSession("Site work");
    expect(chatProps().cwd).toBe("/work/site");
    expect(rightProps().cwd).toBe("/work/site");
    expect(chatProps().rootId).toBe("t-2");
    expect(document.querySelector(".workspace-row.current")?.getAttribute("title")).toBe("/work/site");
  });

  it("closes the files of the workspace it leaves, and keeps the other tabs", async () => {
    sessions = [thread("t-2", { name: "Site work", cwd: "/work/site" })];
    routes["fs/readFile"] = () => ({ dataBase64: btoa("text") });
    await ready();
    await act(async () => chatProps().onOpenFile("/work/app/src/main.ts"));
    expect(rightProps().files).toHaveLength(1);
    await openSession("Site work");
    expect(rightProps().files).toEqual([]);
    expect(tabIds()).toEqual(["changes", "files", "terminal-1"]);
    expect(rightProps().panes.active).toBe("files");
  });

  it("keeps the open files for a session of the same workspace", async () => {
    sessions = [thread("t-1", { name: "Fix login" })];
    routes["fs/readFile"] = () => ({ dataBase64: btoa("text") });
    await ready();
    await act(async () => chatProps().onOpenFile("/work/app/src/main.ts"));
    await openSession("Fix login");
    expect(rightProps().files.map((f) => f.path)).toEqual(["/work/app/src/main.ts"]);
    expect(rightProps().panes.active).toBe("file:/work/app/src/main.ts");
  });

  it("resumes a chat from the history as a chat session, read-only", async () => {
    await ready();
    sessions = [thread("c-1", { name: "Công thức phở", cwd: CHAT_DIR })];
    await clickTab("Chat");
    await openSession("Công thức phở");
    expect(resumeThread).toHaveBeenCalledWith("c-1", "chat");
    expect(chatProps().kind).toBe("chat");
    expect(chatProps().rootId).toBe("c-1");
    expect(chatProps().cwd).toBe(CHAT_DIR);
    // The workspace of Code is untouched by a chat.
    expect(rightProps().cwd).toBe(CWD);
  });

  it("opens a chat as a chat on Windows, where the server writes the chat folder its own way", async () => {
    // The app builds `<home>/chat`; the server records the folder with backslashes.
    vi.mocked(rpc.initialize).mockResolvedValue(initResponse("C:\\Users\\Some User\\.hcodex"));
    sessions = [thread("t-c", { name: "A chat", cwd: "C:\\Users\\Some User\\.hcodex\\chat" })];
    await ready();
    await clickTab("Chat");
    await openSession("A chat");
    expect(resumeThread).toHaveBeenCalledWith("t-c", "chat");
    expect(chatProps().kind).toBe("chat");
    expect(chatProps().rootId).toBe("t-c");
    // The Code tab keeps its own workspace: the chat folder did not become one.
    await clickTab("Code");
    expect(chatProps().cwd).toBe(CWD);
  });

  it("stays in the workspace when a session recorded the same folder another way", async () => {
    vi.mocked(transport.defaultCwd).mockResolvedValue("F:/proj/app");
    sessions = [thread("t-1", { name: "Fix login", cwd: "F:\\proj\\app" })];
    routes["fs/readFile"] = () => ({ dataBase64: btoa("text") });
    await ready();
    await act(async () => chatProps().onOpenFile("F:/proj/app/src/main.ts"));
    await openSession("Fix login");
    // Same folder: its open files stay, and so does the spelling the app started with.
    expect(rightProps().files).toHaveLength(1);
    expect(chatProps().cwd).toBe("F:/proj/app");
    expect(chatProps().rootId).toBe("t-1");
  });

  it("opens a session of a project folder as a code session, even from Chat", async () => {
    await ready();
    sessions = [thread("t-2", { name: "Site work", cwd: "/work/site" })];
    await clickTab("Chat");
    await openSession("Site work");
    expect(resumeThread).toHaveBeenCalledWith("t-2", "code");
    expect(chatProps().kind).toBe("code");
    expect(chatProps().cwd).toBe("/work/site");
    expect(chatProps().rootId).toBe("t-2");
    expect(screen.getByRole("tab", { name: "Code" }).getAttribute("aria-selected")).toBe("true");
  });

  it("says in the footer why a session could not be opened, and keeps the one that is open", async () => {
    sessions = [thread("t-1", { name: "Fix login", modelProvider: "ollama", model: "qwen3" })];
    vi.mocked(resumeThread).mockRejectedValue(new Error("no rollout found for thread t-1"));
    await ready();
    act(() => chatProps().onRootChange("t-0"));
    await settle();
    await openSession("Fix login");
    expect(footer()).toBe("open session failed: Error: no rollout found for thread t-1");
    expect(chatProps().rootId).toBe("t-0");
    expect(chatProps().choice).toEqual({ provider: "hibox", model: "claude-opus-4" });
    expect(bootScreen()).toBeNull();
  });

  it("stays in its workspace, with the files open there, when a session of another one could not be opened", async () => {
    sessions = [thread("t-2", { name: "Site work", cwd: "/work/site" })];
    routes["fs/readFile"] = () => ({ dataBase64: btoa("text") });
    vi.mocked(resumeThread).mockRejectedValue(new Error("no rollout found for thread t-2"));
    await ready();
    await act(async () => chatProps().onOpenFile("/work/app/src/main.ts"));
    await openSession("Site work");
    expect(footer()).toBe("open session failed: Error: no rollout found for thread t-2");
    expect(chatProps().cwd).toBe(CWD);
    expect(rightProps().cwd).toBe(CWD);
    expect(rightProps().files.map((f) => f.path)).toEqual(["/work/app/src/main.ts"]);
    expect(rightProps().panes.active).toBe("file:/work/app/src/main.ts");
  });

  it("takes the failure off the footer when the next session opens", async () => {
    sessions = [thread("t-1", { name: "Broken" }), thread("t-3", { name: "Good" })];
    vi.mocked(resumeThread).mockImplementation(async (id) => {
      if (id === "t-1") throw new Error("no rollout found for thread t-1");
      return id;
    });
    await ready();
    await openSession("Broken");
    expect(footer()).toBe("open session failed: Error: no rollout found for thread t-1");
    await openSession("Good");
    expect(footer()).toBe(STARTED);
    expect(chatProps().rootId).toBe("t-3");
  });

  it("shows the newer failure when a second session cannot be opened either", async () => {
    sessions = [thread("t-1", { name: "Broken" }), thread("t-3", { name: "Also broken" })];
    vi.mocked(resumeThread).mockImplementation(async (id) => {
      throw new Error(`no rollout found for thread ${id}`);
    });
    await ready();
    await openSession("Broken");
    await openSession("Also broken");
    expect(footer()).toBe("open session failed: Error: no rollout found for thread t-3");
  });

  it("takes the failure off the footer when Chat or Code is clicked", async () => {
    sessions = [thread("t-1", { name: "Broken" })];
    vi.mocked(resumeThread).mockRejectedValue(new Error("boom"));
    await ready();
    await openSession("Broken");
    expect(footer()).toBe("open session failed: Error: boom");
    await clickTab("Chat");
    expect(footer()).toBe(STARTED);
  });

  it("takes the failure off the footer for a new session", async () => {
    sessions = [thread("t-1", { name: "Broken" })];
    vi.mocked(resumeThread).mockRejectedValue(new Error("boom"));
    await ready();
    await openSession("Broken");
    expect(footer()).toBe("open session failed: Error: boom");
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(footer()).toBe(STARTED);
  });

  it("shows the session clicked last, whichever is read first", async () => {
    sessions = [thread("t-1", { name: "Slow", modelProvider: "ollama", model: "qwen3" }), thread("t-3", { name: "Fast" })];
    const slow = deferred<string>();
    vi.mocked(resumeThread).mockImplementation(async (id) => (id === "t-1" ? slow.promise : id));
    await ready();
    await openSession("Slow");
    await openSession("Fast");
    expect(chatProps().rootId).toBe("t-3");
    await act(async () => slow.resolve("t-1"));
    await settle();
    expect(chatProps().rootId).toBe("t-3");
    expect(chatProps().choice).toEqual({ provider: "hibox", model: "claude-opus-4" });
  });

  it.each([
    ["New session", () => fireEvent.click(screen.getByRole("button", { name: "New session" }))],
    ["Chat", () => fireEvent.click(screen.getByRole("tab", { name: "Chat" }))],
  ])("does not open a session after the user went on to %s, nor say that it failed", async (_, goOn) => {
    sessions = [thread("t-1", { name: "Slow" }), thread("t-2", { name: "Broken" })];
    const slow = deferred<string>();
    const broken = deferred<string>();
    vi.mocked(resumeThread).mockImplementation((id) => (id === "t-1" ? slow.promise : broken.promise));
    await ready();
    await openSession("Slow");
    goOn();
    await act(async () => slow.resolve("t-1"));
    await settle();
    expect(chatProps().rootId).toBeNull();
    await openSession("Broken");
    goOn();
    await act(async () => broken.reject(new Error("boom")));
    await settle();
    expect(footer()).toBe(STARTED);
  });

  it("keeps an open page when the session could not be opened", async () => {
    routes["skills/list"] = () => ({ data: [] });
    sessions = [thread("t-1", { name: "Fix login" })];
    vi.mocked(resumeThread).mockRejectedValue(new Error("boom"));
    await ready();
    fireEvent.click(navRow("Skills"));
    await settle();
    await openSession("Fix login");
    expect(pageTitle()).toBe("Skills");
  });
});

describe("App: the folder it opens in", () => {
  it("opens the workspace of last time when the start names no folder", async () => {
    // From the Dock, the Start menu or an installer's shortcut.
    vi.mocked(transport.defaultCwd).mockResolvedValue("");
    localStorage.setItem("hcodex.workspace", "/work/last");
    routes["fs/getMetadata"] = ({ path }) => {
      if (path !== "/work/last") throw new Error("fs/getMetadata: No such file or directory");
      return { isDirectory: true, isFile: false, isSymlink: false, createdAtMs: 0, modifiedAtMs: 0 };
    };
    await ready();
    expect(chatProps().cwd).toBe("/work/last");
    expect(rightProps().cwd).toBe("/work/last");
    expect(calls("config/read")[0]).toEqual({ cwd: "/work/last" });
  });

  it("opens the user's home folder when there is no workspace of last time", async () => {
    vi.mocked(transport.defaultCwd).mockResolvedValue("");
    await ready();
    expect(chatProps().cwd).toBe("/home/me");
  });

  it("opens the user's home folder when the workspace of last time is gone", async () => {
    vi.mocked(transport.defaultCwd).mockResolvedValue("");
    localStorage.setItem("hcodex.workspace", "/work/deleted");
    routes["fs/getMetadata"] = () => {
      throw new Error("fs/getMetadata: No such file or directory");
    };
    await ready();
    expect(chatProps().cwd).toBe("/home/me");
  });

  it("opens the folder it was started in over the workspace of last time", async () => {
    localStorage.setItem("hcodex.workspace", "/work/last");
    await ready();
    expect(chatProps().cwd).toBe(CWD);
    expect(calls("fs/getMetadata")).toEqual([]);
  });

  it("keeps the workspace for the next start: the one it opened, then each one it moves to", async () => {
    sessions = [thread("t-2", { name: "Site work", cwd: "/work/site" })];
    await ready();
    expect(localStorage.getItem("hcodex.workspace")).toBe(CWD);
    await openSession("Site work");
    expect(localStorage.getItem("hcodex.workspace")).toBe("/work/site");
  });

  it("does not keep the chat folder: a chat changes no workspace", async () => {
    sessions = [thread("t-c", { name: "A chat", cwd: CHAT_DIR })];
    await ready();
    await clickTab("Chat");
    await openSession("A chat");
    expect(localStorage.getItem("hcodex.workspace")).toBe(CWD);
  });
});

describe("App: switching workspace", () => {
  const addFolder = (path: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Open another folder" }));
    const input = document.querySelector<HTMLInputElement>("input.add-folder")!;
    fireEvent.change(input, { target: { value: path } });
    fireEvent.keyDown(input, { key: "Enter" });
  };

  it("makes the typed folder the workspace of the conversation and of the pane", async () => {
    await ready();
    addFolder("/work/site");
    expect(chatProps().cwd).toBe("/work/site");
    expect(rightProps().cwd).toBe("/work/site");
    expect(document.querySelector(".workspace-row.current")?.getAttribute("title")).toBe("/work/site");
  });

  it("stays where it is, open session and all, when the same folder is typed another way", async () => {
    vi.mocked(transport.defaultCwd).mockResolvedValue("F:\\proj\\app");
    sessions = [thread("t-1", { name: "Fix login", cwd: "F:\\proj\\app" })];
    await ready();
    await openSession("Fix login");
    addFolder("f:/proj/app/");
    expect(chatProps().cwd).toBe("F:\\proj\\app");
    expect(chatProps().rootId).toBe("t-1");
  });

  it("starts the new workspace with no open session", async () => {
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    act(() => chatProps().onOpenAgent("sub-1"));
    addFolder("/work/site");
    expect(chatProps().rootId).toBeNull();
    expect(rightProps().agentId).toBeNull();
  });

  it("closes the files of the workspace it leaves", async () => {
    routes["fs/readFile"] = () => ({ dataBase64: btoa("text") });
    await ready();
    await act(async () => chatProps().onOpenFile("/work/app/src/main.ts"));
    addFolder("/work/site");
    expect(rightProps().files).toEqual([]);
    expect(tabIds()).toEqual(["changes", "files", "terminal-1"]);
  });

  it("moves to a workspace clicked in the sidebar", async () => {
    sessions = [thread("t-2", { name: "Site work", cwd: "/work/site" })];
    await ready();
    fireEvent.click(document.querySelector('.workspace-row[title="/work/site"]')!);
    expect(chatProps().cwd).toBe("/work/site");
    // Clicking a folder opens none of its sessions.
    expect(resumeThread).not.toHaveBeenCalled();
    expect(chatProps().rootId).toBeNull();
  });

  it("changes nothing when the folder is the one already open", async () => {
    routes["fs/readFile"] = () => ({ dataBase64: btoa("text") });
    await ready();
    act(() => chatProps().onRootChange("t-1"));
    await act(async () => chatProps().onOpenFile("/work/app/src/main.ts"));
    addFolder(CWD);
    expect(chatProps().rootId).toBe("t-1");
    expect(rightProps().files).toHaveLength(1);
    expect(rightProps().panes.active).toBe("file:/work/app/src/main.ts");
  });

  it("leaves the chat's session alone", async () => {
    await ready();
    await clickTab("Chat");
    act(() => chatProps().onRootChange("chat-thread"));
    await clickTab("Code");
    addFolder("/work/site");
    await clickTab("Chat");
    expect(chatProps().rootId).toBe("chat-thread");
    expect(chatProps().cwd).toBe(CHAT_DIR);
  });
});

describe("App: opening a file", () => {
  const PATH = "/work/app/src/main.ts";
  const openFile = (path = PATH) => act(async () => chatProps().onOpenFile(path));

  beforeEach(() => {
    // "xin chào" in UTF-8, base64 as the server sends file bytes.
    routes["fs/readFile"] = () => ({ dataBase64: "eGluIGNow6Bv" });
  });

  it("reads the file from the server and opens it as a tab in front", async () => {
    await ready();
    await openFile();
    expect(calls("fs/readFile")).toEqual([{ path: PATH }]);
    expect(rightProps().files).toEqual([{ path: PATH, content: "xin chào", saved: "xin chào" }]);
    expect(last(rightProps().panes.tabs)).toEqual({ id: `file:${PATH}`, kind: "file", path: PATH });
    expect(rightProps().panes.active).toBe(`file:${PATH}`);
  });

  it("opens a file picked in the workspace pane the same way", async () => {
    await ready();
    await act(async () => rightProps().onOpenFile(PATH));
    expect(rightProps().files.map((f) => f.path)).toEqual([PATH]);
    expect(rightProps().panes.active).toBe(`file:${PATH}`);
  });

  it("opens the workspace pane when it was hidden", async () => {
    await ready();
    act(() => chatProps().onToggleRight());
    await openFile();
    expect(rightHost().className).toBe("right-host");
  });

  it("brings an open file forward without reading it again, keeping its unsaved text", async () => {
    await ready();
    await openFile();
    act(() => rightProps().setFiles((files) => files.map((f) => ({ ...f, content: "edited, not saved" }))));
    act(() => rightProps().setPanes((p) => ({ ...p, active: "files" })));
    await openFile();
    expect(calls("fs/readFile")).toHaveLength(1);
    expect(rightProps().files).toEqual([{ path: PATH, content: "edited, not saved", saved: "xin chào" }]);
    expect(rightProps().panes.active).toBe(`file:${PATH}`);
    expect(tabIds().filter((id) => id === `file:${PATH}`)).toHaveLength(1);
  });

  it("opens several files, each a tab of its own", async () => {
    await ready();
    await openFile("/work/app/a.ts");
    await openFile("/work/app/b.ts");
    expect(rightProps().files.map((f) => f.path)).toEqual(["/work/app/a.ts", "/work/app/b.ts"]);
    expect(tabIds()).toEqual(["changes", "files", "terminal-1", "file:/work/app/a.ts", "file:/work/app/b.ts"]);
    expect(rightProps().panes.active).toBe("file:/work/app/b.ts");
  });

  it("opens the file once when it is asked for twice before the first read is back", async () => {
    const reads = [deferred<unknown>(), deferred<unknown>()];
    let n = 0;
    routes["fs/readFile"] = () => reads[n++].promise;
    await ready();
    const open = chatProps().onOpenFile;
    act(() => {
      open(PATH);
      open(PATH);
    });
    reads[0].resolve({ dataBase64: btoa("first") });
    reads[1].resolve({ dataBase64: btoa("second") });
    await settle();
    expect(rightProps().files).toEqual([{ path: PATH, content: "first", saved: "first" }]);
    expect(tabIds().filter((id) => id === `file:${PATH}`)).toHaveLength(1);
  });

  it("opens nothing, with a warning, when the file cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    routes["fs/readFile"] = () => Promise.reject(new Error("No such file or directory"));
    await ready();
    act(() => chatProps().onToggleRight());
    await openFile("/work/app/gone.ts");
    expect(rightProps().files).toEqual([]);
    expect(tabIds()).toEqual(["changes", "files", "terminal-1"]);
    expect(rightProps().panes.active).toBe("files");
    expect(rightHost().className).toBe("hidden");
    expect(warn).toHaveBeenCalledWith("open failed:", expect.any(Error));
    expect(footer()).toBe("could not open gone.ts: No such file or directory");
    // Until something opens.
    routes["fs/readFile"] = () => ({ dataBase64: btoa("x") });
    await openFile("/work/app/there.ts");
    expect(footer()).toBe(STARTED);
  });

  it("does not open a file that is too large, and says how large it is", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    routes["fs/getMetadata"] = () => ({ isDirectory: false, isFile: true, sizeBytes: 12 * 1024 * 1024 });
    await ready();
    await openFile("/work/app/server.log");
    expect(rightProps().files).toEqual([]);
    expect(calls("fs/readFile")).toEqual([]);
    expect(footer()).toBe("could not open server.log: it is 12.0 MB large, and the app opens files of up to 5.0 MB");
  });

  it("goes to the line a link names, again each time, and keeps the unsaved text", async () => {
    await ready();
    const go = (line?: number) => act(async () => chatProps().onOpenFile("src/main.ts", line));
    await go(42);
    expect(rightProps().files[0]).toMatchObject({ path: PATH, reveal: { line: 42 } });
    const first = rightProps().files[0].reveal!.seq;
    act(() => rightProps().setFiles((files) => files.map((f) => ({ ...f, content: "edited" }))));
    await go(42);
    expect(rightProps().files[0]).toMatchObject({ content: "edited", reveal: { line: 42 } });
    expect(rightProps().files[0].reveal!.seq).toBeGreaterThan(first);
    // Opened without a line it stays where it is.
    const now = rightProps().files;
    await go();
    expect(rightProps().files).toBe(now);
  });

  it("has one tab and one text for a file, however its path is spelled", async () => {
    vi.mocked(transport.defaultCwd).mockResolvedValue("C:\\work\\app");
    await ready();
    for (const path of ["src/a.ts", "C:\\work\\app\\src\\a.ts", "c:/Work/App/SRC/A.ts"]) await openFile(path);
    expect(rightProps().files.map((f) => f.path)).toEqual(["C:\\work\\app/src/a.ts"]);
    expect(tabIds().filter((id) => id.startsWith("file:"))).toEqual(["file:C:\\work\\app/src/a.ts"]);
    expect(calls("fs/readFile")).toHaveLength(1);
  });

  it("does not open a file of a workspace that was left while it was read", async () => {
    const read = deferred<unknown>();
    routes["fs/readFile"] = () => read.promise;
    sessions = [thread("t-2", { name: "Site work", cwd: "/work/site" })];
    await ready();
    act(() => void chatProps().onOpenFile(PATH));
    fireEvent.click(document.querySelector('.workspace-row[title="/work/site"]')!);
    await act(async () => read.resolve({ dataBase64: btoa("late") }));
    await settle();
    expect(chatProps().cwd).toBe("/work/site");
    expect(rightProps().files).toEqual([]);
    expect(tabIds()).toEqual(["changes", "files", "terminal-1"]);
  });

  it("forgets a file's text when its tab is closed", async () => {
    await ready();
    await openFile("/work/app/a.ts");
    await openFile("/work/app/b.ts");
    act(() => rightProps().onClosePane("file:/work/app/a.ts"));
    expect(rightProps().files.map((f) => f.path)).toEqual(["/work/app/b.ts"]);
    expect(tabIds()).toEqual(["changes", "files", "terminal-1", "file:/work/app/b.ts"]);
  });

  it("reads a closed file again the next time it is opened", async () => {
    await ready();
    await openFile();
    act(() => rightProps().onClosePane(`file:${PATH}`));
    await openFile();
    expect(calls("fs/readFile")).toHaveLength(2);
    expect(rightProps().files).toHaveLength(1);
  });

  it("keeps the open files when another kind of tab is closed", async () => {
    await ready();
    await openFile();
    act(() => rightProps().onClosePane("terminal-1"));
    expect(rightProps().files.map((f) => f.path)).toEqual([PATH]);
  });

  it("ignores the close of a tab that is not there", async () => {
    await ready();
    await openFile();
    act(() => rightProps().onClosePane("file:/work/app/never-opened.ts"));
    expect(rightProps().files.map((f) => f.path)).toEqual([PATH]);
    expect(tabIds()).toEqual(["changes", "files", "terminal-1", `file:${PATH}`]);
  });

  it("does not remember open files for the next launch: they belong to a workspace", async () => {
    await ready();
    await openFile();
    const saved = JSON.parse(localStorage.getItem("hcodex.panes")!) as { tabs: Array<{ id: string }>; active: string };
    expect(saved.tabs.map((t) => t.id)).toEqual(["changes", "files", "terminal-1"]);
    expect(saved.active).toBe("files");
  });
});

describe("App: unsaved edits", () => {
  const A = "/work/app/a.ts";
  const B = "/work/app/ghi chú.md";
  /** What is on the server's disk, by path. */
  let disk: Record<string, string>;
  const text = (b64: unknown) => new TextDecoder().decode(Uint8Array.from(atob(String(b64)), (c) => c.charCodeAt(0)));
  const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

  const edit = (path: string, content: string) => act(() => rightProps().setFiles((files) => files.map((f) => (f.path === path ? { ...f, content } : f))));
  /** The app with files open, the named ones edited. */
  async function open(edited: Record<string, string>, ...others: string[]) {
    await ready();
    for (const path of [...Object.keys(edited), ...others]) await act(async () => chatProps().onOpenFile(path));
    for (const [path, content] of Object.entries(edited)) edit(path, content);
  }

  const dialog = () => screen.queryByRole("alertdialog");
  const title = () => dialog()?.querySelector(".dialog-title")?.textContent;
  const answer = async (name: string) => {
    fireEvent.click(within(dialog()!).getByRole("button", { name }));
    await settle();
    await settle();
  };
  const openPaths = () => rightProps().files.map((f) => f.path);

  beforeEach(() => {
    disk = { [A]: "a on disk", [B]: "ghi chú trên đĩa" };
    sessions = [thread("t-1", { name: "Here" }), thread("t-2", { name: "Site work", cwd: "/work/site" })];
    routes["fs/readFile"] = ({ path }) => ({ dataBase64: b64(disk[String(path)]) });
    routes["fs/writeFile"] = ({ path, dataBase64 }) => {
      disk[String(path)] = text(dataBase64);
      return {};
    };
  });

  /** Every way out of the open files, and how to see that it was taken. */
  const WAYS: Array<[string, { leave: () => void; left: () => boolean }]> = [
    ["another folder is opened", { leave: () => fireEvent.click(document.querySelector('.workspace-row[title="/work/site"]')!), left: () => chatProps().cwd === "/work/site" }],
    ["a session of another folder is opened", { leave: () => fireEvent.click(sessionRow("Site work")), left: () => chatProps().rootId === "t-2" }],
    ["the tab is closed", { leave: () => act(() => rightProps().onClosePane(`file:${A}`)), left: () => !tabIds().includes(`file:${A}`) }],
    ["the window is closed", { leave: () => act(() => void server.closeWindow()), left: () => vi.mocked(transport.closeWindow).mock.calls.length > 0 }],
  ];

  describe.each(WAYS)("when %s", (_, { leave, left }) => {
    it("asks first, and Cancel leaves everything as it was", async () => {
      await open({ [A]: "edited" });
      leave();
      await settle();
      expect(title()).toBe("Save a.ts?");
      expect(left()).toBe(false);
      await answer("Cancel");
      expect(dialog()).toBeNull();
      expect(left()).toBe(false);
      expect(rightProps().files).toEqual([{ path: A, content: "edited", saved: "a on disk" }]);
      expect(resumeThread).not.toHaveBeenCalled();
      expect(disk[A]).toBe("a on disk");
    });

    it("writes the file on Save, then goes on", async () => {
      await open({ [A]: "đã sửa" });
      leave();
      await settle();
      await answer("Save");
      expect(disk[A]).toBe("đã sửa");
      expect(left()).toBe(true);
    });

    it("goes on without writing on Don't save", async () => {
      await open({ [A]: "edited" });
      leave();
      await settle();
      await answer("Don't save");
      expect(calls("fs/writeFile")).toEqual([]);
      expect(left()).toBe(true);
    });

    it("stays when the file cannot be written, and says why", async () => {
      routes["fs/writeFile"] = () => Promise.reject(new Error("disk full"));
      await open({ [A]: "edited" });
      leave();
      await settle();
      await answer("Save");
      expect(left()).toBe(false);
      expect(rightProps().files[0].content).toBe("edited");
      expect(footer()).toBe("could not save a.ts: disk full");
    });

    it("asks again before it overwrites what somebody else wrote meanwhile", async () => {
      await open({ [A]: "edited" });
      disk[A] = "written by an agent";
      leave();
      await settle();
      await answer("Save");
      expect(title()).toBe("a.ts changed on disk");
      await answer("Cancel");
      expect(left()).toBe(false);
      expect(disk[A]).toBe("written by an agent");
      expect(rightProps().files[0].content).toBe("edited");
    });

    it("asks nothing when there is nothing to lose", async () => {
      await open({}, A);
      leave();
      await settle();
      expect(dialog()).toBeNull();
      expect(left()).toBe(true);
    });
  });

  it("names all the files with edits, and saves them all", async () => {
    await open({ [A]: "a2", [B]: "b2" }, "/work/app/a.ts");
    WAYS[0][1].leave();
    await settle();
    expect(title()).toBe("Save 2 files?");
    expect(dialog()!.textContent).toContain("a.ts, ghi chú.md have edits that are not saved.");
    await answer("Save all");
    expect(disk).toEqual({ [A]: "a2", [B]: "b2" });
    expect(chatProps().cwd).toBe("/work/site");
  });

  it("keeps what is left to save when one of several cannot be written", async () => {
    routes["fs/writeFile"] = ({ path }) => (path === B ? Promise.reject(new Error("read-only")) : ((disk[String(path)] = "a2"), {}));
    await open({ [A]: "a2", [B]: "b2" });
    WAYS[0][1].leave();
    await settle();
    await answer("Save all");
    expect(chatProps().cwd).toBe(CWD);
    expect(rightProps().files.map((f) => [f.path, f.content === f.saved])).toEqual([[A, true], [B, false]]);
  });

  it("asks only about the file whose tab is closed", async () => {
    await open({ [A]: "a2", [B]: "b2" });
    act(() => rightProps().onClosePane(`file:${B}`));
    await settle();
    expect(title()).toBe("Save ghi chú.md?");
    await answer("Don't save");
    expect(openPaths()).toEqual([A]);
    expect(rightProps().files[0].content).toBe("a2");
  });

  it("are safe where the files stay open: a session of the same folder, a new session, Chat", async () => {
    await open({ [A]: "edited" });
    await openSession("Here");
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    await clickTab("Chat");
    expect(dialog()).toBeNull();
    expect(rightProps().files[0].content).toBe("edited");
  });

  it("are told to the window as they come and go, so that it knows when to ask", async () => {
    const told = () => last(vi.mocked(transport.setUnsaved).mock.calls)?.[0];
    await open({ [A]: "edited" });
    expect(told()).toBe(true);
    edit(A, "a on disk");
    expect(told()).toBe(false);
  });

  it("are asked about once when the window is closed again while the question is open", async () => {
    await open({ [A]: "edited" });
    act(() => void server.closeWindow());
    act(() => void server.closeWindow());
    await settle();
    await answer("Cancel");
    expect(dialog()).toBeNull();
    // And again at the next try.
    act(() => void server.closeWindow());
    await settle();
    expect(title()).toBe("Save a.ts?");
    await answer("Don't save");
    expect(transport.closeWindow).toHaveBeenCalledTimes(1);
  });

  it("hold the page when it is about to be loaded again, and only while there are any", async () => {
    const stays = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    await open({ [A]: "edited" });
    expect(stays()).toBe(true);
    edit(A, "a on disk");
    expect(stays()).toBe(false);
  });

  describe("after the server is gone", () => {
    const reload = vi.fn();
    let writeText: Mock<(text: string) => Promise<void>>;
    const restart = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Restart" }));
      await settle();
    };

    beforeEach(() => {
      vi.stubGlobal("location", { ...window.location, reload });
      writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, "clipboard");
    });

    it("are not dropped by Restart without a question, and can be copied first", async () => {
      await open({ [A]: "đã sửa" });
      act(() => server.exit());
      await restart();
      expect(title()).toBe("Restart with unsaved edits?");
      expect(reload).not.toHaveBeenCalled();
      await answer("Copy the text");
      expect(writeText.mock.calls).toEqual([["đã sửa"]]);
      // The question stays, and says that it was done.
      expect(within(dialog()!).getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel", "Copied", "Restart"]);
      await answer("Restart");
      expect(reload).toHaveBeenCalledTimes(1);
      // The page is let go this time.
      expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
    });

    it("are copied with their names when there are several", async () => {
      await open({ [A]: "a2", [B]: "b2" });
      act(() => server.exit());
      await restart();
      await answer("Copy the text");
      expect(writeText.mock.calls).toEqual([[`===== ${A} =====\na2\n===== ${B} =====\nb2`]]);
      await answer("Cancel");
      expect(reload).not.toHaveBeenCalled();
      expect(bootScreen()).not.toBeNull();
    });

    it("are not said to be copied when the clipboard refused", async () => {
      writeText.mockRejectedValue(new Error("denied"));
      await open({ [A]: "a2" });
      act(() => server.exit());
      await restart();
      await answer("Copy the text");
      expect(within(dialog()!).queryByRole("button", { name: "Copied" })).toBeNull();
      await answer("Cancel");
    });

    it("cannot be saved when the window is closed: the screen says so, and it stays open", async () => {
      await open({ [A]: "a2" });
      routes["fs/readFile"] = routes["fs/writeFile"] = () => Promise.reject(new Error("app-server is not running"));
      act(() => server.exit());
      act(() => void server.closeWindow());
      await settle();
      await answer("Save");
      expect(transport.closeWindow).not.toHaveBeenCalled();
      expect(bootScreen()!.querySelector("[role=alert]")!.textContent).toBe("could not save a.ts: app-server is not running");
    });

    it("are not asked about when there are none", async () => {
      await open({}, A);
      act(() => server.exit());
      await restart();
      expect(dialog()).toBeNull();
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });
});

describe("App: panel widths", () => {
  const sideHandle = () => document.querySelector<HTMLElement>(".sidebar .resizer.right")!;
  const rightHandle = () => document.querySelector<HTMLElement>(".right-host .resizer.left")!;
  const drag = (handle: HTMLElement, x: number) => {
    fireEvent.pointerDown(handle, { pointerId: 1 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: x });
    fireEvent.pointerUp(handle, { pointerId: 1 });
  };

  it("starts with the default sidebar and a workspace pane of 42% of the window", async () => {
    // jsdom's window is 1024 wide.
    expect(window.innerWidth).toBe(1024);
    await ready();
    expect(columns()).toBe("252px minmax(320px, 1fr) minmax(320px, 430px)");
  });

  it("starts with the widths saved the last time", async () => {
    localStorage.setItem("hcodex.sideWidth", "300");
    localStorage.setItem("hcodex.rightWidth", "500");
    await ready();
    expect(columns()).toBe("300px minmax(320px, 1fr) minmax(320px, 500px)");
  });

  it("has a handle on the right edge of the sidebar and one on the left edge of the workspace pane", async () => {
    await ready();
    expect(document.querySelectorAll('[role="separator"]')).toHaveLength(2);
    expect(sideHandle()).not.toBeNull();
    expect(rightHandle()).not.toBeNull();
  });

  it("makes the sidebar as wide as the pointer is far from the left, and remembers it", async () => {
    await ready();
    drag(sideHandle(), 300);
    expect(columns()).toBe("300px minmax(320px, 1fr) minmax(320px, 430px)");
    expect(localStorage.getItem("hcodex.sideWidth")).toBe("300");
  });

  it("keeps the sidebar between 200 and 440 pixels", async () => {
    await ready();
    drag(sideHandle(), 40);
    expect(columns().startsWith("200px ")).toBe(true);
    drag(sideHandle(), 900);
    expect(columns().startsWith("440px ")).toBe(true);
  });

  it("puts the sidebar back to its default on a double-click", async () => {
    await ready();
    drag(sideHandle(), 300);
    fireEvent.doubleClick(sideHandle());
    expect(columns().startsWith("252px ")).toBe(true);
    expect(localStorage.getItem("hcodex.sideWidth")).toBe("252");
  });

  it("makes the workspace pane as wide as the pointer is far from the right, and remembers it", async () => {
    await ready();
    drag(rightHandle(), 650);
    expect(columns()).toBe("252px minmax(320px, 1fr) minmax(320px, 374px)");
    expect(localStorage.getItem("hcodex.rightWidth")).toBe("374");
  });

  it("keeps the workspace pane at 320 pixels or more", async () => {
    await ready();
    drag(rightHandle(), 1000);
    expect(columns()).toBe("252px minmax(320px, 1fr) minmax(320px, 320px)");
  });

  it("leaves 320 pixels to the conversation, beside the sidebar as wide as it is", async () => {
    await ready();
    drag(rightHandle(), 100);
    // 1024 - 252 (sidebar) - 320 (conversation)
    expect(columns()).toBe("252px minmax(320px, 1fr) minmax(320px, 452px)");
    drag(sideHandle(), 440);
    drag(rightHandle(), 100);
    expect(columns()).toBe("440px minmax(320px, 1fr) minmax(320px, 320px)");
  });

  it("puts the workspace pane back to 42% of the window on a double-click", async () => {
    await ready();
    drag(rightHandle(), 650);
    fireEvent.doubleClick(rightHandle());
    expect(columns()).toBe("252px minmax(320px, 1fr) minmax(320px, 430px)");
  });

  it("keeps the sidebar's width when the workspace pane is hidden", async () => {
    await ready();
    drag(sideHandle(), 300);
    act(() => chatProps().onToggleRight());
    expect(columns()).toMatch(twoColumns(300));
  });
});

describe("App: what it never does on its own", () => {
  it("starts no thread and resumes none while starting", async () => {
    sessions = [thread("t-1")];
    await ready();
    expect(resumeThread).not.toHaveBeenCalled();
    expect(request.mock.calls.map(([method]) => method).filter((m) => m.startsWith("thread/") && m !== "thread/list")).toEqual([]);
  });

  it("sends nothing to the server but what starting and the sidebar need", async () => {
    await ready();
    await waitFor(() => expect(calls("thread/list")).toHaveLength(1));
    expect(request.mock.calls.map(([method]) => method).sort()).toEqual(
      ["config/read", "fs/createDirectory", "model/list", "model/list", "modelProvider/list", "thread/list"].sort(),
    );
  });
});

describe("App: telling the user of a session that finishes or asks", () => {
  const event = (over: Partial<SessionEvent> = {}): SessionEvent => ({ kind: "finished", threadId: "s1", title: "Write the README", detail: "Done.", ...over });
  const tell = async (e: SessionEvent) => {
    act(() => void server.tell(e));
    await settle();
  };

  beforeEach(async () => {
    sessions = [thread("s1"), thread("s2")];
    await ready();
    await openSession("s1");
    vi.mocked(transport.notify).mockClear();
    vi.mocked(markUnread).mockClear();
    vi.mocked(markRead).mockClear();
  });

  it("says nothing of the session in view while the window is in front", async () => {
    await tell(event());
    await tell(event({ kind: "question" }));
    expect(transport.notify).not.toHaveBeenCalled();
    expect(markUnread).not.toHaveBeenCalled();
  });

  it("shows a notification while the window is behind, and no mark on the session in view", async () => {
    vi.mocked(transport.inFront).mockResolvedValue(false);
    await tell(event());
    expect(vi.mocked(transport.notify).mock.calls).toEqual([[{ threadId: "s1", title: "Finished: Write the README", body: "Done." }]]);
    expect(markUnread).not.toHaveBeenCalled();
  });

  it("shows one for another session with the window in front, and marks that session", async () => {
    await tell(event({ threadId: "s2", kind: "failed" }));
    expect(vi.mocked(transport.notify).mock.calls).toMatchObject([[{ threadId: "s2", title: "Failed: Write the README" }]]);
    expect(vi.mocked(markUnread).mock.calls).toEqual([["s2", "failed"]]);
  });

  it("leaves the mark of a session that asks to its state", async () => {
    await tell(event({ threadId: "s2", kind: "question" }));
    expect(transport.notify).toHaveBeenCalledOnce();
    expect(markUnread).not.toHaveBeenCalled();
  });

  it("takes a session behind a page for one that is not in view", async () => {
    fireEvent.click(navRow("Skills"));
    await settle();
    await tell(event());
    expect(transport.notify).toHaveBeenCalledOnce();
    expect(vi.mocked(markUnread).mock.calls).toEqual([["s1", "finished"]]);
  });

  it("does not show a question of a thread it does not know when it is in view already", async () => {
    await tell(event({ kind: "question", threadId: null }));
    expect(transport.notify).not.toHaveBeenCalled();
    vi.mocked(transport.inFront).mockResolvedValue(false);
    await tell(event({ kind: "question", threadId: null }));
    expect(transport.notify).toHaveBeenCalledOnce();
  });

  it("takes the mark off a session when it is opened", async () => {
    await openSession("s2");
    expect(markRead).toHaveBeenCalledWith("s2");
  });

  it("opens the session of a notification that is clicked", async () => {
    routes["thread/read"] = ({ threadId }) => ({ thread: thread(String(threadId), { model: "gpt-5" }) });
    act(() => void server.clickNotification("s2"));
    await settle();
    await settle();
    expect(resumeThread).toHaveBeenLastCalledWith("s2", "code");
    expect(chatProps().rootId).toBe("s2");
    expect(chatProps().choice).toEqual({ provider: "hibox", model: "gpt-5" });
  });

  it("only closes the page over the session when that one is open already", async () => {
    fireEvent.click(navRow("Skills"));
    await settle();
    expect(pageTitle()).not.toBeNull();
    const before = vi.mocked(resumeThread).mock.calls.length;
    act(() => void server.clickNotification("s1"));
    await settle();
    expect(pageTitle()).toBeNull();
    expect(resumeThread).toHaveBeenCalledTimes(before);
  });

  it("stays where it is for a notification of no session", async () => {
    act(() => void server.clickNotification(null));
    await settle();
    expect(chatProps().rootId).toBe("s1");
  });

  it("says why, when the session of a notification cannot be opened", async () => {
    routes["thread/read"] = () => Promise.reject(new Error("thread not found"));
    act(() => void server.clickNotification("s2"));
    await settle();
    expect(footer()).toBe("open session failed: Error: thread not found");
    expect(chatProps().rootId).toBe("s1");
  });
});
