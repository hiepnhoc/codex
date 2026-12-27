// @vitest-environment jsdom
// What the Providers page asks of the app: after a provider changed, the model picker gets a
// catalog that was loaded again, and a choice that still names a provider that is there.
// Everything around the page is a stand-in here.
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, flush, render, screen } from "./dom";

import type { ChatPane } from "../src/components/ChatPane";
import type { Sidebar } from "../src/components/Sidebar";

type ChatProps = ComponentProps<typeof ChatPane>;
type SidebarProps = ComponentProps<typeof Sidebar>;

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
vi.mock("../src/lib/store", async (original) => ({
  ...(await original<typeof import("../src/lib/store")>()),
  wireStore: vi.fn(),
  resumeThread: vi.fn(),
  useThread: vi.fn(),
  useThreads: vi.fn(),
  useDiff: vi.fn(),
  useAgentRows: vi.fn(),
}));

const chat = vi.hoisted(() => ({ props: null as ChatProps | null }));
vi.mock("../src/components/ChatPane", () => ({
  ChatPane: (props: ChatProps) => {
    chat.props = props;
    return <div data-testid="chat-pane" />;
  },
}));
vi.mock("../src/components/RightPane", () => ({ RightPane: () => null }));
vi.mock("../src/components/Sidebar", () => ({
  Sidebar: ({ onPage, onNew, onKind }: SidebarProps) => (
    <>
      <button onClick={() => onKind("chat")}>Chat</button>
      <button onClick={() => onKind("code")}>Code</button>
      <button onClick={() => onPage("providers")}>Open providers</button>
      <button onClick={onNew}>New session</button>
    </>
  ),
}));

import App from "../src/App";
import { rpc } from "../src/lib/rpc";
import { useAgentRows, useDiff, useThread, useThreads } from "../src/lib/store";
import { transport } from "../src/lib/transport";

type Params = Record<string, unknown>;

const request = vi.mocked(rpc.request);
const CWD = "/work/app";

/** `model_provider` of the config; the page's "Make default" changes it. */
let defaultId: string;
/** The configured providers and what each lists; the page's "Remove" takes one out. */
let MODELS: Record<string, string[]>;
/** Answers that replace the server's own, by method. */
let override: Record<string, (params: Params) => unknown>;

function answer(method: string, params: Params): unknown {
  switch (method) {
    case "fs/createDirectory":
      return {};
    case "config/read":
      return { config: { model_provider: defaultId } };
    case "modelProvider/list":
      return {
        data: Object.keys(MODELS).map((id) => ({ id, name: id, canEdit: true, baseUrl: `https://${id}.example.dev/v1`, settings: { type: "customGateway", auth: { mode: "none" } } })),
        defaultProviderId: defaultId,
        canChangeDefault: true,
      };
    case "modelProvider/default/set":
      defaultId = String(params.providerId);
      return { status: "ok" };
    case "config/value/write": {
      const removed = /^model_providers\."([^"]+)"$/.exec(String(params.keyPath));
      if (!removed || params.value !== null) throw new Error(`unexpected edit ${String(params.keyPath)}`);
      delete MODELS[removed[1]];
      return { status: "ok" };
    }
    case "model/list":
      return { data: MODELS[String(params.modelProvider ?? defaultId)].map((model) => ({ model })), nextCursor: null };
    default:
      throw new Error(`unexpected request ${method}`);
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const settle = async () => {
  await act(flush);
  await act(flush);
};
/** The providers the model picker would offer, the default first. */
const picker = () => chat.props!.catalog.providers.map((p) => p.id);
const makeDefault = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Make default" }));
  await settle();
};

