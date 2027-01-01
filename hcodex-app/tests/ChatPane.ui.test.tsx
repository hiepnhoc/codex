// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { useState } from "react";

// The one fake: the server. The store is the real one, fed with the notifications and the
// responses the app-server would send, so a test reads as what the server did and what the
// user then sees.
const rpc = vi.hoisted(() => ({
  request: vi.fn<(method: string, params?: unknown) => Promise<unknown>>(),
  notify: vi.fn(),
  onNotification: vi.fn<(method: string, cb: (params: unknown) => void) => () => void>(),
  onServerRequest: vi.fn<(method: string, handler: (params: unknown, id: number | string) => Promise<unknown>) => void>(),
  onLog: vi.fn(),
  onExit: vi.fn(),
}));
vi.mock("../src/lib/rpc", () => ({ rpc }));
vi.mock("../src/lib/open", () => ({ openExternal: vi.fn() }));
// An icon is told apart by its name here, not by its path data.
vi.mock("../src/components/Icon", async () => {
  const { createElement } = await import("react");
  return {
    Icon: ({ name }: { name: string }) => createElement("i", { "data-icon": name }),
    FileIcon: ({ name }: { name: string }) => createElement("i", { "data-file-icon": name }),
    Logo: () => createElement("i", { "data-logo": "" }),
  };
});

import { act, fireEvent, flush, render, screen, within } from "./dom";
import type { Catalog } from "../src/lib/models";
import type { ModelChoice, SessionKind } from "../src/lib/store";
import type { CommandExecutionRequestApprovalParams } from "../src/protocol/v2/CommandExecutionRequestApprovalParams";
import type { FileChangeRequestApprovalParams } from "../src/protocol/v2/FileChangeRequestApprovalParams";
import type { FileUpdateChange } from "../src/protocol/v2/FileUpdateChange";
import type { ItemCompletedNotification } from "../src/protocol/v2/ItemCompletedNotification";
import type { ItemStartedNotification } from "../src/protocol/v2/ItemStartedNotification";
import type { Thread } from "../src/protocol/v2/Thread";
import type { ThreadItem } from "../src/protocol/v2/ThreadItem";
import type { ThreadStartResponse } from "../src/protocol/v2/ThreadStartResponse";
import type { ThreadStatus } from "../src/protocol/v2/ThreadStatus";
import type { ThreadTokenUsageUpdatedNotification } from "../src/protocol/v2/ThreadTokenUsageUpdatedNotification";
import type { TokenUsageBreakdown } from "../src/protocol/v2/TokenUsageBreakdown";
import type { Turn } from "../src/protocol/v2/Turn";
import type { TurnCompletedNotification } from "../src/protocol/v2/TurnCompletedNotification";
import type { TurnPlanStep } from "../src/protocol/v2/TurnPlanStep";
import type { TurnPlanUpdatedNotification } from "../src/protocol/v2/TurnPlanUpdatedNotification";
import type { TurnStartedNotification } from "../src/protocol/v2/TurnStartedNotification";
import type { UserInput } from "../src/protocol/v2/UserInput";

// ---------------------------------------------------------------- fixtures

const ROOT = "thread-root";
const SUB = "thread-sub-0000aa";
const NEW = "thread-new";
const FORK = "thread-fork";
/** A fixed moment, for the tests that read a duration. */
const T0 = Date.UTC(2026, 11, 19, 3, 0, 0);

const CATALOG: Catalog = {
  defaultChoice: { provider: "local-proxy", model: "gpt-5" },
  providers: [
    { id: "local-proxy", name: "local-proxy", models: ["gpt-5", "gpt-5-mini"], error: null },
    { id: "openrouter", name: "OpenRouter", models: ["claude-sonnet"], error: null },
  ],
};
const CHOICE: ModelChoice = { provider: "local-proxy", model: "gpt-5" };
const OTHER: ModelChoice = { provider: "openrouter", model: "claude-sonnet" };

function thread(id: string, over: Partial<Thread> = {}): Thread {
  return {
    id,
    sessionId: "session-1",
    forkedFromId: null,
    parentThreadId: null,
    preview: "",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "legacy",
    modelProvider: "local-proxy",
    model: "gpt-5",
    reasoningEffort: null,
    createdAt: 0,
    updatedAt: 0,
    recencyAt: null,
    status: { type: "idle" },
    path: null,
    cwd: "/work/app",
    cliVersion: "0.1.7",
    originator: null,
    source: "appServer",
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    turns: [],
    ...over,
  };
}

const turn = (id: string, over: Partial<Turn> = {}): Turn => ({
  id,
  clientTurnId: null,
  rootTurnId: null,
  items: [],
  itemsView: "full",
  status: "inProgress",
  error: null,
  startedAt: null,
  completedAt: null,
  durationMs: null,
  ...over,
});

const ACTIVE: ThreadStatus = { type: "active", activeFlags: [] };
const WAITING: ThreadStatus = { type: "active", activeFlags: ["waitingOnApproval"] };

type Item<T extends ThreadItem["type"]> = Extract<ThreadItem, { type: T }>;

const textInput = (text: string): UserInput => ({ type: "text", text, text_elements: [] });

const userMessage = (id: string, ...content: Array<string | UserInput>): ThreadItem => ({
  type: "userMessage",
  id,
  clientId: null,
  content: content.map((c) => (typeof c === "string" ? textInput(c) : c)),
});

const agentMessage = (id: string, text = ""): ThreadItem => ({ type: "agentMessage", id, text, moderation: null, phase: null, memoryCitation: null, delivery: null, questions: null, fileEnvironment: null });

const reasoning = (id: string, ...summary: string[]): ThreadItem => ({ type: "reasoning", id, summary, content: [] });