async function openProviders() {
  render(<App />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Open providers" }));
  await settle();
}

beforeEach(() => {
  defaultId = "hibox";
  MODELS = { hibox: ["gpt-5"], ollama: ["qwen3"] };
  override = {};
  chat.props = null;
  request.mockImplementation(((method: string, params?: unknown) => {
    const p = (params ?? {}) as Params;
    try {
      return Promise.resolve((override[method] ?? ((q: Params) => answer(method, q)))(p));
    } catch (e) {
      return Promise.reject(e);
    }
  }) as typeof rpc.request);
  vi.mocked(rpc.start).mockResolvedValue({ pid: 4242, codex_bin: "/usr/local/bin/hcodex", codex_home: null });
  vi.mocked(rpc.initialize).mockResolvedValue({ userAgent: "hcodex/0.1.7", codexHome: "/home/me/.hcodex", platformFamily: "unix", platformOs: "linux" });
  vi.mocked(rpc.onLog).mockReturnValue(() => {});
  vi.mocked(rpc.onExit).mockReturnValue(() => {});
  vi.mocked(transport.defaultCwd).mockResolvedValue(CWD);
  vi.mocked(useThread).mockReturnValue(null);
  vi.mocked(useThreads).mockReturnValue({});
  vi.mocked(useDiff).mockReturnValue("");
  vi.mocked(useAgentRows).mockReturnValue([]);
});

describe("App: the model picker after a provider changed", () => {
  it("loads the catalog again when the Providers page made another provider the default", async () => {
    await openProviders();
    expect(picker()).toEqual(["hibox", "ollama"]);
    await makeDefault();
    expect(picker()).toEqual(["ollama", "hibox"]);
    expect(chat.props!.catalog.defaultChoice.provider).toBe("ollama");
    // For the workspace the app is in, like the first time.
    expect(request.mock.calls.filter(([method, params]) => method === "config/read" && !(params as Params).excludeOrigins)).toEqual([
      ["config/read", { cwd: CWD }],
      ["config/read", { cwd: CWD }],
    ]);
  });

  it("moves the picker to the new default when no session is open", async () => {
    await openProviders();
    expect(chat.props!.choice).toEqual({ provider: "hibox", model: "gpt-5" });
    await makeDefault();
    expect(chat.props!.choice).toEqual({ provider: "ollama", model: "qwen3" });
  });

  it("keeps an open session on its provider, and starts the next new session on the new default", async () => {
    await openProviders();
    act(() => chat.props!.onRootChange("thr-1"));
    await makeDefault();
    // Sending on another provider would move the open session to it.
    expect(chat.props!.choice).toEqual({ provider: "hibox", model: "gpt-5" });
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    await settle();
    expect(chat.props!.choice).toEqual({ provider: "ollama", model: "qwen3" });
  });

  it("starts only the first new session after the change on the default: a later pick stays", async () => {
    await openProviders();
    act(() => chat.props!.onRootChange("thr-1"));
    await makeDefault();
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    await settle();
    act(() => chat.props!.onChoice({ provider: "hibox", model: "gpt-5" }));
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    await settle();
    expect(chat.props!.choice).toEqual({ provider: "hibox", model: "gpt-5" });
  });

  it("leaves the picker's own choice alone when the reload moved no default", async () => {
    await openProviders();
    act(() => chat.props!.onChoice({ provider: "ollama", model: "qwen3" }));
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await settle();
    expect(chat.props!.choice).toEqual({ provider: "ollama", model: "qwen3" });
    expect(picker()).toEqual(["hibox", "ollama"]);
  });

  it("moves the picker off a provider that was removed, open session or not", async () => {
    await openProviders();
    act(() => chat.props!.onChoice({ provider: "ollama", model: "qwen3" }));
    act(() => chat.props!.onRootChange("thr-1"));
    const removeOllama = () => fireEvent.click(screen.getAllByRole("button", { name: /^(Remove|Click again to remove)$/ })[1]);
    removeOllama();
    removeOllama();
    await settle();
    expect(picker()).toEqual(["hibox"]);
    expect(chat.props!.choice).toEqual({ provider: "hibox", model: "gpt-5" });
  });

  it("forgets a removed provider for the session left open in the other mode too", async () => {
    await openProviders();
    act(() => chat.props!.onRootChange("thr-1"));
    act(() => chat.props!.onChoice({ provider: "ollama", model: "qwen3" }));
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    act(() => chat.props!.onChoice({ provider: "hibox", model: "gpt-5" }));
    fireEvent.click(screen.getByRole("button", { name: "Open providers" }));
    await settle();
    const removeOllama = () => fireEvent.click(screen.getAllByRole("button", { name: /^(Remove|Click again to remove)$/ })[1]);
    removeOllama();
    removeOllama();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Code" }));
    expect(chat.props!.rootId).toBe("thr-1");
    expect(chat.props!.choice).toEqual({ provider: "hibox", model: "gpt-5" });
  });

  it("keeps the catalog of the latest change when an older reload answers after it", async () => {
    await openProviders();
    // The reload after the first change hangs on its config; the page's own reads carry `excludeOrigins`.
    const stale = deferred<unknown>();
    override["config/read"] = (params) => {
      if (params.excludeOrigins) return answer("config/read", params);
      delete override["config/read"];
      return stale.promise;
    };
    await makeDefault();
    expect(picker()).toEqual(["hibox", "ollama"]);
    await makeDefault();
    expect(picker()).toEqual(["hibox", "ollama"]);
    expect(defaultId).toBe("hibox");
    stale.resolve({ config: { model_provider: "ollama" } });
    await settle();
    expect(picker()).toEqual(["hibox", "ollama"]);
  });
});