const command = (id: string, over: Partial<Item<"commandExecution">> = {}): ThreadItem => ({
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

const change = (path: string, kind: "add" | "delete" | "update", diff: string): FileUpdateChange => ({
  path,
  kind: kind === "update" ? { type: "update", move_path: null } : { type: kind },
  diff,
});

const fileChange = (id: string, changes: FileUpdateChange[], status: Item<"fileChange">["status"] = "completed"): ThreadItem => ({ type: "fileChange", id, changes, status });

const tool = (id: string, over: Partial<Item<"mcpToolCall">> = {}): ThreadItem => ({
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

const subAgent = (id: string, agentThreadId: string, over: Partial<Item<"subAgentActivity">> = {}): ThreadItem => ({
  type: "subAgentActivity",
  id,
  kind: "started",
  agentThreadId,
  agentPath: "/root/reviewer",
  model: null,
  reasoningEffort: null,
  ...over,
});

const collab = (id: string, over: Partial<Item<"collabAgentToolCall">> = {}): ThreadItem => ({
  type: "collabAgentToolCall",
  id,
  tool: "spawnAgent",
  status: "completed",
  senderThreadId: ROOT,
  receiverThreadIds: [],
  prompt: null,
  model: null,
  reasoningEffort: null,
  agentsStates: {},
  ...over,
});

/** The item with the times the server recorded for it. */
const timed = (item: ThreadItem, startedAtMs: number, completedAtMs?: number): ThreadItem => ({ ...item, startedAtMs, completedAtMs });

const EDIT_DIFF = "@@ -1,2 +1,3 @@\n keep\n-old\n+new\n+more\n";

const commandApproval = (over: Partial<CommandExecutionRequestApprovalParams> = {}): CommandExecutionRequestApprovalParams => ({
  kind: "command",
  threadId: ROOT,
  turnId: "turn-1",
  itemId: "c1",
  startedAtMs: 0,
  environmentId: null,
  command: "rm -rf build",
  ...over,
});

const fileApproval = (over: Partial<FileChangeRequestApprovalParams> = {}): FileChangeRequestApprovalParams => ({ threadId: ROOT, turnId: "turn-1", itemId: "f1", startedAtMs: 0, ...over });

// ---------------------------------------------------------------- the fake server

type Params = Record<string, unknown>;

/** What the server answers to each request; a test replaces an entry to change the answer. */
let server: Record<string, (params: Params) => unknown>;
/** Threads `thread/read` finds. */
let saved: Record<string, Thread>;
let notify: Map<string, (params: unknown) => void>;
let serverRequests: Map<string, (params: unknown, id: number | string) => Promise<unknown>>;

/** A start, resume or fork response for `thread`, on the model and provider that were asked for. */
function adopted(t: Thread, params: Params = {}): ThreadStartResponse {
  return {
    thread: t,
    model: typeof params.model === "string" ? params.model : "gpt-5",
    modelProvider: typeof params.modelProvider === "string" ? params.modelProvider : "local-proxy",
    serviceTier: null,
    disabledPluginIds: [],
    cwd: t.cwd,
    instructionSources: [],
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
    reasoningEffort: null,
  };
}

const requests = () => rpc.request.mock.calls;

function last<T>(list: T[]): T {
  return list[list.length - 1];
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** The server sends a notification; the store handles it and the pane renders. */
function emit(method: string, params: unknown) {
  const handler = notify.get(method);
  if (!handler) throw new Error(`the store does not listen to ${method}`);
  act(() => handler(params));
}

/** Lets a request that is under way be answered, and what follows it render. */
const settle = () => act(flush);

const threadStarted = (t: Thread) => emit("thread/started", { thread: t });
const openRoot = (over: Partial<Thread> = {}) => threadStarted(thread(ROOT, over));
const openSub = (over: Partial<Thread> = {}) => threadStarted(thread(SUB, { parentThreadId: ROOT, model: "gpt-5-mini", ...over }));
const statusChanged = (threadId: string, status: ThreadStatus) => emit("thread/status/changed", { threadId, status });
const turnStarted = (threadId = ROOT, turnId = "turn-1") => emit("turn/started", { threadId, turn: turn(turnId) } satisfies TurnStartedNotification);
const turnCompleted = (threadId = ROOT, over: Partial<Turn> = {}) =>
  emit("turn/completed", { threadId, turn: turn("turn-1", { status: "completed", ...over }) } satisfies TurnCompletedNotification);
const turnFailed = (threadId: string, message: string | null) =>
  turnCompleted(threadId, { status: "failed", error: message == null ? null : { message, codexErrorInfo: null, additionalDetails: null, misalignment: null } });
const itemStarted = (item: ThreadItem, threadId = ROOT) => emit("item/started", { threadId, turnId: "turn-1", item, startedAtMs: 0 } satisfies ItemStartedNotification);
const itemCompleted = (item: ThreadItem, threadId = ROOT) => emit("item/completed", { threadId, turnId: "turn-1", item, completedAtMs: 0 } satisfies ItemCompletedNotification);
const messageDelta = (itemId: string, delta: string, threadId = ROOT) => emit("item/agentMessage/delta", { threadId, turnId: "turn-1", itemId, delta });
const outputDelta = (itemId: string, delta: string, threadId = ROOT) => emit("item/commandExecution/outputDelta", { threadId, turnId: "turn-1", itemId, delta });
const planUpdated = (steps: TurnPlanStep[], over: Partial<TurnPlanUpdatedNotification> = {}) =>
  emit("turn/plan/updated", { threadId: ROOT, turnId: "turn-1", explanation: null, plan: steps, ...over } satisfies TurnPlanUpdatedNotification);

const tokens = (totalTokens: number): TokenUsageBreakdown => ({ totalTokens, inputTokens: totalTokens, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 });
/** `used` is the context of the last request; the running total is made larger so it cannot be mistaken for it. */
const usageUpdated = (used: number, window: number | null, threadId = ROOT) =>
  emit("thread/tokenUsage/updated", { threadId, turnId: "turn-1", tokenUsage: { total: tokens(used * 7), last: tokens(used), modelContextWindow: window } } satisfies ThreadTokenUsageUpdatedNotification);

/** The server asks for an approval; the promise is its answer. */
function askApproval(kind: "command" | "file", id: number, params: CommandExecutionRequestApprovalParams | FileChangeRequestApprovalParams): Promise<unknown> {
  const handler = serverRequests.get(kind === "command" ? "item/commandExecution/requestApproval" : "item/fileChange/requestApproval")!;
  let answer!: Promise<unknown>;
  act(() => {
    answer = handler(params, id);
  });
  return answer;
}

// ---------------------------------------------------------------- the pane under test

let ChatPane: typeof import("../src/components/ChatPane").ChatPane;
let store: typeof import("../src/lib/store");

const spies = {
  onChoice: vi.fn<(c: ModelChoice) => void>(),
  onRootChange: vi.fn<(id: string | null) => void>(),
  onOpenAgent: vi.fn<(id: string) => void>(),
  onOpenFile: vi.fn<(path: string, line?: number) => void>(),
  onToggleRight: vi.fn<() => void>(),
  onShowAgents: vi.fn<() => void>(),
};

type Init = {
  kind?: SessionKind;
  cwd?: string;
  catalog?: Catalog;
  choice?: ModelChoice;
  rootId?: string | null;
  rightOpen?: boolean;
  /** The user has left the session a new thread was made for, so the app does not open it. */
  gone?: boolean;
};

/** What App does around the pane: it owns the open thread and the model. */
function Session({ init }: { init: Init }) {
  const [rootId, setRootId] = useState(init.rootId ?? null);
  const [choice, setChoice] = useState(init.choice ?? CHOICE);
  return (
    <ChatPane
      kind={init.kind ?? "code"}
      cwd={init.cwd ?? "/work/app"}
      catalog={init.catalog ?? CATALOG}
      choice={choice}
      onChoice={(c) => {
        spies.onChoice(c);
        setChoice(c);
      }}
      rootId={rootId}
      onRootChange={(id) => {
        spies.onRootChange(id);
        if (init.gone) return false;
        setRootId(id);
      }}
      onOpenFile={spies.onOpenFile}
      onOpenAgent={spies.onOpenAgent}
      rightOpen={init.rightOpen ?? false}
      onToggleRight={spies.onToggleRight}
      onShowAgents={spies.onShowAgents}
    />
  );
}

const show = (init: Init = {}) => render(<Session init={init} />);
/** An open session on the main thread. */
const showRoot = (init: Init = {}) => show({ rootId: ROOT, ...init });

const one = <E extends Element = HTMLElement>(selector: string) => document.querySelector<E>(selector);
const all = <E extends Element = HTMLElement>(selector: string) => Array.from(document.querySelectorAll<E>(selector));
const texts = (selector: string) => all(selector).map((e) => e.textContent);

const title = () => one(".chat-title")!.textContent;
const composer = () => one<HTMLTextAreaElement>(".composer textarea")!;
const sendButton = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Send" });
const stopButton = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Stop" });
const errorText = () => one(".items .error")?.textContent;

const type = (text: string) => fireEvent.change(composer(), { target: { value: text } });

/** Presses a key in the composer and waits for what it started. Returns false when the key's default action was prevented. */
async function press(init: KeyboardEventInit): Promise<boolean> {
  let passed = true;
  await act(async () => {
    passed = fireEvent.keyDown(composer(), init);
    await flush();
  });
  return passed;
}

async function send(text: string) {
  type(text);
  await press({ key: "Enter" });
}

async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
    await flush();
  });
}

const turnInput = (threadId: string, text: string, model: string | null = "gpt-5") => ["turn/start", { threadId, input: [{ type: "text", text, text_elements: [] }], model }];

const steered = (text: string, turnId = "turn-1") => ["turn/steer", { threadId: ROOT, input: [{ type: "text", text, text_elements: [] }], expectedTurnId: turnId, clientUserMessageId: expect.any(String) }];

const scrollTo = vi.fn<(options: ScrollToOptions) => void>();
let errors: MockInstance<typeof console.error>;

beforeEach(async () => {
  // jsdom lays nothing out: the two scroll calls of the pane and of the model menu do not exist there.
  Object.defineProperty(Element.prototype, "scrollTo", { value: scrollTo, configurable: true, writable: true });
  Object.defineProperty(Element.prototype, "scrollIntoView", { value: () => {}, configurable: true, writable: true });
  errors = vi.spyOn(console, "error").mockImplementation(() => {});

  notify = new Map();
  serverRequests = new Map();
  saved = {};
  server = {
    "thread/start": (p) => adopted(thread(NEW, { cwd: String(p.cwd) }), p),
    "thread/fork": (p) => adopted(thread(FORK), p),
    "thread/read": (p) => {
      const found = saved[String(p.threadId)];
      if (!found) throw new Error("thread not found");
      return { thread: found };
    },
    "turn/start": () => ({}),
    "turn/steer": (p) => ({ turnId: p.expectedTurnId }),
    "turn/interrupt": () => ({}),
  };
  rpc.request.mockImplementation(async (method, params) => {
    const respond = server[method];
    if (!respond) throw new Error(`unexpected request ${method}`);
    return respond((params ?? {}) as Params);
  });
  rpc.onNotification.mockImplementation((method, cb) => {
    notify.set(method, cb);
    return () => {};
  });
  rpc.onServerRequest.mockImplementation((method, handler) => {
    serverRequests.set(method, handler);
  });

  // The store is module state: every test gets a new one, and the pane that reads it.
  vi.resetModules();
  store = await import("../src/lib/store");
  ({ ChatPane } = await import("../src/components/ChatPane"));
  store.wireStore();
});

afterEach(() => {
  vi.useRealTimers();
  // React reports a state update outside `act`, a duplicate key and the like through console.error.
  expect(errors.mock.calls).toEqual([]);
});

// ---------------------------------------------------------------- header

describe("header: title", () => {
  it("names a session that has no thread yet by its kind", () => {
    const code = show();
    expect(title()).toBe("New session");
    code.unmount();
    show({ kind: "chat" });
    expect(title()).toBe("New chat");
  });

  it("shows the name the server gave the thread", () => {
    openRoot({ name: "Sửa lỗi đăng nhập", preview: "ignored" });
    showRoot();
    expect(title()).toBe("Sửa lỗi đăng nhập");
  });

  it("shows the first line of the thread's preview when it has no name", () => {
    openRoot({ preview: "Add tests\nfor the composer" });
    showRoot();
    expect(title()).toBe("Add tests");
  });

  it("uses the first line of the first message while the thread is untitled", () => {
    openRoot();
    showRoot();
    itemCompleted(userMessage("u1", "Viết unit test\ncho ChatPane"));
    itemCompleted(userMessage("u2", "a later message"));
    expect(title()).toBe("Viết unit test");
  });

  it("reads only the text of a first message that also carries an image", () => {
    openRoot();
    showRoot();
    itemCompleted(userMessage("u1", { type: "localImage", path: "/tmp/shot.png" }, "what is this?"));
    expect(title()).toBe("what is this?");
  });

  it("keeps the kind's name when the first message is blank", () => {
    openRoot();
    showRoot();
    itemCompleted(userMessage("u1", " \n\n "));
    expect(title()).toBe("New session");
  });

  it("keeps the kind's name for an untitled thread without a message", () => {
    openRoot();
    showRoot({ kind: "chat" });
    itemCompleted(agentMessage("a1", "Hello"));
    expect(title()).toBe("New chat");
  });

  it("keeps the kind's name while the store does not know the thread", () => {
    show({ rootId: "thread-not-loaded" });
    expect(title()).toBe("New session");
    expect(stopButton()).toBeNull();
  });

  it("follows the thread when the server renames it", () => {
    openRoot({ name: "First" });
    showRoot();
    openRoot({ name: "Second" });
    expect(title()).toBe("Second");
  });
});

describe("header: side pane button", () => {
  const toggle = () => screen.queryByRole("button", { name: "Toggle side pane" });

  it("offers to show the side pane of a code session and tells the app on a click", () => {
    show();
    expect(toggle()!.getAttribute("title")).toBe("Show files, changes and terminal");
    fireEvent.click(toggle()!);
    expect(spies.onToggleRight).toHaveBeenCalledTimes(1);
  });

  it("offers to hide the side pane when it is open", () => {
    show({ rightOpen: true });
    expect(toggle()!.getAttribute("title")).toBe("Hide the side pane");
  });

  it("has no side pane in a chat", () => {
    show({ kind: "chat" });
    expect(toggle()).toBeNull();
  });
});

describe("header: sub-agents of the session", () => {
  const pill = () => one(".chat-header .pill");
  const startSub = (id: string, status: ThreadStatus) => threadStarted(thread(id, { parentThreadId: ROOT, status }));

  it("shows nothing while the session has no sub-agent", () => {
    openRoot();
    showRoot();
    expect(pill()).toBeNull();
  });

  it("counts one running sub-agent in the singular", () => {
    openRoot();
    startSub("sub-1", ACTIVE);
    showRoot();
    expect(pill()!.textContent).toBe("1 subagent running");
    expect(pill()!.classList.contains("live")).toBe(true);
  });

  it("counts a sub-agent that waits for an approval as running", () => {
    openRoot();
    startSub("sub-1", ACTIVE);
    startSub("sub-2", WAITING);
    showRoot();
    expect(pill()!.textContent).toBe("2 subagents running");
  });

  it("adds how many are done while others still run", () => {
    openRoot();
    startSub("sub-1", ACTIVE);
    startSub("sub-2", { type: "idle" });
    startSub("sub-3", { type: "idle" });
    showRoot();
    expect(pill()!.textContent).toBe("1 subagent running · 2 done");
  });

  it("counts them all, without the live mark, once none runs", () => {
    openRoot();
    startSub("sub-1", { type: "idle" });
    showRoot();
    expect(pill()!.textContent).toBe("1 subagent");
    expect(pill()!.classList.contains("live")).toBe(false);
    startSub("sub-2", { type: "idle" });
    expect(pill()!.textContent).toBe("2 subagents");
  });

  it("updates when a sub-agent finishes", () => {
    openRoot();
    startSub("sub-1", ACTIVE);
    showRoot();
    turnCompleted("sub-1");
    expect(pill()!.textContent).toBe("1 subagent");
  });

  it("does not count the sub-agents of another session", () => {
    openRoot();
    threadStarted(thread("other-root"));
    threadStarted(thread("other-sub", { parentThreadId: "other-root", status: ACTIVE }));
    showRoot();
    expect(pill()).toBeNull();
  });

  it("asks the app to show the agents on a click", () => {
    openRoot();
    startSub("sub-1", ACTIVE);
    showRoot();
    fireEvent.click(pill()!);
    expect(spies.onShowAgents).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------- empty transcript

describe("welcome", () => {
  it("asks what to work on and names the workspace folder in a code session", () => {
    show({ cwd: "/home/dev/projects/hcodex-app" });
    expect(one(".welcome-title")!.textContent).toBe("What should we work on?");
    expect(one(".welcome-sub")!.textContent!.trim()).toBe("hcodex-app");
    expect(one(".welcome [data-logo]")).not.toBeNull();
  });

  it("names the folder of a Windows path, diacritics and spaces included", () => {
    show({ cwd: "C:\\Users\\dev\\dự án mới" });
    expect(one(".welcome-sub")!.textContent!.trim()).toBe("dự án mới");
  });

  it("shows the whole path when it has no last part", () => {
    show({ cwd: "/" });
    expect(one(".welcome-sub")!.textContent!.trim()).toBe("/");
  });

  it("says a chat is read-only", () => {
    show({ kind: "chat", cwd: "/home/dev/chat" });
    expect(one(".welcome-title")!.textContent).toBe("Ask anything");
    expect(one(".welcome-sub")!.textContent).toBe("Chat is read-only: nothing here changes your files.");
  });

  it("goes away with the first item of the thread", () => {
    openRoot();
    showRoot();
    expect(one(".welcome")).not.toBeNull();
    itemCompleted(userMessage("u1", "hi"));
    expect(one(".welcome")).toBeNull();
  });
});

// ---------------------------------------------------------------- composer

describe("composer: at rest", () => {
  it("invites a task in a code session and a message in a chat", () => {
    const code = show();
    expect(composer().placeholder).toBe("Message or give a task");
    expect(one(".composer-status")!.textContent).toBe("Edits stay inside the workspace; anything else asks first");
    code.unmount();
    show({ kind: "chat" });
    expect(composer().placeholder).toBe("Message hcodex");
    expect(one(".composer-status")!.textContent).toBe("Read-only: answers without touching your files");
  });

  it("cannot send while the composer is empty or holds only blanks", () => {
    show();
    expect(sendButton()!.disabled).toBe(true);
    type("   \n\t ");
    expect(sendButton()!.disabled).toBe(true);
    type("x");
    expect(sendButton()!.disabled).toBe(false);
    type("");
    expect(sendButton()!.disabled).toBe(true);
  });

  it("shows the chosen model and its provider", () => {
    show({ choice: OTHER });
    expect(one(".model-button")!.textContent).toBe("claude-sonnetopenrouter");
  });
});

describe("composer: the first message of a session", () => {
  it("starts a writable thread in the workspace, then sends the text on it and clears the composer", async () => {
    show({ cwd: "/work/app" });
    await send("hello");
    expect(requests()).toEqual([
      ["thread/start", { cwd: "/work/app", model: "gpt-5", modelProvider: "local-proxy", approvalPolicy: "on-request", sandbox: "workspace-write" }],
      turnInput(NEW, "hello"),
    ]);
    expect(composer().value).toBe("");
  });

  it("tells the app which thread the session now is", async () => {
    show();
    await send("hello");
    expect(spies.onRootChange.mock.calls).toEqual([[NEW]]);
  });

  it("starts a chat read-only, never asking for approval", async () => {
    show({ kind: "chat", cwd: "/home/dev/chat" });
    await send("hello");
    expect(requests()[0]).toEqual([
      "thread/start",
      { cwd: "/home/dev/chat", model: "gpt-5", modelProvider: "local-proxy", approvalPolicy: "never", sandbox: "read-only", developerInstructions: expect.stringContaining("chat session") },
    ]);
  });

  it("makes sub-agents use the session's model on a provider that is not the default one", async () => {
    show({ choice: OTHER });
    await send("hello");
    expect(requests()).toEqual([
      [
        "thread/start",
        { cwd: "/work/app", model: "claude-sonnet", modelProvider: "openrouter", approvalPolicy: "on-request", sandbox: "workspace-write", config: { "agents.default_subagent_model": "claude-sonnet" } },
      ],
      turnInput(NEW, "hello", "claude-sonnet"),
    ]);
  });

  it("does the same while the catalog names no provider, as no provider is known to be the default", async () => {
    show({ catalog: { defaultChoice: CHOICE, providers: [] } });
    await send("hello");
    expect(requests()[0][1]).toMatchObject({ modelProvider: "local-proxy", config: { "agents.default_subagent_model": "gpt-5" } });
  });

  it("leaves model and provider to the server when none is chosen", async () => {
    show({ choice: { provider: "", model: "" } });
    await send("hello");
    expect(requests()).toEqual([
      ["thread/start", { cwd: "/work/app", model: null, modelProvider: null, approvalPolicy: "on-request", sandbox: "workspace-write" }],
      turnInput(NEW, "hello", null),
    ]);
  });

  it("sends on a click on the send button too", async () => {
    show();
    type("hello");
    await click(sendButton()!);
    expect(requests().map(([method]) => method)).toEqual(["thread/start", "turn/start"]);
    expect(composer().value).toBe("");
  });

  it("shows the session as working once the message is sent, with a way to stop it", async () => {
    show();
    await send("hello");
    expect(one(".working")!.textContent).toBe("Working");
    expect(stopButton()).not.toBeNull();
    expect(sendButton()).toBeNull();
  });

  it("starts only one thread when Enter is pressed again before the server answered", async () => {
    const start = deferred<ThreadStartResponse>();
    server["thread/start"] = () => start.promise;
    show();
    await send("one");
    // The thread does not exist yet: the pane works, and there is nothing to stop.
    expect(one(".working")).not.toBeNull();
    expect(stopButton()).toBeNull();
    await send("two");
    expect(requests()).toHaveLength(1);
    expect(composer().value).toBe("two");
    await act(async () => {
      start.resolve(adopted(thread(NEW)));
      await flush();
    });
    expect(requests().slice(1)).toEqual([turnInput(NEW, "one")]);
  });
});

describe("composer: a message in an open session", () => {
  it("sends the text on the open thread, without starting another", async () => {
    openRoot();
    showRoot();
    await send("next step");
    expect(requests()).toEqual([turnInput(ROOT, "next step")]);
    expect(spies.onRootChange).not.toHaveBeenCalled();
    expect(composer().value).toBe("");
  });

  it("sends the model chosen now, not the one the thread started with", async () => {
    openRoot({ model: "gpt-5" });
    showRoot({ choice: { provider: "local-proxy", model: "gpt-5-mini" } });
    await send("cheaper please");
    expect(requests()).toEqual([turnInput(ROOT, "cheaper please", "gpt-5-mini")]);
  });

  it("trims the blanks around the text and keeps the line breaks inside", async () => {
    openRoot();
    showRoot();
    await send("  \n first line\n\n  second line \n\n");
    expect(requests()).toEqual([turnInput(ROOT, "first line\n\n  second line")]);
  });

  it("sends Vietnamese text as typed, diacritics untouched", async () => {
    openRoot();
    showRoot();
    const text = "Hãy sửa lỗi đăng nhập ở tệp «người_dùng.ts», rồi chạy lại kiểm thử nhé — cảm ơn!";
    await send(text);
    expect(requests()).toEqual([turnInput(ROOT, text)]);
  });

  it("sends a very long text whole", async () => {
    openRoot();
    showRoot();
    const text = "dòng rất dài ".repeat(20_000).trim();
    await send(text);
    expect(requests()).toEqual([turnInput(ROOT, text)]);
  });

  it("sends nothing for an empty composer or one that holds only blanks", async () => {
    openRoot();
    showRoot();
    await press({ key: "Enter" });
    type("  \n \t ");
    await press({ key: "Enter" });
    expect(requests()).toEqual([]);
    // What was typed stays; nothing was sent, so nothing is cleared.
    expect(composer().value).toBe("  \n \t ");
  });
});

describe("composer: keyboard", () => {
  beforeEach(() => {
    openRoot();
    showRoot();
    type("hello");
  });

  it("sends on Enter and keeps the key from adding a line", async () => {
    expect(await press({ key: "Enter" })).toBe(false);
    expect(requests()).toEqual([turnInput(ROOT, "hello")]);
  });

  it("leaves Shift+Enter to add a line", async () => {
    expect(await press({ key: "Enter", shiftKey: true })).toBe(true);
    expect(requests()).toEqual([]);
    expect(composer().value).toBe("hello");
  });

  it("leaves Enter to the input method while it composes, as when a Vietnamese word is being typed", async () => {
    expect(await press({ key: "Enter", isComposing: true })).toBe(true);
    expect(requests()).toEqual([]);
    expect(composer().value).toBe("hello");
  });

  it("sends on the Enter that follows the composition", async () => {
    await press({ key: "Enter", isComposing: true });
    await press({ key: "Enter" });
    expect(requests()).toEqual([turnInput(ROOT, "hello")]);
  });

  it("sends on Enter held with Ctrl or Alt as well", async () => {
    await press({ key: "Enter", ctrlKey: true });
    expect(requests()).toEqual([turnInput(ROOT, "hello")]);
  });

  it("does nothing on any other key", async () => {
    for (const key of ["a", "Escape", "Tab", " ", "ArrowUp"]) expect(await press({ key }), key).toBe(true);
    expect(requests()).toEqual([]);
    expect(composer().value).toBe("hello");
  });
});

describe("composer: another provider for the same conversation", () => {
  const badge = () => one(".composer-bar .warn");

  it("warns that the next message switches provider", () => {
    openRoot({ modelProvider: "local-proxy" });
    showRoot({ choice: OTHER });
    expect(badge()!.textContent).toBe("switches provider");
    expect(badge()!.getAttribute("title")).toBe("The next message continues this conversation on the new provider");
  });

  it("does not warn for another model of the same provider", () => {
    openRoot({ modelProvider: "local-proxy" });
    showRoot({ choice: { provider: "local-proxy", model: "gpt-5-mini" } });
    expect(badge()).toBeNull();
  });

  it("does not warn before there is a thread, or when no provider is chosen", () => {
    const fresh = show({ choice: OTHER });
    expect(badge()).toBeNull();
    fresh.unmount();
    openRoot();
    showRoot({ choice: { provider: "", model: "gpt-5" } });
    expect(badge()).toBeNull();
  });

  it("forks the thread onto the new provider and sends the message on the fork", async () => {
    openRoot();
    showRoot({ choice: OTHER });
    await send("continue there");
    expect(requests()).toEqual([
      [
        "thread/fork",
        { threadId: ROOT, modelProvider: "openrouter", model: "claude-sonnet", approvalPolicy: "on-request", sandbox: "workspace-write", config: { "agents.default_subagent_model": "claude-sonnet" } },
      ],
      turnInput(FORK, "continue there", "claude-sonnet"),
    ]);
    expect(spies.onRootChange.mock.calls).toEqual([[FORK]]);
  });

  it("shows the conversation so far on the fork, and no longer warns", async () => {
    openRoot();
    server["thread/fork"] = (p) => adopted(thread(FORK, { turns: [turn("turn-0", { status: "completed", items: [userMessage("u1", "earlier question"), agentMessage("a1", "earlier answer")] })] }), p);
    showRoot({ choice: OTHER });
    await send("continue there");
    expect(texts(".msg.user")).toEqual(["earlier question"]);
    expect(texts(".msg.assistant .md")).toEqual(["earlier answer"]);
    expect(badge()).toBeNull();
  });

  it("forks a chat read-only", async () => {
    openRoot();
    showRoot({ kind: "chat", choice: OTHER });
    await send("continue there");
    expect(requests()[0][1]).toMatchObject({ threadId: ROOT, approvalPolicy: "never", sandbox: "read-only" });
  });

  it("starts a new thread there when the conversation has no turn to fork from", async () => {
    openRoot({ cwd: "/work/app" });
    server["thread/fork"] = () => {
      throw new Error("no rollout found for thread id thread-root");
    };
    showRoot({ choice: OTHER });
    await send("first message");
    expect(requests().map(([method]) => method)).toEqual(["thread/fork", "thread/start", "turn/start"]);
    expect(requests()[1][1]).toMatchObject({ cwd: "/work/app", modelProvider: "openrouter", model: "claude-sonnet" });
    expect(requests()[2]).toEqual(turnInput(NEW, "first message", "claude-sonnet"));
    expect(spies.onRootChange.mock.calls).toEqual([[NEW]]);
  });

  it("reports any other failure to fork and sends nothing", async () => {
    openRoot();
    server["thread/fork"] = () => {
      throw new Error("provider openrouter is not configured");
    };
    showRoot({ choice: OTHER });
    await send("continue there");
    expect(requests().map(([method]) => method)).toEqual(["thread/fork"]);
    expect(errorText()).toBe("Error: provider openrouter is not configured");
    expect(spies.onRootChange).not.toHaveBeenCalled();
  });
});

describe("composer: while a turn runs", () => {
  it("offers to stop instead of to send", () => {
    openRoot();
    showRoot();
    turnStarted();
    expect(stopButton()).not.toBeNull();
    expect(sendButton()).toBeNull();
  });

  it("interrupts the turn of the main thread on a click on stop", async () => {
    openRoot();
    showRoot();
    turnStarted();
    await click(stopButton()!);
    expect(requests()).toEqual([["turn/interrupt", { threadId: ROOT, turnId: "turn-1" }]]);
  });

  it("shows nothing when the interrupt itself fails", async () => {
    openRoot();
    server["turn/interrupt"] = () => {
      throw new Error("no turn to interrupt");
    };
    showRoot();
    turnStarted();
    await click(stopButton()!);
    expect(errorText()).toBeUndefined();
  });

  it("offers to send next to stop once something is typed", () => {
    openRoot();
    showRoot();
    turnStarted();
    type("   ");
    expect(sendButton()).toBeNull();
    type("wait, also do this");
    expect(sendButton()).not.toBeNull();
    expect(stopButton()).not.toBeNull();
  });

  it("adds what is typed to the running turn on Enter, and shows it as not read yet", async () => {
    openRoot();
    showRoot();
    turnStarted();
    await send("  wait, also do this ");
    expect(requests()).toEqual([steered("wait, also do this")]);
    expect(composer().value).toBe("");
    expect(texts(".msg.user.pending")).toEqual(["wait, also do this"]);
    expect(one(".pending-note")!.textContent).toBe("The agent reads it at its next step");
  });

  it("does the same on a click on send", async () => {
    openRoot();
    showRoot();
    turnStarted();
    type("also this");
    await click(sendButton()!);
    expect(requests()).toEqual([steered("also this")]);
  });

  it("shows the message once, as any other, when the agent has read it", async () => {
    openRoot();
    showRoot();
    turnStarted();
    await send("also this");
    const id = (last(requests())[1] as Params).clientUserMessageId as string;
    itemStarted({ type: "userMessage", id: "u2", clientId: id, content: [{ type: "text", text: "also this", text_elements: [] }] });
    expect(texts(".msg.user")).toEqual(["also this"]);
    expect(one(".pending")).toBeNull();
    expect(one(".pending-note")).toBeNull();
  });

  it("says that a question comes first while the turn waits for its answer", async () => {
    openRoot();
    showRoot();
    turnStarted();
    void askApproval("command", 7, commandApproval());
    statusChanged(ROOT, WAITING);
    await send("use pnpm");
    expect(one(".pending-note")!.textContent).toBe("The agent reads it after you answer the question below");
  });

  it("puts the message back in front of what is being typed when the turn is stopped first", async () => {
    openRoot();
    showRoot();
    turnStarted();
    await send("also this");
    type("half a");
    turnCompleted(ROOT, { status: "interrupted" });
    expect(composer().value).toBe("also this\nhalf a");
    expect(one(".pending")).toBeNull();
    expect(texts(".notice")).toEqual(["The agent stopped before it read your message. It is back in the box."]);
  });

  it("stays on the session's provider for the running turn, whatever is picked for the next", async () => {
    openRoot();
    showRoot({ choice: OTHER });
    turnStarted();
    await send("also this");
    expect(requests()).toEqual([steered("also this")]);
  });

  it("invites to add to the task, and to give one again once the turn is over", () => {
    openRoot();
    showRoot();
    const rest = composer().placeholder;
    turnStarted();
    expect(composer().placeholder).toBe("Add to the running task");
    turnCompleted();
    expect(composer().placeholder).toBe(rest);
  });

  it("keeps what is typed while the thread is still being made: there is no turn to add to", async () => {
    server["thread/start"] = () => new Promise(() => {});
    show();
    await send("first");
    await send("second");
    expect(requests().map(([method]) => method)).toEqual(["thread/start"]);
    expect(composer().value).toBe("second");
  });

  it("offers to stop while the turn waits for an approval", () => {
    openRoot();
    showRoot();
    statusChanged(ROOT, WAITING);
    expect(stopButton()).not.toBeNull();
  });

  it("offers to send again when the turn ends, and then sends what was typed", async () => {
    openRoot();
    showRoot();
    turnStarted();
    type("next");
    turnCompleted();
    expect(stopButton()).toBeNull();
    expect(sendButton()!.disabled).toBe(false);
    await press({ key: "Enter" });
    expect(requests()).toEqual([turnInput(ROOT, "next")]);
  });
});

describe("composer: when sending fails", () => {
  it("shows why the thread could not be started, and is ready for another try", async () => {
    server["thread/start"] = () => {
      throw new Error("app-server is not running");
    };
    show();
    await send("hello");
    expect(errorText()).toBe("Error: app-server is not running");
    expect(requests().map(([method]) => method)).toEqual(["thread/start"]);
    expect(spies.onRootChange).not.toHaveBeenCalled();
    expect(one(".working")).toBeNull();
    expect(sendButton()).not.toBeNull();
  });

  it("drops that error when the next message goes through", async () => {
    const refuse = () => {
      throw new Error("app-server is not running");
    };
    const accept = server["thread/start"];
    server["thread/start"] = refuse;
    show();
    await send("hello");
    server["thread/start"] = accept;
    await send("hello again");
    expect(errorText()).toBeUndefined();
    expect(last(requests())).toEqual(turnInput(NEW, "hello again"));
  });

  it("drops that error in an open session as soon as the next message is under way", async () => {
    openRoot();
    server["turn/start"] = () => {
      throw new Error("429 quota exhausted");
    };
    showRoot();
    await send("hello");
    expect(errorText()).toBe("Error: 429 quota exhausted");
    server["turn/start"] = () => new Promise(() => {});
    await send("hello again");
    expect(errorText()).toBeUndefined();
  });

  it("drops the error of a failed move to another provider the same way", async () => {
    openRoot();
    server["thread/fork"] = () => {
      throw new Error("provider openrouter is not configured");
    };
    showRoot({ choice: OTHER });
    await send("try the other provider");
    expect(errorText()).toBe("Error: provider openrouter is not configured");
    server["thread/fork"] = () => new Promise(() => {});
    await send("and again");
    expect(errorText()).toBeUndefined();
  });

  it("shows the failure to send rather than the failure of the turn before it", async () => {
    openRoot();
    server["thread/fork"] = () => {
      throw new Error("provider openrouter is not configured");
    };
    showRoot({ choice: OTHER });
    turnStarted();
    turnFailed(ROOT, "the provider refused the request");
    expect(errorText()).toBe("the provider refused the request");
    await send("try the other provider");
    expect(errorText()).toBe("Error: provider openrouter is not configured");
  });

  it("shows why the turn could not be started, and stops showing the session as working", async () => {
    openRoot();
    server["turn/start"] = () => {
      throw new Error("429 quota exhausted");
    };
    showRoot();
    await send("hello");
    expect(errorText()).toBe("Error: 429 quota exhausted");
    expect(one(".working")).toBeNull();
    expect(stopButton()).toBeNull();
    expect(sendButton()).not.toBeNull();
  });
});

describe("composer: a message that did not go comes back", () => {
  it("is back in the composer when the thread could not be started", async () => {
    server["thread/start"] = () => {
      throw new Error("app-server is not running");
    };
    show();
    await send("  a long question, typed once  ");
    expect(composer().value).toBe("a long question, typed once");
    expect(sendButton()!.disabled).toBe(false);
  });

  it("is back when the turn could not be started", async () => {
    openRoot();
    server["turn/start"] = () => {
      throw new Error("429 quota exhausted");
    };
    showRoot();
    await send("hello");
    expect(composer().value).toBe("hello");
    expect(errorText()).toBe("Error: 429 quota exhausted");
  });

  it("is back when the conversation could not be moved to the other provider", async () => {
    openRoot();
    server["thread/fork"] = () => {
      throw new Error("provider openrouter is not configured");
    };
    showRoot({ choice: OTHER });
    await send("try the other provider");
    expect(composer().value).toBe("try the other provider");
  });

  it("goes through on the next Enter, and then the composer is empty", async () => {
    const accept = server["thread/start"];
    server["thread/start"] = () => {
      throw new Error("app-server is not running");
    };
    show();
    await send("hello");
    server["thread/start"] = accept;
    await press({ key: "Enter" });
    expect(last(requests())).toEqual(turnInput(NEW, "hello"));
    expect(composer().value).toBe("");
    expect(errorText()).toBeUndefined();
  });

  it("does not replace what was typed while the send was failing", async () => {
    const start = deferred<unknown>();
    server["thread/start"] = () =>
      start.promise.then(() => {
        throw new Error("app-server is not running");
      });
    show();
    type("first");
    act(() => void fireEvent.keyDown(composer(), { key: "Enter" }));
    type("second thoughts");
    await act(async () => {
      start.resolve(null);
      await flush();
    });
    expect(composer().value).toBe("second thoughts");
    expect(errorText()).toBe("Error: app-server is not running");
  });

  it("stays empty after a message that went through", async () => {
    openRoot();
    showRoot();
    await send("hello");
    expect(composer().value).toBe("");
  });
});

describe("composer: each session has its own draft and its own send error", () => {
  const OTHER_ROOT = "thread-other";
  let open: (id: string | null) => void;
  let mode: (kind: SessionKind) => void;

  /** App around the pane, with the sidebar's two moves: open another session, switch Chat/Code. */
  function Sessions({ first }: { first: string | null }) {
    const [rootId, setRootId] = useState(first);
    const [kind, setKind] = useState<SessionKind>("code");
    open = setRootId;
    mode = setKind;
    return (
      <ChatPane
        kind={kind}
        cwd="/work/app"
        catalog={CATALOG}
        choice={CHOICE}
        onChoice={() => {}}
        rootId={rootId}
        onRootChange={setRootId}
        onOpenFile={() => {}}
        onOpenAgent={() => {}}
        rightOpen={false}
        onToggleRight={() => {}}
        onShowAgents={() => {}}
      />
    );
  }

  beforeEach(() => {
    openRoot();
    threadStarted(thread(OTHER_ROOT));
  });

  it("does not carry a draft into the session opened next, and has it again on the way back", () => {
    render(<Sessions first={ROOT} />);
    type("half a thought about the root session");
    act(() => open(OTHER_ROOT));
    expect(composer().value).toBe("");
    type("for the other one");
    act(() => open(ROOT));
    expect(composer().value).toBe("half a thought about the root session");
    act(() => open(OTHER_ROOT));
    expect(composer().value).toBe("for the other one");
  });

  it("leaves a message for a running turn in its session, and gives it back there", async () => {
    turnStarted();
    render(<Sessions first={ROOT} />);
    await send("for the root session");
    act(() => open(OTHER_ROOT));
    expect(one(".pending")).toBeNull();
    type("for the other one");
    turnCompleted(ROOT, { status: "interrupted" });
    expect(composer().value).toBe("for the other one");
    act(() => open(ROOT));
    expect(composer().value).toBe("for the root session");
    act(() => open(OTHER_ROOT));
    expect(composer().value).toBe("for the other one");
  });

  it("keeps the draft of a session not started yet apart from an open one's", () => {
    render(<Sessions first={null} />);
    type("a new idea");
    act(() => open(ROOT));
    expect(composer().value).toBe("");
    act(() => open(null));
    expect(composer().value).toBe("a new idea");
  });

  it("keeps the new chat's draft apart from the new code session's", () => {
    render(<Sessions first={null} />);
    type("refactor the store");
    act(() => mode("chat"));
    expect(composer().value).toBe("");
    type("what is a monad");
    act(() => mode("code"));
    expect(composer().value).toBe("refactor the store");
  });

  it("is busy only in the session whose message is under way", async () => {
    const started = deferred<ThreadStartResponse>();
    server["thread/start"] = () => started.promise;
    render(<Sessions first={null} />);
    await send("a slow start");
    expect(one(".working")).not.toBeNull();

    act(() => open(OTHER_ROOT));
    expect(one(".working")).toBeNull();
    await send("another one");
    expect(requests().filter(([m]) => m === "turn/start")).toEqual([turnInput(OTHER_ROOT, "another one")]);

    act(() => open(null));
    expect(one(".working")).not.toBeNull();
    // Nor is the pane left busy once that message is through.
    await act(async () => {
      started.resolve(adopted(thread(NEW)));
      await flush();
    });
    act(() => open(null));
    expect(one(".working")).toBeNull();
  });

  it("shows a failure to send only in the session it happened in", async () => {
    server["turn/start"] = () => ({});
    server["thread/start"] = () => {
      throw new Error("app-server is not running");
    };
    render(<Sessions first={null} />);
    await send("hello");
    expect(errorText()).toBe("Error: app-server is not running");
    act(() => open(ROOT));
    expect(errorText()).toBeUndefined();
    expect(composer().value).toBe("");
    act(() => open(null));
    expect(errorText()).toBe("Error: app-server is not running");
    expect(composer().value).toBe("hello");
  });

  it("shows why a first message did not go in the thread that was made for it", async () => {
    server["turn/start"] = () => {
      throw new Error("429 quota exhausted");
    };
    render(<Sessions first={null} />);
    await send("hello");
    expect(errorText()).toBe("Error: 429 quota exhausted");
    expect(composer().value).toBe("hello");
    // Not in the slot of the next new session.
    act(() => open(null));
    expect(errorText()).toBeUndefined();
    expect(composer().value).toBe("");
  });

  it("moves into the thread a first message creates, with what was typed while it was being created", async () => {
    const start = deferred<unknown>();
    server["thread/start"] = (p) => start.promise.then(() => adopted(thread(NEW, { cwd: String(p.cwd) }), p));
    render(<Sessions first={null} />);
    type("first");
    act(() => void fireEvent.keyDown(composer(), { key: "Enter" }));
    type("and a follow-up");
    await act(async () => {
      start.resolve(null);
      await flush();
    });
    expect(last(requests())).toEqual(turnInput(NEW, "first"));
    expect(composer().value).toBe("and a follow-up");
    // The new-session slot is empty again.
    act(() => open(null));
    expect(composer().value).toBe("");
  });
});

describe("composer: a first message whose session the user has left", () => {
  it("leaves what was typed meanwhile where it was typed", async () => {
    const started = deferred<ThreadStartResponse>();
    server["thread/start"] = () => started.promise;
    show({ gone: true });
    await send("the first message");
    type("typed in the session after it");
    await act(async () => {
      started.resolve(adopted(thread(NEW)));
      await flush();
    });
    expect(spies.onRootChange.mock.calls).toEqual([[NEW]]);
    expect(composer().value).toBe("typed in the session after it");
    // The message itself still goes to the thread that was made for it.
    expect(requests().filter(([m]) => m === "turn/start")).toEqual([turnInput(NEW, "the first message")]);
  });
});

describe("composer: model picker", () => {
  it("passes the model picked in the menu, with its provider, to the app", () => {
    show();
    fireEvent.click(one(".model-button")!);
    fireEvent.click(screen.getByRole("option", { name: "claude-sonnet" }));
    expect(spies.onChoice.mock.calls).toEqual([[OTHER]]);
    expect(one(".model-button")!.textContent).toBe("claude-sonnetopenrouter");
  });

  it("warns about the provider switch as soon as a model of another provider is picked", () => {
    openRoot();
    showRoot();
    expect(one(".composer-bar .warn")).toBeNull();
    fireEvent.click(one(".model-button")!);
    fireEvent.click(screen.getByRole("option", { name: "claude-sonnet" }));
    expect(one(".composer-bar .warn")!.textContent).toBe("switches provider");
  });
});

describe("composer: context in use", () => {
  const status = () => all(".composer-status > span:not(.context), .composer-status .context-btn > span").map((s) => s.textContent).filter(Boolean);
  const meter = () => one(".composer-status .meter");

  it("shows nothing before the first model request", () => {
    openRoot();
    showRoot();
    expect(status()).toEqual(["Edits stay inside the workspace; anything else asks first"]);
    expect(meter()).toBeNull();
  });

  it("shows the tokens of the last request and their share of the model's window", () => {
    openRoot();
    showRoot();
    usageUpdated(48_200, 128_000);
    expect(status().slice(1)).toEqual(["48k tokens", "38%"]);
    expect(meter()!.getAttribute("title")).toBe("38% of the context window used");
    expect(meter()!.querySelector("i")!.style.width).toBe("38%");
    expect(meter()!.classList.contains("high")).toBe(false);
  });

  it("shows only the tokens when the model's window is not known", () => {
    openRoot();
    showRoot();
    usageUpdated(950, null);
    expect(status().slice(1)).toEqual(["950 tokens"]);
    expect(meter()).toBeNull();
    usageUpdated(9949, 0);
    expect(status().slice(1)).toEqual(["9.9k tokens"]);
    expect(meter()).toBeNull();
  });

  it("marks the meter from 80 percent on", () => {
    openRoot();
    showRoot();
    usageUpdated(79_400, 100_000);
    expect(last(status())).toBe("79%");
    expect(meter()!.classList.contains("high")).toBe(false);
    usageUpdated(79_500, 100_000);
    expect(last(status())).toBe("80%");
    expect(meter()!.classList.contains("high")).toBe(true);
  });

  it("stops at 100 percent when the request was larger than the window", () => {
    openRoot();
    showRoot();
    usageUpdated(150_000, 100_000);
    expect(status().slice(1)).toEqual(["150k tokens", "100%"]);
    expect(meter()!.querySelector("i")!.style.width).toBe("100%");
  });

  it("shows the main thread's context, not a sub-agent's", () => {
    openRoot();
    openSub();
    showRoot();
    usageUpdated(90_000, 100_000, SUB);
    expect(status()).toHaveLength(1);
    usageUpdated(1200, 100_000);
    expect(status().slice(1)).toEqual(["1.2k tokens", "1%"]);
  });
});

describe("composer: what the context holds", () => {
  const button = () => one<HTMLButtonElement>(".composer-status .context-btn")!;
  const popover = () => one(".context-menu");
  const table = () => all(".context-table tr").map((r) => Array.from(r.children).map((c) => c.textContent));
  const compactButton = () => screen.getByRole("button", { name: /Compact/ }) as HTMLButtonElement;
  /** A request of 48,200 tokens, most of its input read from cache, in a session of three such requests. */
  const reported = (window: number | null = 128_000, last: Partial<TokenUsageBreakdown> = {}) =>
    emit("thread/tokenUsage/updated", {
      threadId: ROOT,
      turnId: "turn-1",
      tokenUsage: {
        last: { totalTokens: 48_200, inputTokens: 47_000, cachedInputTokens: 41_500, cacheWriteInputTokens: 0, outputTokens: 1_200, reasoningOutputTokens: 0, ...last },
        total: { totalTokens: 131_000, inputTokens: 126_400, cachedInputTokens: 83_000, cacheWriteInputTokens: 0, outputTokens: 4_600, reasoningOutputTokens: 900 },
        modelContextWindow: window,
      },
    } satisfies ThreadTokenUsageUpdatedNotification);

  beforeEach(() => {
    openRoot();
    showRoot();
  });

  it("stays shut until the numbers in the status line are clicked", async () => {
    reported();
    expect(popover()).toBeNull();
    expect(button().getAttribute("aria-expanded")).toBe("false");
    await click(button());
    expect(popover()).not.toBeNull();
    expect(button().getAttribute("aria-expanded")).toBe("true");
  });

  it("says how much of the window is used and how much is free", async () => {
    reported();
    await click(button());
    expect(one(".context-head")!.textContent).toBe("48,200 of 128,000 tokens");
    expect(one(".context-free")!.textContent).toBe("38% used · 79,800 free");
    expect(one(".context-menu .meter i")!.style.width).toBe("38%");
  });

  it("splits the last request and the whole session the way the server reported them", async () => {
    reported();
    await click(button());
    expect(table()).toEqual([
      ["Last request"],
      ["Input", "47,000"],
      ["from cache", "41,500"],
      ["Output", "1,200"],
      ["Whole session"],
      ["Input", "126,400"],
      ["from cache", "83,000"],
      ["Output", "4,600"],
    ]);
  });

  it("adds cache writes and reasoning to the last request when there were any", async () => {
    reported(128_000, { cacheWriteInputTokens: 5_500, reasoningOutputTokens: 640 });
    await click(button());
    expect(table().slice(0, 6)).toEqual([["Last request"], ["Input", "47,000"], ["from cache", "41,500"], ["written to cache", "5,500"], ["Output", "1,200"], ["reasoning", "640"]]);
  });

  it("says so when the model's window is not known, and shows no share of it", async () => {
    reported(null);
    await click(button());
    expect(one(".context-head")!.textContent).toBe("48,200 tokens · this model's window is not known");
    expect(one(".context-free")).toBeNull();
    expect(one(".context-menu .meter")).toBeNull();
  });

  it("does not pretend to know what the tokens are spent on", async () => {
    reported();
    await click(button());
    expect(one(".context-note")!.textContent).toBe("The provider reports these totals only: there is no split by tool, file or prompt.");
  });

  it("follows the numbers while it is open", async () => {
    reported();
    await click(button());
    usageUpdated(96_000, 128_000);
    expect(one(".context-head")!.textContent).toBe("96,000 of 128,000 tokens");
  });

  it("closes on Escape, on a click elsewhere and on a second click on the numbers", async () => {
    reported();
    await click(button());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(popover()).toBeNull();
    await click(button());
    fireEvent.pointerDown(composer());
    expect(popover()).toBeNull();
    await click(button());
    fireEvent.pointerDown(popover()!);
    expect(popover()).not.toBeNull();
    await click(button());
    expect(popover()).toBeNull();
  });

  it("compacts the conversation on request and closes", async () => {
    server["thread/compact/start"] = () => ({});
    reported();
    await click(button());
    await click(compactButton());
    expect(requests()).toEqual([["thread/compact/start", { threadId: ROOT }]]);
    expect(popover()).toBeNull();
  });

  it("stays open and says why when compacting is refused", async () => {
    server["thread/compact/start"] = () => {
      throw new Error("nothing to compact");
    };
    reported();
    await click(button());
    await click(compactButton());
    expect(within(popover()!).getByRole("alert").textContent).toBe("nothing to compact");
    expect(compactButton().disabled).toBe(false);
  });

  it("does not offer to compact while a turn runs", async () => {
    reported();
    turnStarted();
    await click(button());
    expect(compactButton().disabled).toBe(true);
    expect(compactButton().getAttribute("title")).toBe("Wait for the turn to finish");
  });
});

// ---------------------------------------------------------------- transcript

describe("transcript: messages", () => {
  beforeEach(() => {
    openRoot();
    showRoot();
  });

  it("shows what the user wrote as plain text, line breaks and markup included", () => {
    itemCompleted(userMessage("u1", "**không** đậm\n<b>dòng hai</b>"));
    expect(texts(".msg.user")).toEqual(["**không** đậm\n<b>dòng hai</b>"]);
    expect(one(".msg.user strong, .msg.user b")).toBeNull();
  });

  it("names what is not text in a user message by its kind", () => {
    itemCompleted(userMessage("u1", { type: "localImage", path: "/tmp/shot.png" }, "look", { type: "mention", name: "store", path: "src/lib/store.ts" }));
    expect(texts(".msg.user")).toEqual(["[localImage]look[mention]"]);
  });

  it("shows an answer as it streams, formatted, without a copy button", () => {
    itemStarted(agentMessage("a1"));
    messageDelta("a1", "Xin **ch");
    messageDelta("a1", "ào** bạn");
    expect(one(".msg.assistant .md")!.textContent).toBe("Xin chào bạn");
    expect(one(".msg.assistant strong")!.textContent).toBe("chào");
    expect(screen.queryByRole("button", { name: "Copy the answer" })).toBeNull();
  });

  it("shows the final text of an answer once it is complete, whatever was streamed", () => {
    itemStarted(agentMessage("a1"));
    messageDelta("a1", "Draft");
    itemCompleted(agentMessage("a1", "Final `answer`"));
    expect(one(".msg.assistant .md")!.textContent).toBe("Final answer");
    expect(one(".msg.assistant code")!.textContent).toBe("answer");
  });

  it("keeps what an answer had streamed when its turn is stopped before the answer was complete", () => {
    turnStarted();
    itemStarted(agentMessage("a1"));
    messageDelta("a1", "Nửa **câu**");
    turnCompleted(ROOT, { status: "interrupted" });
    expect(one(".msg.assistant .md")!.textContent).toBe("Nửa câu");
    expect(screen.getByRole("button", { name: "Copy the answer" })).toBeTruthy();
  });

  it("begins an answer's text again when its start comes a second time", () => {
    itemStarted(agentMessage("a1"));
    messageDelta("a1", "first try");
    itemStarted(agentMessage("a1"));
    messageDelta("a1", "second");
    expect(texts(".msg.assistant .md")).toEqual(["second"]);
  });

  it("ignores a delta for an item the thread does not have", () => {
    itemStarted(agentMessage("a1"));
    messageDelta("a-unknown", "lost");
    messageDelta("a1", "kept", "thread-unknown");
    expect(one(".msg.assistant .md")!.textContent).toBe("");
  });

  it("has no copy button for a complete answer that is empty", () => {
    itemCompleted(agentMessage("a1", ""));
    expect(all(".msg.assistant")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Copy the answer" })).toBeNull();
  });

  it("keeps messages in the order they arrived", () => {
    itemCompleted(userMessage("u1", "one"));
    itemCompleted(agentMessage("a1", "two"));
    itemCompleted(userMessage("u2", "three"));
    expect(texts(".msg")).toEqual(["one", "two", "three"]);
  });

  // A provider may give every answer one id; the server passes it on as the item's id.
  it("keeps both answers when the next turn's answer has the id of the last one", () => {
    const inTurn = (turnId: string, method: "item/started" | "item/completed", item: ThreadItem) => emit(method, { threadId: ROOT, turnId, item });
    itemCompleted(userMessage("u1", "first question"));
    itemStarted(agentMessage("msg-1"));
    itemCompleted(agentMessage("msg-1", "first answer"));
    inTurn("turn-2", "item/completed", userMessage("u2", "second question"));
    inTurn("turn-2", "item/started", agentMessage("msg-1"));
    emit("item/agentMessage/delta", { threadId: ROOT, turnId: "turn-2", itemId: "msg-1", delta: "second…" });
    expect(texts(".msg")).toEqual(["first question", "first answer", "second question", "second…"]);
    inTurn("turn-2", "item/completed", agentMessage("msg-1", "second answer"));
    expect(texts(".msg")).toEqual(["first question", "first answer", "second question", "second answer"]);
  });

  it("keeps two commands of one turn that were given one id", () => {
    itemStarted(command("call-0", { command: "ls" }));
    itemCompleted(command("call-0", { command: "ls" }));
    itemStarted(command("call-0", { command: "pwd" }));
    itemCompleted(command("call-0", { command: "pwd" }));
    expect(texts(".turn-rows > details.act > summary .mono")).toEqual(["ls", "pwd"]);
  });

  it("shows the thread of the session it is switched to", () => {
    threadStarted(thread("thread-other"));
    itemCompleted(userMessage("u1", "mine"));
    itemCompleted(userMessage("u2", "theirs"), "thread-other");
    expect(texts(".msg.user")).toEqual(["mine"]);
  });
});

describe("transcript: copying an answer", () => {
  let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
  const copy = () => screen.getByRole("button", { name: "Copy the answer" });
  const icon = () => copy().querySelector("[data-icon]")!.getAttribute("data-icon");

  beforeEach(() => {
    writeText = vi.fn<(text: string) => Promise<void>>();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    openRoot();
    showRoot();
    itemCompleted(agentMessage("a1", "Run `pnpm test`:\n\n```sh\npnpm test\n```"));
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("copies the answer as the model wrote it, Markdown and all", async () => {
    writeText.mockResolvedValue(undefined);
    await click(copy());
    expect(writeText.mock.calls).toEqual([["Run `pnpm test`:\n\n```sh\npnpm test\n```"]]);
  });

  it("shows a check mark once copied, and the copy icon again after 1.2 seconds", async () => {
    vi.useFakeTimers();
    writeText.mockResolvedValue(undefined);
    expect(icon()).toBe("copy");
    await act(async () => {
      fireEvent.click(copy());
    });
    expect(icon()).toBe("check");
    act(() => {
      vi.advanceTimersByTime(1199);
    });
    expect(icon()).toBe("check");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(icon()).toBe("copy");
  });

  it("keeps the copy icon when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    await click(copy());
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(icon()).toBe("copy");
  });

  it("does nothing where there is no clipboard", async () => {
    Reflect.deleteProperty(navigator, "clipboard");
    await click(copy());
    expect(icon()).toBe("copy");
  });
});

describe("transcript: working indicator", () => {
  beforeEach(() => {
    openRoot();
    showRoot();
  });

  const afterTranscript = () => one(".items-inner > .working");
  const inBlock = () => one(".turn-rows > .working");

  it("is absent while no turn runs", () => {
    itemCompleted(userMessage("u1", "hi"));
    itemCompleted(command("c1"));
    expect(one(".working")).toBeNull();
    expect(one(".think")!.classList.contains("live")).toBe(false);
  });

  it("shows under the transcript when a turn runs and nothing has arrived", () => {
    turnStarted();
    expect(afterTranscript()!.textContent).toBe("Working");
    expect(afterTranscript()!.getAttribute("aria-live")).toBe("polite");
  });

  it("shows under the user's message, and under an answer when the turn goes on", () => {
    turnStarted();
    itemCompleted(userMessage("u1", "hi"));
    expect(afterTranscript()).not.toBeNull();
    itemCompleted(agentMessage("a1", "On it."));
    expect(afterTranscript()).not.toBeNull();
    expect(inBlock()).toBeNull();
  });

  it("gives way to the step that is running", () => {
    turnStarted();
    itemStarted(command("c1", { status: "inProgress" }));
    expect(one(".working")).toBeNull();
    expect(one(".think")!.classList.contains("live")).toBe(true);
  });

  it("shows inside the activity block between two steps", () => {
    turnStarted();
    itemCompleted(command("c1"));
    expect(inBlock()).not.toBeNull();
    expect(afterTranscript()).toBeNull();
    expect(one(".think")!.classList.contains("live")).toBe(true);
  });

  it("marks only the last activity block as live", () => {
    turnStarted();
    itemCompleted(command("c1"));
    itemCompleted(agentMessage("a1", "Half way."));
    itemCompleted(command("c2"));
    expect(all(".think").map((t) => t.classList.contains("live"))).toEqual([false, true]);
    expect(all(".working")).toHaveLength(1);
  });

  it("goes away when the turn ends", () => {
    turnStarted();
    itemCompleted(command("c1"));
    turnCompleted();
    expect(one(".working")).toBeNull();
    expect(one(".think")!.classList.contains("live")).toBe(false);
  });

  it("shows while the turn waits for an approval", () => {
    statusChanged(ROOT, WAITING);
    expect(afterTranscript()).not.toBeNull();
  });
});

describe("transcript: activity blocks", () => {
  beforeEach(() => {
    openRoot();
    showRoot();
  });

  const blockTimes = () => all(".turn-block").map((b) => b.querySelector(":scope > summary > .muted")?.textContent);

  it("gathers the steps between two messages in one open block", () => {
    itemCompleted(userMessage("u1", "go"));
    itemCompleted(reasoning("r1", "Looking around"));
    itemCompleted(command("c1"));
    itemCompleted(agentMessage("a1", "Done."));
    itemCompleted(command("c2"));
    const blocks = all<HTMLDetailsElement>(".turn-block");
    expect(blocks).toHaveLength(2);
    expect(blocks[0].open).toBe(true);
    expect(blocks[0].querySelectorAll(".turn-rows > .act")).toHaveLength(2);
    expect(blocks[1].querySelectorAll(".turn-rows > .act")).toHaveLength(1);
    // The blocks sit between the messages, in transcript order.
    expect(all(".items-inner > *").map((e) => e.className)).toEqual(["msg user", "turn-block", "msg assistant", "turn-block"]);
  });

  it("says how long a finished block took, from its first start to its last end, and each step", () => {
    itemCompleted(timed(reasoning("r1", "Looking around"), T0, T0 + 3000));
    itemCompleted(timed(command("c1"), T0 + 3000, T0 + 134_000));
    expect(blockTimes()).toEqual(["2m 14s"]);
    expect(texts(".row-time")).toEqual(["3s", "2m 11s"]);
  });

  it("takes the first start and the last end of steps that ran side by side", () => {
    itemCompleted(timed(command("c1"), T0 + 2000, T0 + 60_000));
    itemCompleted(timed(command("c2"), T0, T0 + 5000));
    itemCompleted(timed(command("c3"), T0 + 3000, T0 + 9000));
    expect(blockTimes()).toEqual(["1m 00s"]);
  });

  it("counts the time of a running step and of its block up every second", () => {
    vi.useFakeTimers({ now: T0 + 20_000 });
    turnStarted();
    itemCompleted(timed(reasoning("r1", "Looking around"), T0, T0 + 5000));
    itemStarted(timed(command("c1", { status: "inProgress" }), T0 + 5000));
    expect(blockTimes()).toEqual(["20s"]);
    expect(texts(".row-time")).toEqual(["5s", "15s"]);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(blockTimes()).toEqual(["21s"]);
    expect(texts(".row-time")).toEqual(["5s", "16s"]);
  });

  it("keeps counting between two steps while the turn runs", () => {
    vi.useFakeTimers({ now: T0 + 20_000 });
    turnStarted();
    itemCompleted(timed(command("c1"), T0, T0 + 5000));
    expect(blockTimes()).toEqual(["20s"]);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(blockTimes()).toEqual(["22s"]);
    expect(texts(".row-time")).toEqual(["5s"]);
  });

  it("stops at the last step's end when the turn is over", () => {
    vi.useFakeTimers({ now: T0 + 20_000 });
    turnStarted();
    itemCompleted(timed(command("c1"), T0, T0 + 5000));
    turnCompleted();
    expect(blockTimes()).toEqual(["5s"]);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(blockTimes()).toEqual(["5s"]);
  });

  it("shows no time for the steps of a reopened session, whose times were not recorded", async () => {
    server["thread/resume"] = (p) => adopted(thread(ROOT, { turns: [turn("turn-0", { status: "completed", items: [userMessage("u1", "go"), reasoning("r1", "Looking around"), command("c1")] })] }), p);
    await act(() => store.resumeThread(ROOT));
    expect(all(".turn-rows > .act")).toHaveLength(2);
    expect(blockTimes()).toEqual([undefined]);
    expect(texts(".row-time")).toEqual([]);
  });
});

describe("transcript: reasoning", () => {
  beforeEach(() => {
    openRoot();
    showRoot();
  });

  const row = () => one<HTMLDetailsElement>(".turn-rows > details.act");

  it("titles the step with the first line of the summary, without the bold marks, and unfolds the rest", () => {
    itemCompleted(reasoning("r1", "**Reading the store**\n\nI need to see how `wireStore` registers handlers."));
    expect(row()!.open).toBe(false);
    expect(row()!.querySelector(".title")!.textContent).toBe("Reading the store");
    expect(row()!.querySelector(".act-body")!.textContent).toBe("Reading the store\n\nI need to see how `wireStore` registers handlers.");
    expect(row()!.querySelector('[data-icon="spark"]')).not.toBeNull();
  });

  it("shows thinking while it is still written, from what has streamed of its summary, then the finished summary", () => {
    itemStarted(reasoning("r1"));
    expect(row()).toBeNull();
    emit("item/reasoning/summaryTextDelta", { threadId: ROOT, turnId: "turn-1", itemId: "r1", delta: "**Reading the store**\n\nI need", summaryIndex: 0 });
    expect(row()!.querySelector(".title")!.textContent).toBe("Reading the store");
    expect(row()!.querySelector(".act-body")!.textContent).toBe("Reading the store\n\nI need");
    itemCompleted(reasoning("r1", "**Reading the store**\n\nI need to see how it is wired."));
    expect(row()!.querySelector(".act-body")!.textContent).toBe("Reading the store\n\nI need to see how it is wired.");
  });

  it("joins the parts of a summary, one per line", () => {
    itemCompleted(reasoning("r1", "First part", "Second part"));
    expect(row()!.querySelector(".title")!.textContent).toBe("First part");
    expect(row()!.querySelector(".act-body")!.textContent).toBe("First part\nSecond part");
  });

  it("skips blank lines before the first line", () => {
    itemCompleted(reasoning("r1", "\n\n  \nKiểm tra tệp cấu hình"));
    expect(row()!.querySelector(".title")!.textContent).toBe("Kiểm tra tệp cấu hình");
  });

  it("cuts a first line longer than 120 characters and keeps it whole in the tooltip", () => {
    const long = "x".repeat(121);
    itemCompleted(reasoning("r1", long));
    const titleEl = row()!.querySelector(".title")!;
    expect(titleEl.textContent).toBe(`${"x".repeat(120)}…`);
    expect(titleEl.getAttribute("title")).toBe(long);
  });

  it("keeps a first line of exactly 120 characters whole", () => {
    itemCompleted(reasoning("r1", "y".repeat(120)));
    expect(row()!.querySelector(".title")!.textContent).toBe("y".repeat(120));
  });

  it("titles a summary that has no text Thought", () => {
    itemCompleted(reasoning("r1", "  ", "****"));
    expect(row()!.querySelector(".title")!.textContent).toBe("Thought");
  });

  it("shows no line for reasoning without a summary", () => {
    itemCompleted(reasoning("r1"));
    expect(all(".turn-block")).toHaveLength(1);
    expect(all(".turn-rows > *")).toHaveLength(0);
  });
});

describe("transcript: commands", () => {
  beforeEach(() => {
    openRoot();
    showRoot();
  });

  const row = () => one<HTMLDetailsElement>(".turn-rows > details.act")!;
  const status = () => row().querySelector("summary > .muted")?.textContent;
  const output = () => row().querySelector("pre.act-body")?.textContent;

  it("shows what the shell wrapper actually ran, and the whole command line as tooltip", () => {
    itemCompleted(command("c1", { command: "/bin/zsh -lc 'pnpm test'" }));
    const name = row().querySelector("summary > .mono")!;
    expect(name.textContent).toBe("pnpm test");
    expect(name.getAttribute("title")).toBe("/bin/zsh -lc 'pnpm test'");
    expect(row().open).toBe(false);
    expect(row().querySelector('[data-icon="terminal"]')).not.toBeNull();
  });

  it("says a command is running, and shows its output as it comes", () => {
    itemStarted(command("c1", { status: "inProgress", exitCode: null }));
    expect(status()).toBe(" running…");
    expect(output()).toBeUndefined();
    outputDelta("c1", "PASS a\n");
    outputDelta("c1", "PASS b\n");
    expect(output()).toBe("PASS a\nPASS b\n");
  });

  it("says a command is stopped when its turn ended and it never completed", () => {
    turnStarted();
    itemStarted(command("c1", { status: "inProgress", exitCode: null }));
    outputDelta("c1", "PASS a\n");
    turnCompleted(ROOT, { status: "interrupted" });
    expect(status()).toBe(" stopped");
    expect(output()).toBe("PASS a\n");
  });

  it("shows the output the server aggregated once the command is complete, and no status", () => {
    itemStarted(command("c1", { status: "inProgress", exitCode: null }));
    outputDelta("c1", "PASS a\n");
    itemCompleted(command("c1", { aggregatedOutput: "PASS a\nPASS b\n" }));
    expect(status()).toBeUndefined();
    expect(output()).toBe("PASS a\nPASS b\n");
  });

  it("keeps what was streamed when the complete command carries no output", () => {
    itemStarted(command("c1", { status: "inProgress", exitCode: null }));
    outputDelta("c1", "streamed\n");
    itemCompleted(command("c1", { aggregatedOutput: null }));
    expect(output()).toBe("streamed\n");
  });

  it("has nothing to unfold for a command that printed nothing", () => {
    itemCompleted(command("c1", { aggregatedOutput: "" }));
    expect(row().querySelector(".act-body")).toBeNull();
  });

  it.each([
    ["failed", 1],
    ["declined", null],
  ] as const)("says a command %s", (state, exitCode) => {
    itemCompleted(command("c1", { status: state, exitCode }));
    expect(status()).toBe(` ${state}`);
  });

  it("shows output that looks like HTML as text", () => {
    itemCompleted(command("c1", { aggregatedOutput: "<script>alert(1)</script>" }));
    expect(output()).toBe("<script>alert(1)</script>");
    expect(row().querySelector("script")).toBeNull();
  });
});

describe("transcript: file changes", () => {
  beforeEach(() => {
    openRoot();
    showRoot();
  });

  /** A file row as `[word, name, +added, -removed, status]`, without what is absent. */
  const fileRows = () =>
    all(".file-row").map((row) => {
      const summary = row.querySelector(":scope > summary")!;
      const muted = Array.from(summary.querySelectorAll(":scope > .muted")).map((m) => m.textContent);
      return [muted[0], summary.querySelector(".name")!.textContent, summary.querySelector(".plus")?.textContent, summary.querySelector(".minus")?.textContent, muted[1]].filter((x) => x !== undefined);
    });
  const groupSummary = () => all(".file-group > summary > span:not(.caret)").map((s) => s.textContent);
  const diffLines = (root: Element) => Array.from(root.querySelectorAll(".diff-line")).map((l) => [l.className.replace("diff-line ", ""), l.querySelector(".text")!.textContent]);

  it("shows an edited file with its name and its added and removed lines", () => {
    itemCompleted(fileChange("f1", [change("src/lib/store.ts", "update", EDIT_DIFF)]));
    expect(fileRows()).toEqual([["Edited", "store.ts", "+2", "-1"]]);
    expect(one(".file-group")).toBeNull();
    expect(one('.file-row [data-file-icon="src/lib/store.ts"]')).not.toBeNull();
  });

  it("unfolds the file's diff in place", () => {
    itemCompleted(fileChange("f1", [change("src/lib/store.ts", "update", EDIT_DIFF)]));
    const row = one<HTMLDetailsElement>(".file-row")!;
    expect(row.open).toBe(false);
    expect(diffLines(row.querySelector(".inline-diff")!)).toEqual([
      ["hunk", "⋯"],
      ["ctx", "keep"],
      ["del", "old"],
      ["add", "new"],
      ["add", "more"],
    ]);
    expect(row.querySelector(".inline-diff .diff-path")!.getAttribute("title")).toBe("src/lib/store.ts");
  });

  it("shows a created file as all added lines, marked new", () => {
    itemCompleted(fileChange("f1", [change("docs/ghi chú.md", "add", "# Ghi chú\nXin chào\n")]));
    expect(fileRows()).toEqual([["Created", "ghi chú.md", "+2"]]);
    expect(diffLines(one(".inline-diff")!)).toEqual([
      ["hunk", "⋯"],
      ["add", "# Ghi chú"],
      ["add", "Xin chào"],
    ]);
    expect(one(".inline-diff .badge")!.textContent).toBe("new");
  });

  it("shows a deleted file as all removed lines, with nothing to open", () => {
    itemCompleted(fileChange("f1", [change("old/gone.txt", "delete", "bye\nbye\n")]));
    expect(fileRows()).toEqual([["Deleted", "gone.txt", "-2"]]);
    expect(one(".inline-diff .badge")!.textContent).toBe("deleted");
    expect(screen.queryByRole("button", { name: "Open old/gone.txt" })).toBeNull();
  });

  it("names the file of a Windows path", () => {
    itemCompleted(fileChange("f1", [change("C:\\work\\app\\src\\main.rs", "update", EDIT_DIFF)]));
    expect(fileRows()).toEqual([["Edited", "main.rs", "+2", "-1"]]);
  });

  const moved = (from: string, to: string, diff: string): FileUpdateChange => ({ path: from, kind: { type: "update", move_path: to }, diff });

  it("shows where a moved file went, and opens it there", () => {
    itemCompleted(fileChange("f1", [moved("src/old.ts", "src/lib/mới.ts", "")]));
    expect(fileRows()).toEqual([["Moved", "old.ts → mới.ts"]]);
    expect(one(".file-row .name")!.getAttribute("title")).toBe("src/old.ts → src/lib/mới.ts");
    fireEvent.click(one(".file-row > summary")!.querySelector("button")!);
    expect(spies.onOpenFile.mock.calls).toEqual([["src/lib/mới.ts"]]);
  });

  it("says a file that moved was edited when its text changed as well", () => {
    itemCompleted(fileChange("f1", [moved("a.ts", "b.ts", EDIT_DIFF)]));
    expect(fileRows()).toEqual([["Edited", "a.ts → b.ts", "+2", "-1"]]);
  });

  it("names a group of files that only moved by that", () => {
    itemCompleted(fileChange("f1", [moved("a.ts", "x/a.ts", ""), moved("b.ts", "x/b.ts", "")]));
    expect(groupSummary()[0]).toBe("Moved 2 files");
  });

  it("opens the file from its row without unfolding the diff", () => {
    itemCompleted(fileChange("f1", [change("src/lib/store.ts", "update", EDIT_DIFF)]));
    const open = one(".file-row > summary")!.querySelector('button[aria-label="Open src/lib/store.ts"]')!;
    // The click is kept from the summary, which would otherwise unfold the row.
    expect(fireEvent.click(open)).toBe(false);
    expect(spies.onOpenFile.mock.calls).toEqual([["src/lib/store.ts"]]);
    expect(one<HTMLDetailsElement>(".file-row")!.open).toBe(false);
  });

  it("opens the file from the header of its diff too", () => {
    itemCompleted(fileChange("f1", [change("src/lib/store.ts", "update", EDIT_DIFF)]));
    fireEvent.click(one(".inline-diff")!.querySelector('button[aria-label="Open src/lib/store.ts"]')!);
    expect(spies.onOpenFile.mock.calls).toEqual([["src/lib/store.ts"]]);
  });

  it.each([
    ["failed", ["failed"]],
    ["declined", ["failed"]],
    ["completed", []],
  ] as const)("says a change is being applied, then how it ended: %s", (state, said) => {
    itemStarted(fileChange("f1", [change("a.ts", "update", EDIT_DIFF)], "inProgress"));
    expect(fileRows()).toEqual([["Edited", "a.ts", "+2", "-1", "applying…"]]);
    itemCompleted(fileChange("f1", [change("a.ts", "update", EDIT_DIFF)], state));
    expect(fileRows()).toEqual([["Edited", "a.ts", "+2", "-1", ...said]]);
  });

  it("groups the files of one change under their total, open", () => {
    itemCompleted(fileChange("f1", [change("src/a.ts", "update", EDIT_DIFF), change("src/b.ts", "update", "@@ -1 +1 @@\n-x\n+y\n")]));
    expect(one<HTMLDetailsElement>(".file-group")!.open).toBe(true);
    expect(groupSummary()).toEqual(["Edited 2 files", "+3", "-2"]);
    expect(fileRows()).toEqual([
      ["Edited", "a.ts", "+2", "-1"],
      ["Edited", "b.ts", "+1", "-1"],
    ]);
  });

  it("names the group by what happened to the files when it is the same for all", () => {
    itemCompleted(fileChange("f1", [change("a.ts", "add", "one\n"), change("b.ts", "add", "one\ntwo\n")]));
    expect(groupSummary()).toEqual(["Created 2 files", "+3"]);
  });

  it("calls a group of mixed changes Changed", () => {
    itemCompleted(fileChange("f1", [change("a.ts", "add", "one\n"), change("b.ts", "delete", "gone\n"), change("c.ts", "update", EDIT_DIFF)]));
    expect(groupSummary()).toEqual(["Changed 3 files", "+3", "-2"]);
    expect(fileRows().map((r) => r[0])).toEqual(["Created", "Deleted", "Edited"]);
  });

  it("puts changes that follow one another into one group", () => {
    itemCompleted(fileChange("f1", [change("a.ts", "update", EDIT_DIFF)]));
    itemCompleted(fileChange("f2", [change("b.ts", "update", EDIT_DIFF)]));
    expect(all(".file-group")).toHaveLength(1);
    expect(groupSummary()).toEqual(["Edited 2 files", "+4", "-2"]);
  });

  it("keeps two changes to one file apart, and counts the file once", () => {
    itemCompleted(fileChange("f1", [change("src/a.ts", "update", EDIT_DIFF)]));
    itemCompleted(fileChange("f2", [change("src/a.ts", "update", "@@ -1 +1 @@\n-x\n+y\n")]));
    expect(groupSummary()).toEqual(["Edited 1 file in 2 changes", "+3", "-2"]);
    expect(fileRows()).toEqual([
      ["Edited", "a.ts", "+2", "-1"],
      ["Edited", "a.ts", "+1", "-1"],
    ]);
    itemCompleted(fileChange("f3", [change("src/b.ts", "add", "one\n")]));
    expect(groupSummary()).toEqual(["Changed 2 files in 3 changes", "+4", "-2"]);
  });

  it("starts a new group after another kind of step", () => {
    itemCompleted(fileChange("f1", [change("a.ts", "update", EDIT_DIFF)]));
    itemCompleted(command("c1"));
    itemCompleted(fileChange("f2", [change("b.ts", "update", EDIT_DIFF)]));
    expect(all(".file-group")).toHaveLength(0);
    expect(all(".turn-rows > *").map((e) => e.className)).toEqual(["act file-row", "act", "act file-row"]);
  });

  it("puts the state of a group on its summary, not on each file", () => {
    itemCompleted(fileChange("f1", [change("a.ts", "update", EDIT_DIFF)]));
    itemStarted(fileChange("f2", [change("b.ts", "update", EDIT_DIFF)], "inProgress"));
    expect(groupSummary()).toEqual(["Edited 2 files", "+4", "-2", "applying…"]);
    expect(fileRows().every((r) => r.length === 4)).toBe(true);
    itemCompleted(fileChange("f2", [change("b.ts", "update", EDIT_DIFF)], "failed"));
    expect(last(groupSummary())).toBe("failed");
  });

  it("stops saying it applies a change when its turn ended and it never completed", () => {
    turnStarted();
    itemStarted(fileChange("f1", [change("a.ts", "update", EDIT_DIFF), change("b.ts", "update", EDIT_DIFF)], "inProgress"));
    expect(last(groupSummary())).toBe("applying…");
    turnCompleted(ROOT, { status: "interrupted" });
    expect(groupSummary()).toEqual(["Edited 2 files", "+4", "-2"]);
  });

  it("shows no line for a change that touches no file", () => {
    itemCompleted(fileChange("f1", []));
    expect(all(".turn-block")).toHaveLength(1);
    expect(all(".turn-rows > *")).toHaveLength(0);
  });
});

describe("transcript: other steps", () => {
  beforeEach(() => {
    openRoot();
    showRoot();
  });

  const row = () => one(".turn-rows > .act")!;
  /** What a line says, without the time the step took. */
  const said = (el: Element = row()) => {
    const copy = el.cloneNode(true) as Element;
    copy.querySelector(".row-time")?.remove();
    return copy.textContent;
  };

  it("shows a written plan unfolded", () => {
    itemCompleted({ type: "plan", id: "p1", text: "1. Đọc mã\n2. Viết kiểm thử" });
    expect((row() as HTMLDetailsElement).open).toBe(true);
    expect(row().querySelector("summary")!.textContent!.trim()).toBe("Plan");
    expect(row().querySelector("pre.act-body")!.textContent).toBe("1. Đọc mã\n2. Viết kiểm thử");
  });

  it("names a tool call by its server and tool, with its state while it is not complete", () => {
    itemStarted(tool("t1", { status: "inProgress" }));
    expect(said()).toBe("Tool github.search_issues running…");
    itemCompleted(tool("t1"));
    expect(row().querySelector(".mono")!.textContent).toBe("github.search_issues");
    expect(row().querySelector(".muted")).toBeNull();
  });

  it("says a tool call failed", () => {
    itemStarted(tool("t1", { status: "inProgress" }));
    itemCompleted(tool("t1", { status: "failed" }));
    expect(said()).toBe("Tool github.search_issues failed");
  });

  it("shows why a tool call failed, unfolded", () => {
    itemCompleted(tool("t1", { status: "failed", error: { message: "HTTP 401: hết hạn đăng nhập" } }));
    expect((row() as HTMLDetailsElement).open).toBe(true);
    expect(row().querySelector("summary")!.textContent).toContain("github.search_issues failed");
    expect(row().querySelector("pre.act-body")!.textContent).toBe("HTTP 401: hết hạn đăng nhập");
  });

  it("says a tool call is stopped when its turn ended and it never completed", () => {
    turnStarted();
    itemStarted(tool("t1", { status: "inProgress" }));
    turnCompleted(ROOT, { status: "interrupted" });
    expect(said()).toBe("Tool github.search_issues stopped");
  });

  it("shows a step it has no view for by its type, with the item as JSON to unfold", () => {
    const item: ThreadItem = { type: "enteredReviewMode", id: "x1", review: "current changes" };
    itemCompleted(item);
    expect((row() as HTMLDetailsElement).open).toBe(false);
    expect(row().querySelector("summary")!.textContent).toContain("enteredReviewMode");
    expect(JSON.parse(row().querySelector("pre.act-body")!.textContent!)).toEqual(item);
  });

  it("says what a sub-agent did, by its path and model, and opens it on a click", () => {
    openSub();
    itemCompleted(subAgent("s1", SUB, { kind: "started", agentPath: "/root/reviewer", model: "gpt-5-mini" }));
    expect(said()).toBe("Sub-agent started /root/reviewer · gpt-5-mini");
    expect(row().getAttribute("title")).toBe("Watch this agent");
    fireEvent.click(row());
    expect(spies.onOpenAgent.mock.calls).toEqual([[SUB]]);
  });

  it("names a sub-agent without a path by its nickname and role, and leaves out a model it does not know", () => {
    openSub({ agentNickname: "Ada", agentRole: "reviewer" });
    itemCompleted(subAgent("s1", SUB, { kind: "completed", agentPath: "" }));
    expect(said()).toBe("Sub-agent completed Ada [reviewer]");
  });

  it("names a sub-agent it knows nothing about by the end of its id", async () => {
    itemCompleted(subAgent("s1", "thread-never-seen-abcdef", { kind: "interrupted", agentPath: "" }));
    await settle();
    expect(said()).toBe("Sub-agent interrupted agent abcdef");
    // The store asked for the agent's metadata, once.
    expect(requests()).toEqual([["thread/read", { threadId: "thread-never-seen-abcdef" }]]);
  });

  it("lists the agents a collaboration call went to, each with its state, and opens one on a click", () => {
    openSub({ agentNickname: "Ada", agentRole: "reviewer" });
    threadStarted(thread("thread-sub-0000bb", { parentThreadId: ROOT, agentRole: "tester" }));
    itemCompleted(collab("k1", { tool: "wait", receiverThreadIds: [SUB, "thread-sub-0000bb"], agentsStates: { [SUB]: { status: "running", message: null } } }));
    expect(texts(".turn-rows > .act.link")).toEqual(["wait Ada [reviewer] · running", "wait tester"]);
    fireEvent.click(all(".turn-rows > .act.link")[1]);
    expect(spies.onOpenAgent.mock.calls).toEqual([["thread-sub-0000bb"]]);
  });

  it("shows a collaboration call without a receiver by its tool and state", () => {
    itemStarted(collab("k1", { tool: "listAgents", status: "inProgress" }));
    expect(row().textContent).toBe("listAgents …");
    expect(row().classList.contains("link")).toBe(false);
    itemCompleted(collab("k1", { tool: "listAgents", status: "failed" }));
    expect(row().textContent).toBe("listAgents failed");
    fireEvent.click(row());
    expect(spies.onOpenAgent).not.toHaveBeenCalled();
  });

  it("says such a call is stopped when its turn ended and it never completed", () => {
    turnStarted();
    itemStarted(collab("k1", { tool: "listAgents", status: "inProgress" }));
    turnCompleted(ROOT, { status: "interrupted" });
    expect(row().textContent).toBe("listAgents stopped");
  });

  it("times a sub-agent step, a tool call and an unknown step like any other", () => {
    openSub();
    itemCompleted(timed(subAgent("s1", SUB), T0, T0 + 1000));
    itemCompleted(timed(tool("t1"), T0 + 1000, T0 + 3000));
    itemCompleted(timed({ type: "contextCompaction", id: "x1" }, T0 + 3000, T0 + 6000));
    expect(texts(".row-time")).toEqual(["1s", "2s", "3s"]);
  });
});

describe("transcript: the agent's task list", () => {
  const STEPS: TurnPlanStep[] = [
    { step: "Đọc ChatPane", status: "completed" },
    { step: "Viết kiểm thử", status: "inProgress" },
    { step: "Chạy vitest", status: "pending" },
  ];
  const cardSteps = () => all(".plan-step").map((s) => [s.className.replace("plan-step ", ""), s.textContent]);

  beforeEach(() => {
    openRoot();
    showRoot();
    turnStarted(ROOT, "turn-1");
  });

  it("lists the steps with their state", () => {
    planUpdated(STEPS);
    expect(cardSteps()).toEqual([
      ["completed", "Đọc ChatPane"],
      ["inProgress", "Viết kiểm thử"],
      ["pending", "Chạy vitest"],
    ]);
    const [done, doing, todo] = all(".plan-step .plan-icon");
    expect(done.querySelector('.ok [data-icon="check"]')).not.toBeNull();
    expect(doing.querySelector("i.spin")).not.toBeNull();
    expect(todo.querySelector("i.dot")).not.toBeNull();
  });

  it("gives the agent's explanation as tooltip, when there is one", () => {
    planUpdated(STEPS, { explanation: "Tests first, then the fix." });
    expect(one(".plan-card")!.getAttribute("title")).toBe("Tests first, then the fix.");
    planUpdated(STEPS, { explanation: null });
    expect(one(".plan-card")!.hasAttribute("title")).toBe(false);
  });

  it("stands on its own under the messages until the turn has done something", () => {
    itemCompleted(userMessage("u1", "go"));
    planUpdated(STEPS);
    expect(all(".items-inner > *").map((e) => e.className)).toEqual(["msg user", "plan-card", "working"]);
  });

  it("moves to the top of the turn's first activity block", () => {
    itemCompleted(userMessage("u1", "go"));
    planUpdated(STEPS);
    itemCompleted(command("c1"));
    itemCompleted(agentMessage("a1", "Half way."));
    itemCompleted(command("c2"));
    expect(all(".plan-card")).toHaveLength(1);
    const [first, second] = all(".turn-block");
    expect(first.querySelector(".turn-rows")!.firstElementChild!.className).toBe("plan-card");
    expect(second.querySelector(".plan-card")).toBeNull();
  });

  it("does not go into the activity of an earlier turn", () => {
    itemCompleted(command("c0"));
    itemCompleted(userMessage("u2", "next"));
    planUpdated(STEPS);
    expect(one(".turn-block .plan-card")).toBeNull();
    expect(one(".items-inner > .plan-card")).not.toBeNull();
  });

  it("shows the latest version of the list", () => {
    planUpdated(STEPS);
    planUpdated([{ step: "Chỉ còn một bước", status: "completed" }]);
    expect(cardSteps()).toEqual([["completed", "Chỉ còn một bước"]]);
  });

  it("shows nothing for a list without steps", () => {
    planUpdated([]);
    expect(one(".plan-card")).toBeNull();
  });

  it("stays after its turn ended", () => {
    planUpdated(STEPS);
    turnCompleted();
    expect(cardSteps()).toHaveLength(3);
  });

  it("goes away when the next turn starts", () => {
    planUpdated(STEPS);
    turnCompleted();
    turnStarted(ROOT, "turn-2");
    expect(one(".plan-card")).toBeNull();
  });

  it("is not shown for a turn other than the thread's current one", () => {
    planUpdated(STEPS, { turnId: "turn-0" });
    expect(one(".plan-card")).toBeNull();
  });

  it("is the list of the thread being shown, not of another", () => {
    openSub();
    planUpdated(STEPS, { threadId: SUB });
    expect(one(".plan-card")).toBeNull();
  });
});

describe("transcript: files an answer names", () => {
  const link = () => one(".msg.assistant a")!;

  it("opens the file at its line, in the app", () => {
    openRoot();
    showRoot();
    itemCompleted(agentMessage("a1", "Xem [store.ts](src/lib/store.ts:42)."));
    fireEvent.click(link());
    expect(spies.onOpenFile.mock.calls).toEqual([["src/lib/store.ts", 42]]);
  });

  it("is plain text in a chat, which has no place to show a file", () => {
    openRoot();
    showRoot({ kind: "chat" });
    itemCompleted(agentMessage("a1", "Xem [store.ts](src/lib/store.ts:42) và [docs](https://example.com)."));
    expect(texts(".msg.assistant a")).toEqual(["docs"]);
  });
});

describe("transcript: what the server warns of", () => {
  const retrying = (message: string, additionalDetails: string | null = null) =>
    emit("error", { threadId: ROOT, turnId: "turn-1", willRetry: true, error: { message, codexErrorInfo: null, additionalDetails, misalignment: null } });
  const retry = () => one(".retry")?.textContent;

  beforeEach(() => {
    openRoot();
    showRoot();
  });

  it("says under Working why the last request is tried again, until the answer goes on", () => {
    turnStarted();
    itemCompleted(userMessage("u1", "go"));
    expect(retry()).toBeUndefined();
    retrying("Reconnecting... 1/5", "hết giờ chờ");
    expect(one(".working")!.nextElementSibling!.textContent).toBe("Reconnecting... 1/5\nhết giờ chờ");
    retrying("Reconnecting... 2/5");
    expect(retry()).toBe("Reconnecting... 2/5");
    itemStarted(agentMessage("a1"));
    expect(retry()).toBeUndefined();
  });

  it("says it inside the activity block as well, even while a step has not ended", () => {
    turnStarted();
    itemStarted(command("c1", { status: "inProgress" }));
    expect(one(".working")).toBeNull();
    retrying("Reconnecting... 1/5");
    expect(one(".turn-rows > .working")).not.toBeNull();
    expect(one(".turn-rows > .retry")!.textContent).toBe("Reconnecting... 1/5");
    turnCompleted();
    expect(retry()).toBeUndefined();
  });

  it("puts a warning between what came before it and what comes after", () => {
    itemCompleted(command("c1"));
    emit("warning", { threadId: ROOT, message: "Sắp hết hạn mức." });
    itemCompleted(command("c2"));
    expect(all(".items-inner > *").map((e) => e.className.split(" ")[0])).toEqual(["turn-block", "notice", "turn-block"]);
    expect(one(".notice")!.textContent).toBe("Sắp hết hạn mức.");
  });

  it("shows a warning about no session in particular until it is dismissed", () => {
    emit("configWarning", { summary: "Unknown key `modle`", details: null });
    expect(one(".notice")!.textContent).toBe("Unknown key `modle`");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss the warning" }));
    expect(one(".notice")).toBeNull();
  });
});

describe("transcript: errors", () => {
  beforeEach(() => {
    openRoot();
    showRoot();
  });

  it("shows why a turn failed, under the transcript", () => {
    itemCompleted(userMessage("u1", "go"));
    turnStarted();
    turnFailed(ROOT, "the provider refused the request");
    expect(errorText()).toBe("the provider refused the request");
    expect(one(".items-inner")!.lastElementChild!.classList.contains("error")).toBe(true);
    expect(one(".working")).toBeNull();
  });

  it("says a turn failed when the server gave no reason", () => {
    turnStarted();
    turnFailed(ROOT, null);
    expect(errorText()).toBe("turn failed");
  });

  it("drops the error when the next turn starts", () => {
    turnStarted();
    turnFailed(ROOT, "the provider refused the request");
    turnStarted(ROOT, "turn-2");
    expect(errorText()).toBeUndefined();
  });

  it("shows no error for a turn that completed or was interrupted", () => {
    turnStarted();
    turnCompleted(ROOT, { status: "interrupted" });
    expect(errorText()).toBeUndefined();
  });
});

describe("transcript: scrolling", () => {
  it("scrolls the list to its end when the thread gets an item", () => {
    const height = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(4321);
    openRoot();
    showRoot();
    scrollTo.mockClear();
    itemCompleted(userMessage("u1", "hi"));
    expect(scrollTo.mock.calls).toEqual([[{ top: 4321 }]]);
    expect(scrollTo.mock.contexts[0]).toBe(one(".items"));
    height.mockRestore();
  });

  it("scrolls as an answer streams", () => {
    openRoot();
    showRoot();
    itemStarted(agentMessage("a1"));
    scrollTo.mockClear();
    messageDelta("a1", "one ");
    messageDelta("a1", "two");
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it("does not scroll for what happens in another thread", () => {
    openRoot();
    openSub();
    showRoot();
    scrollTo.mockClear();
    itemCompleted(command("c1"), SUB);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  /** The reader moves the list: jsdom lays nothing out, so the three sizes are given. */
  function scrolledTo(top: number) {
    const list = one(".items")!;
    for (const [name, value] of Object.entries({ scrollHeight: 1000, clientHeight: 300, scrollTop: top })) {
      Object.defineProperty(list, name, { value, configurable: true });
    }
    fireEvent.scroll(list);
  }

  it("leaves the list where the reader scrolled up to, however much streams in", () => {
    openRoot();
    showRoot();
    itemStarted(agentMessage("a1"));
    scrolledTo(200);
    scrollTo.mockClear();
    messageDelta("a1", "one ");
    itemCompleted(command("c1"));
    void askApproval("command", 7, commandApproval());
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it.each([
    [652, 1],
    [651, 0],
  ])("follows the end again once the reader is back within 48 pixels of it (at %i of 700: %i)", (top, times) => {
    openRoot();
    showRoot();
    itemStarted(agentMessage("a1"));
    scrolledTo(200);
    scrolledTo(top);
    scrollTo.mockClear();
    messageDelta("a1", "one ");
    expect(scrollTo).toHaveBeenCalledTimes(times);
  });

  it("follows the end again when the reader sends a message", async () => {
    openRoot();
    showRoot();
    itemCompleted(agentMessage("a1", "an answer"));
    scrolledTo(200);
    await send("next question");
    scrollTo.mockClear();
    itemCompleted(userMessage("u2", "next question"));
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("opens another session at its end, wherever the last one was left", () => {
    const pane = (rootId: string) => (
      <ChatPane
        kind="code"
        cwd="/work/app"
        catalog={CATALOG}
        choice={CHOICE}
        onChoice={spies.onChoice}
        rootId={rootId}
        onRootChange={spies.onRootChange}
        onOpenFile={spies.onOpenFile}
        onOpenAgent={spies.onOpenAgent}
        rightOpen={false}
        onToggleRight={spies.onToggleRight}
        onShowAgents={spies.onShowAgents}
      />
    );
    openRoot();
    threadStarted(thread("thread-other"));
    itemCompleted(userMessage("u1", "theirs"), "thread-other");
    const view = render(pane(ROOT));
    itemCompleted(userMessage("u0", "mine"));
    scrolledTo(200);
    scrollTo.mockClear();
    view.rerender(pane("thread-other"));
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------- approvals

describe("approvals", () => {
  const cards = () => all(".approval");

  beforeEach(() => {
    openRoot();
    showRoot();
  });

  it("asks before a command runs, showing the command and the reason", () => {
    void askApproval("command", 7, commandApproval({ command: "rm -rf build", reason: "Xoá thư mục ngoài workspace" }));
    expect(cards()).toHaveLength(1);
    expect(texts(".approval > div.small")).toEqual(["hcodex wants to run:", "Xoá thư mục ngoài workspace"]);
    expect(one(".approval pre")!.textContent).toBe("rm -rf build");
    expect(within(cards()[0]).getAllByRole("button").map((b) => b.textContent)).toEqual(["Allow", "Allow for session", "Deny"]);
  });

  it("shows a placeholder for a command the request does not carry, and no reason line", () => {
    void askApproval("command", 7, commandApproval({ command: null }));
    expect(one(".approval pre")!.textContent).toBe("(command)");
    expect(texts(".approval > div.small")).toEqual(["hcodex wants to run:"]);
  });

  it("asks before files change, without a command", () => {
    void askApproval("file", 8, fileApproval({ reason: "writes outside the workspace" }));
    expect(texts(".approval > div.small")).toEqual(["hcodex wants to change files", "writes outside the workspace"]);
    expect(one(".approval pre")).toBeNull();
  });

  it.each([
    ["Windows PowerShell", `"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command 'git push origin main'`],
    ["a POSIX shell", "/bin/zsh -lc 'git push origin main'"],
  ])("shows the command as typed, without the %s wrapper, and the whole line as its tooltip", (_shell, line) => {
    void askApproval("command", 7, commandApproval({ command: line }));
    expect(one(".approval pre")!.textContent).toBe("git push origin main");
    expect(one(".approval pre")!.getAttribute("title")).toBe(line);
  });

  it("has no tooltip for a command that has no wrapper", () => {
    void askApproval("command", 7, commandApproval({ command: "git push" }));
    expect(one(".approval pre")!.hasAttribute("title")).toBe(false);
  });

  it("names the host when what is asked is network access", () => {
    void askApproval("command", 7, commandApproval({ command: null, networkApprovalContext: { host: "registry.npmjs.org", protocol: "https" } }));
    expect(texts(".approval > div.small")).toEqual(["hcodex wants to reach:"]);
    expect(one(".approval pre")!.textContent).toBe("registry.npmjs.org (https)");
  });

  it("names the file a change is about, from the change that came before the question", () => {
    itemStarted(fileChange("f1", [change("src/lib/store.ts", "update", EDIT_DIFF)], "inProgress"));
    void askApproval("file", 8, fileApproval());
    expect(texts(".approval > div.small")).toEqual(["hcodex wants to change a file:"]);
    expect(one(".approval pre")!.textContent).toBe("src/lib/store.ts");
  });

  it("lists the files of a change, and only counts those past the sixth", () => {
    const paths = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts", "h.ts"];
    itemStarted(fileChange("f1", paths.map((p) => change(p, "update", EDIT_DIFF)), "inProgress"));
    void askApproval("file", 8, fileApproval());
    expect(texts(".approval > div.small")).toEqual(["hcodex wants to change 8 files:"]);
    expect(one(".approval pre")!.textContent).toBe("a.ts\nb.ts\nc.ts\nd.ts\ne.ts\nf.ts\n… and 2 more");
  });

  it("lists all six files of a change of six, without counting any", () => {
    const paths = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"];
    itemStarted(fileChange("f1", paths.map((p) => change(p, "update", EDIT_DIFF)), "inProgress"));
    void askApproval("file", 8, fileApproval());
    expect(one(".approval pre")!.textContent).toBe(paths.join("\n"));
  });

  it("lists the change the question is about, not another one", () => {
    itemCompleted(fileChange("f0", [change("earlier.ts", "update", EDIT_DIFF)]));
    itemStarted(fileChange("f1", [change("asked.ts", "update", EDIT_DIFF), change("too.ts", "add", "x\n")], "inProgress"));
    itemStarted(command("f2"));
    void askApproval("file", 8, fileApproval());
    expect(one(".approval pre")!.textContent).toBe("asked.ts\ntoo.ts");
  });

  // Some providers number their calls from zero in every turn.
  it("names no file rather than those of an earlier turn's change with the same id", () => {
    itemCompleted(fileChange("f1", [change("earlier.ts", "update", EDIT_DIFF)]));
    void askApproval("file", 8, fileApproval({ turnId: "turn-2" }));
    expect(texts(".approval > div.small")).toEqual(["hcodex wants to change files"]);
    expect(one(".approval pre")).toBeNull();
  });

  it("takes the newer of two changes that were given one id", () => {
    itemCompleted(fileChange("f1", [change("first.ts", "update", EDIT_DIFF)]));
    itemStarted(fileChange("f1", [change("second.ts", "update", EDIT_DIFF)], "inProgress"));
    void askApproval("file", 8, fileApproval());
    expect(one(".approval pre")!.textContent).toBe("second.ts");
  });

  it("says what Allow for session would grant when the change asks for a folder", () => {
    void askApproval("file", 8, fileApproval({ grantRoot: "/work/shared" }));
    expect(texts(".approval > div.small")).toEqual(["hcodex wants to change files", "Allow for session lets it write under /work/shared without asking again."]);
  });

  it("keeps the end of the list in view when the question takes room from it", () => {
    itemStarted(command("c1"));
    scrollTo.mockClear();
    void askApproval("command", 7, commandApproval());
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.contexts[0]).toBe(one(".items"));
  });

  it.each([
    ["Allow", "accept"],
    ["Allow for session", "acceptForSession"],
    ["Deny", "decline"],
  ])("answers a click on %s with the decision %s, and the question goes away", async (label, decision) => {
    const answer = askApproval("command", 7, commandApproval());
    fireEvent.click(screen.getByRole("button", { name: label }));
    await expect(answer).resolves.toEqual({ decision });
    expect(cards()).toHaveLength(0);
  });

  it("answers a file change the same way", async () => {
    const answer = askApproval("file", 8, fileApproval());
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    await expect(answer).resolves.toEqual({ decision: "decline" });
  });

  it("stacks several questions and answers each on its own", async () => {
    const first = askApproval("command", 1, commandApproval({ command: "first" }));
    const second = askApproval("command", 2, commandApproval({ command: "second" }));
    expect(texts(".approval pre")).toEqual(["first", "second"]);
    fireEvent.click(within(cards()[1]).getByRole("button", { name: "Allow" }));
    await expect(second).resolves.toEqual({ decision: "accept" });
    expect(texts(".approval pre")).toEqual(["first"]);
    fireEvent.click(within(cards()[0]).getByRole("button", { name: "Deny" }));
    await expect(first).resolves.toEqual({ decision: "decline" });
  });

  it("names the sub-agent that asks", () => {
    openSub({ agentNickname: "Ada", agentRole: "reviewer" });
    void askApproval("command", 7, commandApproval({ threadId: SUB }));
    expect(texts(".approval > div.small")).toEqual(["Ada [reviewer] wants to run:"]);
    void askApproval("file", 8, fileApproval({ threadId: SUB }));
    expect(texts(".approval > div.small")).toEqual(["Ada [reviewer] wants to run:", "Ada [reviewer] wants to change files"]);
  });

  it("does not show the questions of another session", () => {
    threadStarted(thread("thread-other"));
    void askApproval("command", 7, commandApproval({ threadId: "thread-other" }));
    expect(cards()).toHaveLength(0);
  });

  it("shows the question of a thread the app was never told about, rather than nowhere", async () => {
    const answer = askApproval("command", 7, commandApproval({ threadId: "thread-never-announced", command: "git push" }));
    expect(cards()).toHaveLength(1);
    expect(one(".approval pre")!.textContent).toBe("git push");
    await click(within(cards()[0]).getByRole("button", { name: "Allow" }));
    expect(cards()).toHaveLength(0);
    await expect(answer).resolves.toEqual({ decision: "accept" });
  });

  it("stops showing it there once the thread turns out to belong to another session", () => {
    void askApproval("command", 7, commandApproval({ threadId: "thread-late" }));
    expect(cards()).toHaveLength(1);
    threadStarted(thread("thread-late"));
    expect(cards()).toHaveLength(0);
  });

  it("shows the other questions of the server in the same place, and takes them away the same way", async () => {
    const elicit = serverRequests.get("mcpServer/elicitation/request")!;
    let answer!: Promise<unknown>;
    const params = { threadId: ROOT, turnId: "turn-1", serverName: "jira", mode: "form", message: "Tạo việc mới?", _meta: null, requestedSchema: { type: "object", properties: {} } };
    act(() => {
      answer = elicit(params, 9);
      void elicit(params, 10);
    });
    expect(cards()).toHaveLength(2);
    fireEvent.click(within(cards()[0]).getByRole("button", { name: "Accept" }));
    await expect(answer).resolves.toEqual({ action: "accept", content: {}, _meta: null });
    expect(cards()).toHaveLength(1);
    emit("serverRequest/resolved", { threadId: ROOT, requestId: 10 });
    expect(cards()).toHaveLength(0);
  });

  it("keeps the composer usable while a question is open", () => {
    void askApproval("command", 7, commandApproval());
    type("meanwhile");
    expect(composer().value).toBe("meanwhile");
    expect(composer().disabled).toBe(false);
  });
});

describe("approvals: before a session is open", () => {
  it("shows no question while the pane has no thread", () => {
    openRoot();
    show();
    void askApproval("command", 7, commandApproval());
    expect(all(".approval")).toHaveLength(0);
  });
});
