/**
 * Thread store: one place that turns app-server notifications into per-thread state.
 *
 * A session is a tree: the main thread plus the sub-agents it spawned. app-server streams
 * item/turn/status events for every thread of the tree on the same connection, each tagged
 * with its `threadId`, so the store keeps items and status per thread and the UI picks
 * which thread to show.
 *
 * Sub-agents are not announced with `thread/started` (multi_agent_v2). They show up as
 * a `subAgentActivity` item in the parent, and as events carrying an unknown `threadId`;
 * both paths register the thread here and fetch its metadata with `thread/read`.
 */
import { useMemo, useSyncExternalStore } from "react";
import { rpc } from "./rpc";
import { cannotAsk, errorText } from "./questions";
import type { ServerRequest } from "../protocol/ServerRequest";
import type { Thread } from "../protocol/v2/Thread";
import type { ThreadItem } from "../protocol/v2/ThreadItem";
import type { ThreadStatus } from "../protocol/v2/ThreadStatus";
import type { Turn } from "../protocol/v2/Turn";
import type { ThreadStartResponse } from "../protocol/v2/ThreadStartResponse";
import type { ThreadResumeResponse } from "../protocol/v2/ThreadResumeResponse";
import type { ThreadForkResponse } from "../protocol/v2/ThreadForkResponse";
import type { ThreadReadResponse } from "../protocol/v2/ThreadReadResponse";
import type { TurnError } from "../protocol/v2/TurnError";
import type { TurnStartParams } from "../protocol/v2/TurnStartParams";
import type { TurnStartResponse } from "../protocol/v2/TurnStartResponse";
import type { ItemStartedNotification } from "../protocol/v2/ItemStartedNotification";
import type { ItemCompletedNotification } from "../protocol/v2/ItemCompletedNotification";
import type { AgentMessageDeltaNotification } from "../protocol/v2/AgentMessageDeltaNotification";
import type { CommandExecutionOutputDeltaNotification } from "../protocol/v2/CommandExecutionOutputDeltaNotification";
import type { ReasoningSummaryPartAddedNotification } from "../protocol/v2/ReasoningSummaryPartAddedNotification";
import type { ReasoningSummaryTextDeltaNotification } from "../protocol/v2/ReasoningSummaryTextDeltaNotification";
import type { TurnStartedNotification } from "../protocol/v2/TurnStartedNotification";
import type { TurnPlanUpdatedNotification } from "../protocol/v2/TurnPlanUpdatedNotification";
import type { TurnPlanStep } from "../protocol/v2/TurnPlanStep";
import type { TurnCompletedNotification } from "../protocol/v2/TurnCompletedNotification";
import type { TurnDiffUpdatedNotification } from "../protocol/v2/TurnDiffUpdatedNotification";
import type { ServerRequestResolvedNotification } from "../protocol/v2/ServerRequestResolvedNotification";
import type { ThreadStartedNotification } from "../protocol/v2/ThreadStartedNotification";
import type { ThreadStatusChangedNotification } from "../protocol/v2/ThreadStatusChangedNotification";
import type { ThreadClosedNotification } from "../protocol/v2/ThreadClosedNotification";
import type { ThreadTokenUsageUpdatedNotification } from "../protocol/v2/ThreadTokenUsageUpdatedNotification";
import type { TokenUsageBreakdown } from "../protocol/v2/TokenUsageBreakdown";
import type { TurnSteerParams } from "../protocol/v2/TurnSteerParams";
import type { TurnInterruptParams } from "../protocol/v2/TurnInterruptParams";
import type { ThreadInjectItemsParams } from "../protocol/v2/ThreadInjectItemsParams";
import type { CommandExecutionRequestApprovalParams } from "../protocol/v2/CommandExecutionRequestApprovalParams";
import type { FileChangeRequestApprovalParams } from "../protocol/v2/FileChangeRequestApprovalParams";
import type { McpServerElicitationRequestParams } from "../protocol/v2/McpServerElicitationRequestParams";
import type { McpServerElicitationRequestResponse } from "../protocol/v2/McpServerElicitationRequestResponse";
import type { PermissionsRequestApprovalParams } from "../protocol/v2/PermissionsRequestApprovalParams";
import type { PermissionsRequestApprovalResponse } from "../protocol/v2/PermissionsRequestApprovalResponse";
import type { ToolRequestUserInputParams } from "../protocol/v2/ToolRequestUserInputParams";
import type { ToolRequestUserInputResponse } from "../protocol/v2/ToolRequestUserInputResponse";
import type { DynamicToolCallParams } from "../protocol/v2/DynamicToolCallParams";
import type { DynamicToolCallResponse } from "../protocol/v2/DynamicToolCallResponse";
import type { ErrorNotification } from "../protocol/v2/ErrorNotification";
import type { WarningNotification } from "../protocol/v2/WarningNotification";
import type { ConfigWarningNotification } from "../protocol/v2/ConfigWarningNotification";

/** A line of the app's own in a transcript: a warning of the server, a request the app refused. */
export type NoticeItem = { type: "notice"; id: string; text: string };

export type UiItem = {
  item: ThreadItem | NoticeItem;
  /**
   * One per entry of a thread's list, for React. The item's own id is not enough: a provider
   * may give the first call of every answer the same id (`exec_command:0`, `msg-1`), and the
   * server passes those on as item ids. Read it with `itemKey`.
   */
  key?: string;
  /** Turn the item belongs to; not set when it is not known. */
  turnId?: string;
  stream: string;
  done: boolean;
  /** An `item/completed` came for it; an item that was only settled with its thread has none. */
  closed?: boolean;
  /** Epoch ms when the item started (server time when given, else when it arrived); 0 when unknown (history). */
  startedAt: number;
  /** Epoch ms when it finished; null while running or unknown. */
  completedAt: number | null;
};

/** The agent's task list for a turn, from `turn/plan/updated`. */
export type Plan = { turnId: string; explanation: string | null; steps: TurnPlanStep[] };

/** What the agent list shows for one thread. */
export type AgentState = "running" | "waiting" | "idle" | "done" | "error" | "closed" | "notLoaded";

export type ThreadMeta = {
  id: string;
  parentId: string | null;
  title: string;
  cwd: string;
  provider: string;
  model: string | null;
  role: string | null;
  nickname: string | null;
  /** Agent path of a sub-agent, e.g. `/root/reviewer`. */
  path: string | null;
  state: AgentState;
  /** Epoch ms when the running turn started; null when no turn is running. */
  turnStartedAt: number | null;
  /** Id of the running or last turn; a plan is shown only for this turn. */
  turnId: string | null;
  /** Duration of the last finished turn. */
  lastTurnMs: number | null;
  /** Current command, or the last thing the agent said or did. */
  activity: string;
  /**
   * Whether the server starts a turn typed for this thread. It refuses one for a sub-agent its
   * parent owns; null when the server did not say.
   */
  directInput: boolean | null;
  /** False until `thread/read` (or start/resume) filled in the real metadata. */
  known: boolean;
  historyLoaded: boolean;
  /** How the last turn ended, when that has not been seen: another session was open. */
  unread?: "finished" | "failed" | null;
};

/** A decision by its name (a command, a file change), or the whole answer (anything else). */
export type Answer = string | McpServerElicitationRequestResponse | ToolRequestUserInputResponse | PermissionsRequestApprovalResponse;

/** A question of the server that waits for the user. */
export type Approval = {
  key: string;
  threadId: string;
  resolve: (answer: Answer) => void;
} & (
  | { kind: "command"; params: CommandExecutionRequestApprovalParams }
  | { kind: "file"; params: FileChangeRequestApprovalParams }
  | { kind: "elicitation"; params: McpServerElicitationRequestParams }
  | { kind: "input"; params: ToolRequestUserInputParams }
  | { kind: "permissions"; params: PermissionsRequestApprovalParams }
);

/** A warning that belongs to no thread, such as one about the config file. */
export type Notice = { id: string; text: string };

/**
 * Context in use after the last model request, and the model's window when known. `last` is that
 * request split by kind of token, `total` the sum over every request of the session.
 */
export type Usage = { used: number; window: number | null; last: TokenUsageBreakdown; total: TokenUsageBreakdown };

/**
 * A message typed while a turn ran, from the moment it is sent until the agent has read it. The
 * server takes it at once and hands it over at the agent's next step, or forgets it when the turn
 * is stopped before that.
 */
export type Pending = {
  /** Sent along with the message; the transcript's copy carries it too (`clientId`). */
  id: string;
  text: string;
  /** Model of the turn it starts, when the running one is over before it arrives. */
  model: string | null;
  /** The turn that took it; null while no turn has. */
  turnId: string | null;
  /** Not on its way: the turn is still starting, or is one that takes no messages. */
  held: boolean;
};

type State = {
  threads: Record<string, ThreadMeta>;
  items: Record<string, UiItem[]>;
  diffs: Record<string, string | null>;
  errors: Record<string, string>;
  /** Why the running turn's last request is being tried again; only while it is. */
  retries: Record<string, string>;
  notices: Notice[];
  usage: Record<string, Usage>;
  approvals: Approval[];
  plans: Record<string, Plan>;
  pending: Record<string, Pending[]>;
  /** Messages no agent read, for the composer of their session to take back. */
  returned: Record<string, string>;
};

/** Something of a session that its user may be waiting for. */
export type SessionEvent = {
  kind: "finished" | "failed" | "question";
  /** Main thread of the session; null when a thread asks that the app has not been told about. */
  threadId: string | null;
  /** Empty when it has no name yet. */
  title: string;
  /** What the agent said last, why it failed, or what it asks for. One line. */
  detail: string;
};

const EMPTY_ITEMS: UiItem[] = [];
const NO_PENDING: Pending[] = [];

let state: State = { threads: {}, items: {}, diffs: {}, errors: {}, retries: {}, notices: [], usage: {}, approvals: [], plans: {}, pending: {}, returned: {} };
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

// ---------------------------------------------------------------- thread metadata

export function stateFromStatus(status: ThreadStatus, prev: ThreadMeta | undefined, isSub: boolean): AgentState {
  switch (status.type) {
    case "active":
      return status.activeFlags.length > 0 ? "waiting" : "running";
    case "systemError":
      return "error";
    case "notLoaded":
      // A finished sub-agent is unloaded; keep what we already know about it.
      return prev && prev.state !== "running" && prev.state !== "waiting" ? prev.state : "notLoaded";
    case "idle":
      if (prev?.state === "error" || prev?.state === "closed") return prev.state;
      return isSub && (prev?.state === "running" || prev?.state === "waiting" || prev?.state === "done") ? "done" : "idle";
  }
}

export function titleOf(t: Thread): string {
  const text = (t.name ?? t.preview ?? "").trim().split("\n")[0].trimEnd();
  return text || "(untitled)";
}

/** What a session is called: its title, else its first message (the server names it after the first turn); empty for a new one. */
export function sessionTitle(t: ThreadMeta | null | undefined, items: UiItem[]): string {
  if (t?.title && t.title !== "(untitled)") return t.title;
  const first = items.find((x) => x.item.type === "userMessage")?.item;
  return first?.type === "userMessage" ? first.content.map((c) => ("text" in c ? c.text : "")).join("").trim().split("\n")[0] : "";
}

function placeholder(id: string, parentId: string | null): ThreadMeta {
  return {
    id,
    parentId,
    title: "",
    cwd: "",
    provider: "",
    model: null,
    role: null,
    nickname: null,
    path: null,
    state: "idle",
    turnStartedAt: null,
    turnId: null,
    lastTurnMs: null,
    activity: "",
    directInput: null,
    known: false,
    historyLoaded: false,
  };
}

function patchThread(id: string, patch: Partial<ThreadMeta>) {
  const prev = state.threads[id] ?? placeholder(id, null);
  set({ threads: { ...state.threads, [id]: { ...prev, ...patch } } });
}

/** Merge server metadata for a thread, keeping what only the client knows (path, activity). */
function upsertThread(t: Thread, extra?: Partial<ThreadMeta>) {
  const prev = state.threads[t.id];
  const isSub = t.parentThreadId != null || prev?.parentId != null;
  patchThread(t.id, {
    parentId: t.parentThreadId ?? prev?.parentId ?? null,
    title: titleOf(t),
    cwd: t.cwd,
    provider: t.modelProvider,
    model: t.model ?? prev?.model ?? null,
    role: t.agentRole,
    nickname: t.agentNickname,
    state: stateFromStatus(t.status, prev, isSub),
    // An experimental field, which the generated types leave out. An unloaded thread has none.
    directInput: (t as { canAcceptDirectInput?: boolean | null }).canAcceptDirectInput ?? prev?.directInput ?? null,
    known: true,
    ...extra,
  });
}

const metaRequests = new Set<string>();

/** Make sure a thread seen in an event is in the store, then fetch its metadata once. */
function ensureThread(id: string, parentId: string | null = null, patch?: Partial<ThreadMeta>) {
  const prev = state.threads[id];
  if (!prev) {
    patchThread(id, { ...placeholder(id, parentId), ...patch });
  } else if (patch || (parentId && !prev.parentId)) {
    patchThread(id, { ...patch, parentId: prev.parentId ?? parentId });
  }
  if (state.threads[id]?.known || metaRequests.has(id)) return;
  metaRequests.add(id);
  rpc
    .request<ThreadReadResponse>("thread/read", { threadId: id })
    .then((r) => upsertThread(r.thread))
    .catch(() => {})
    .finally(() => metaRequests.delete(id));
}

// ---------------------------------------------------------------- items

/**
 * The interpreter a command line starts with: its bare name, or its full path. A path with a
 * space in it (`C:/Program Files/Git/bin/bash.exe`) comes quoted, or from a drive letter on;
 * its separators are `/` or `\`, the latter sometimes doubled by the quoting.
 */
const interpreter = (names: string) => {
  const exe = `(?:${names})(?:\\.exe)?`;
  return `(?:"(?:[^"]*[\\\\/])?${exe}"|'(?:[^']*[\\\\/])?${exe}'|(?:[A-Za-z]:[\\\\/]+(?:[^"'\\\\/]+[\\\\/]+)*|[^\\s"']*[\\\\/])?${exe})`;
};
const POSIX_SHELL = new RegExp(`^${interpreter("zsh|bash|sh")}\\s+-l?c\\s+([\\s\\S]*)$`);
const WINDOWS_SHELL = new RegExp(
  `^${interpreter("powershell|pwsh|cmd")}\\s+(?:-NoProfile\\s+|-NoLogo\\s+|-NonInteractive\\s+|-ExecutionPolicy\\s+\\S+\\s+)*(?:-Command|-c|\\/c)\\s+([\\s\\S]*)$`,
  "i",
);

/**
 * The agent runs commands through a shell (`zsh -lc '…'` on macOS; `powershell.exe -Command …`,
 * `cmd.exe /c …` or Git Bash's `"C:/Program Files/Git/bin/bash.exe" -lc '…'` on Windows); show
 * what it actually ran.
 */
export function displayCommand(command: string): string {
  const posix = POSIX_SHELL.exec(command);
  if (posix) {
    // The script is one argument: quoted, or a single word. Anything else is not this wrapper.
    const script = posix[1].trim();
    const quoted = script.match(/^(['"])([\s\S]*)\1$/);
    if (quoted) return quoted[2];
    return /^[^\s'"]+$/.test(script) ? script : command;
  }
  const win = WINDOWS_SHELL.exec(command);
  if (!win) return command;
  const inner = win[1].trim();
  const quoted = inner.match(/^(['"])([\s\S]*)\1$/);
  return quoted ? quoted[2] : inner;
}

export function activityOf(item: ThreadItem): string | null {
  switch (item.type) {
    case "commandExecution":
      return `$ ${displayCommand(item.command)}`;
    case "agentMessage":
      return item.text ? item.text.trim().split("\n")[0].trimEnd() : null;
    case "fileChange":
      return item.changes.length ? `edit ${item.changes.map((c) => c.path.split(/[\\/]/).pop()).join(", ")}` : null;
    case "mcpToolCall":
      return `tool ${item.server}.${item.tool}`;
    default:
      return null;
  }
}

/** Sub-agents referenced by an item of `parentId`; registers them in the store. */
function registerChildren(parentId: string, item: ThreadItem) {
  if (item.type === "subAgentActivity") {
    const next: Partial<ThreadMeta> = { path: item.agentPath };
    if (item.model) next.model = item.model;
    const prev = state.threads[item.agentThreadId];
    if (item.kind === "started" && !prev?.turnStartedAt) next.state = "running";
    if (item.kind === "completed") next.state = "done";
    if (item.kind === "interrupted") next.state = "idle";
    ensureThread(item.agentThreadId, parentId, next);
  } else if (item.type === "collabAgentToolCall") {
    for (const id of item.receiverThreadIds) ensureThread(id, parentId, item.model ? { model: item.model } : undefined);
  }
}

/** What React tells two entries of a list apart by. */
export const itemKey = (ui: UiItem) => ui.key ?? ui.item.id;

/** Where the newest entry of that id in that turn is, or -1. */
function newest(list: UiItem[], id: string, turnId: string) {
  for (let i = list.length - 1; i >= 0; i--) if (list[i].item.id === id && (list[i].turnId ?? "") === turnId) return i;
  return -1;
}

/** A key no entry of `list` has yet: the turn and the id, numbered from the second one on. */
function freshKey(list: UiItem[], id: string, turnId: string) {
  const base = turnId ? `${turnId}:${id}` : id;
  const taken = list.filter((x) => (x.turnId ?? "") === turnId && x.item.id === id).length;
  return taken ? `${base}#${taken + 1}` : base;
}

function upsertItem(threadId: string, turnId: string, item: ThreadItem, done: boolean) {
  const list = state.items[threadId] ?? EMPTY_ITEMS;
  const i = newest(list, item.id, turnId);
  const prev = i < 0 ? undefined : list[i];
  // An item does not start once it is over, and is not completed twice: the same id after
  // that is another item, whose provider reused the id. Without this the second answer or
  // command of a session replaced the first one where it stood. A completion that comes
  // late for an item settled with its thread (`closed` not set) is still its own.
  const another = prev !== undefined && (done ? prev.closed === true : prev.done);
  const next = list.slice();
  const now = Date.now();
  if (!prev || another) {
    next.push({
      item,
      key: freshKey(list, item.id, turnId),
      turnId,
      stream: "",
      done,
      closed: done,
      startedAt: item.startedAtMs ?? now,
      completedAt: done ? (item.completedAtMs ?? now) : null,
    });
  } else {
    next[i] = {
      ...prev,
      item,
      // A start that comes again for an item still under way (a stream that was retried)
      // begins its text again: what the first attempt streamed is not part of the second.
      stream: done ? prev.stream : "",
      done: done || prev.done,
      closed: done || prev.closed,
      completedAt: prev.completedAt ?? (done ? (item.completedAtMs ?? now) : null),
    };
  }
  set({ items: { ...state.items, [threadId]: next } });
  registerChildren(threadId, item);
  const activity = activityOf(item);
  if (activity) patchThread(threadId, { activity });
}

let notices = 0;

/**
 * Puts a line of the app's own into a thread's transcript, where the turn has got to; without a
 * thread it goes to the list every session shows. The same line twice in a row is one.
 */
function notice(threadId: string | null | undefined, text: string) {
  const id = `notice-${++notices}`;
  if (!threadId) {
    if (!state.notices.some((n) => n.text === text)) set({ notices: [...state.notices, { id, text }] });
    return;
  }
  ensureThread(threadId);
  const list = state.items[threadId] ?? EMPTY_ITEMS;
  const last = list[list.length - 1]?.item;
  if (last?.type === "notice" && last.text === text) return;
  const now = Date.now();
  const turnId = state.threads[threadId]?.turnId ?? "";
  const ui: UiItem = { item: { type: "notice", id, text }, key: id, turnId, stream: "", done: true, closed: true, startedAt: now, completedAt: now };
  set({ items: { ...state.items, [threadId]: [...list, ui] } });
}

/** The user has read a warning of the list that every session shows. */
export function dismissNotice(id: string) {
  set({ notices: state.notices.filter((n) => n.id !== id) });
}

/** The turn goes on, or is over: it is not trying again any more. */
function clearRetry(threadId: string) {
  if (!(threadId in state.retries)) return;
  const { [threadId]: _over, ...retries } = state.retries;
  set({ retries });
}

/**
 * A thread that has come to rest has nothing in progress. An interrupted command gets no
 * `item/completed`, so without this it would read "running…" and keep counting for good.
 * The item keeps the status the server last gave it; `done` is what says it is over.
 */
function settleItems(threadId: string) {
  const list = state.items[threadId];
  if (!list || list.every((x) => x.done)) return;
  const now = Date.now();
  set({ items: { ...state.items, [threadId]: list.map((x) => (x.done ? x : { ...x, done: true, completedAt: x.completedAt ?? now })) } });
}

function appendStream(threadId: string, turnId: string, itemId: string, delta: string) {
  const list = state.items[threadId];
  if (!list) return;
  // The newest one: of two items with one id, only the later can still be streaming.
  const i = newest(list, itemId, turnId);
  if (i < 0) return;
  const next = list.slice();
  next[i] = { ...next[i], stream: next[i].stream + delta };
  set({ items: { ...state.items, [threadId]: next } });
}

function itemsFromTurns(turns: Turn[]): UiItem[] {
  const list: UiItem[] = [];
  for (const t of turns) {
    // What a turn still under way was doing when it was read gets its completion later.
    const closed = t.status !== "inProgress";
    for (const item of t.items) {
      const key = freshKey(list, item.id, t.id);
      list.push({ item, key, turnId: t.id, stream: "", done: true, closed, startedAt: item.startedAtMs ?? 0, completedAt: item.completedAtMs ?? null });
    }
  }
  return list;
}

/**
 * The turns the store has from their first item on: seen starting, or read from the history.
 * Of any other turn it only has what came after it began to listen.
 */
const whole = new Set<string>();
const turnKey = (threadId: string, turnId: string) => `${threadId}\n${turnId}`;

/**
 * Fills in, from a thread's persisted history, what the store does not have of it.
 *
 * A turn the store has whole is left as it is: it was either read from this history before,
 * or seen as it happened, with its streamed text and its times. The two cannot be matched item
 * by item: the history numbers its messages itself (`item-1`, `item-2`), where a live message
 * has the id its provider gave it, so matching by id showed every message of a session twice
 * once the session was opened again. Turn ids are the same on both sides.
 *
 * A turn the store only has the end of is the history's, followed by what the history does
 * not have yet.
 */
function setHistory(threadId: string, turns: Turn[]) {
  const current = state.items[threadId] ?? EMPTY_ITEMS;
  const here = new Map<string, UiItem[]>();
  for (const x of current) {
    const turn = x.turnId ?? "";
    here.set(turn, [...(here.get(turn) ?? []), x]);
  }
  const kept = (t: Turn) => here.has(t.id) && whole.has(turnKey(threadId, t.id));
  const fresh = itemsFromTurns(turns.filter((t) => !kept(t)));
  const next: UiItem[] = [];
  // In the history's order; what it does not have yet is newer, and comes after.
  for (const t of turns) {
    const mine = here.get(t.id) ?? [];
    if (kept(t)) {
      next.push(...mine);
      continue;
    }
    const theirs = fresh.filter((x) => x.turnId === t.id);
    const ids = new Set(theirs.map((x) => x.item.id));
    next.push(...theirs, ...mine.filter((x) => !ids.has(x.item.id)));
    whole.add(turnKey(threadId, t.id));
  }
  const saved = new Set(turns.map((t) => t.id));
  next.push(...current.filter((x) => !saved.has(x.turnId ?? "")));
  set({ items: { ...state.items, [threadId]: next } });
  for (const x of fresh) if (x.item.type !== "notice") registerChildren(threadId, x.item);
  patchThread(threadId, { historyLoaded: true });
}

// ---------------------------------------------------------------- what a session's user waits for

const sessionListeners = new Set<(e: SessionEvent) => void>();

/** `cb` hears of every session that finishes, fails or asks. What the user stopped is not told of. */
export function onSessionEvent(cb: (e: SessionEvent) => void): () => void {
  sessionListeners.add(cb);
  return () => sessionListeners.delete(cb);
}

/** The threads this app started or opened: its sessions. The server has others, of its own and sub-agents. */
const opened = new Set<string>();

function tell(kind: SessionEvent["kind"], threadId: string | null, detail: string) {
  const title = threadId ? sessionTitle(state.threads[threadId], state.items[threadId] ?? EMPTY_ITEMS) : "";
  sessionListeners.forEach((l) => l({ kind, threadId, title, detail }));
}

/** The first line of the turn's last answer, without the marks of a heading or a list. */
function lastWords(threadId: string, turnId: string): string {
  const list = state.items[threadId] ?? EMPTY_ITEMS;
  for (let i = list.length - 1; i >= 0; i--) {
    const { item, stream } = list[i];
    if (list[i].turnId !== turnId || item.type !== "agentMessage") continue;
    const line = (item.text || stream).split("\n").find((l) => l.trim());
    return line ? line.trim().replace(/^(#+|[-*>])\s+/, "").replace(/\*\*|`/g, "") : "";
  }
  return "";
}

const asksFor = (kind: Approval["kind"], params: unknown): string => {
  switch (kind) {
    case "command":
      return "Wants to run a command";
    case "file":
      return "Wants to change files";
    case "permissions":
      return "Asks for more permissions";
    case "input":
      return "Asks you a question";
    case "elicitation":
      return `${(params as McpServerElicitationRequestParams).serverName} asks you a question`;
  }
};

export function markUnread(threadId: string, how: "finished" | "failed") {
  if (state.threads[threadId]) patchThread(threadId, { unread: how });
}

/** The session is in view. */
export function markRead(threadId: string) {
  if (state.threads[threadId]?.unread) patchThread(threadId, { unread: null });
}

// ---------------------------------------------------------------- notifications

let wired = false;

/** Subscribe the store to app-server events. Idempotent; call once after `initialize`. */
export function wireStore() {
  if (wired) return;
  wired = true;

  rpc.onNotification("thread/started", (p) => {
    upsertThread((p as ThreadStartedNotification).thread);
  });
  rpc.onNotification("thread/status/changed", (p) => {
    const { threadId, status } = p as ThreadStatusChangedNotification;
    ensureThread(threadId);
    const prev = state.threads[threadId];
    const next = stateFromStatus(status, prev, prev?.parentId != null);
    patchThread(threadId, { state: next });
    if (next !== "running" && next !== "waiting") settleItems(threadId);
  });
  rpc.onNotification("thread/closed", (p) => {
    const { threadId } = p as ThreadClosedNotification;
    if (state.threads[threadId]) patchThread(threadId, { state: "closed", turnStartedAt: null });
    settleItems(threadId);
    handBack(threadId, () => true);
  });
  rpc.onNotification("turn/started", (p) => {
    const { threadId, turn } = p as TurnStartedNotification;
    ensureThread(threadId);
    starting.delete(threadId);
    whole.add(turnKey(threadId, turn.id));
    patchThread(threadId, { state: "running", turnStartedAt: Date.now(), turnId: turn.id, unread: null });
    const { [threadId]: _dropped, ...errors } = state.errors;
    set({ errors });
    clearRetry(threadId);
    sendHeld(threadId);
  });
  rpc.onNotification("error", (p) => {
    const { threadId, error, willRetry } = p as ErrorNotification;
    ensureThread(threadId);
    const text = errorText(error, "the request failed");
    // Of a request that is sent again the turn itself says nothing: without this the agent
    // would seem to think for as long as the provider is out of reach.
    if (willRetry) set({ retries: { ...state.retries, [threadId]: text } });
    else {
      clearRetry(threadId);
      set({ errors: { ...state.errors, [threadId]: text } });
    }
  });
  const warned = (p: unknown) => {
    const { threadId, message } = p as WarningNotification;
    notice(threadId, message);
  };
  rpc.onNotification("warning", warned);
  rpc.onNotification("guardianWarning", warned);
  rpc.onNotification("configWarning", (p) => {
    const { summary, details, path, range } = p as ConfigWarningNotification;
    const where = path ? `${path}${range ? `:${range.start.line}` : ""}` : null;
    notice(null, [summary, details, where].filter(Boolean).join("\n"));
  });
  rpc.onNotification("turn/completed", (p) => {
    const { threadId, turn } = p as TurnCompletedNotification;
    const prev = state.threads[threadId];
    const isSub = prev?.parentId != null;
    const failed = turn.status === "failed";
    patchThread(threadId, {
      state: failed ? "error" : isSub ? "done" : "idle",
      lastTurnMs: turn.durationMs ?? (prev?.turnStartedAt ? Date.now() - prev.turnStartedAt : null),
      turnStartedAt: null,
    });
    if (failed) set({ errors: { ...state.errors, [threadId]: errorText(turn.error, "turn failed") } });
    clearRetry(threadId);
    settleItems(threadId);
    // A turn that is over asks nothing any more, whether or not the server said so one by one.
    if (state.approvals.some((a) => a.threadId === threadId && a.params.turnId === turn.id)) {
      set({ approvals: state.approvals.filter((a) => !(a.threadId === threadId && a.params.turnId === turn.id)) });
    }
    ended.set(threadId, turn.id);
    // What the agent has read of this turn's messages has left the list by now. One that is
    // still being answered for is settled by that answer (`deliver`).
    const over = turn.status === "completed";
    handBack(threadId, (p) => p.turnId === turn.id || (p.held && !over));
    // A message that is still on its way starts the next turn: the session is not done.
    const goesOn = state.pending[threadId]?.length;
    if (over) sendHeld(threadId);
    if (goesOn || !opened.has(threadId) || turn.status === "interrupted") return;
    tell(failed ? "failed" : "finished", threadId, failed ? state.errors[threadId] : lastWords(threadId, turn.id));
  });
  rpc.onNotification("turn/plan/updated", (p) => {
    const { threadId, turnId, explanation, plan } = p as TurnPlanUpdatedNotification;
    set({ plans: { ...state.plans, [threadId]: { turnId, explanation, steps: plan } } });
  });
  rpc.onNotification("turn/diff/updated", (p) => {
    const { threadId, diff } = p as TurnDiffUpdatedNotification;
    set({ diffs: { ...state.diffs, [threadId]: diff || null } });
  });
  rpc.onNotification("thread/tokenUsage/updated", (p) => {
    const { threadId, tokenUsage } = p as ThreadTokenUsageUpdatedNotification;
    set({
      usage: {
        ...state.usage,
        [threadId]: {
          used: tokenUsage.last.totalTokens,
          window: tokenUsage.modelContextWindow,
          last: tokenUsage.last,
          total: tokenUsage.total,
        },
      },
    });
  });
  rpc.onNotification("item/started", (p) => {
    const { threadId, turnId, item } = p as ItemStartedNotification;
    ensureThread(threadId);
    clearRetry(threadId);
    arrived(threadId, item);
    upsertItem(threadId, turnId ?? "", item, false);
  });
  rpc.onNotification("item/completed", (p) => {
    const { threadId, turnId, item } = p as ItemCompletedNotification;
    ensureThread(threadId);
    clearRetry(threadId);
    arrived(threadId, item);
    upsertItem(threadId, turnId ?? "", item, true);
  });
  rpc.onNotification("item/agentMessage/delta", (p) => {
    const { threadId, turnId, itemId, delta } = p as AgentMessageDeltaNotification;
    clearRetry(threadId);
    appendStream(threadId, turnId ?? "", itemId, delta);
  });
  rpc.onNotification("item/commandExecution/outputDelta", (p) => {
    const { threadId, turnId, itemId, delta } = p as CommandExecutionOutputDeltaNotification;
    appendStream(threadId, turnId ?? "", itemId, delta);
  });
  // Thinking is drawn while it arrives, from its summary as that is written; the finished item
  // brings the same text again as `summary`. A part after the first begins on a line of its
  // own, the way the parts of the finished summary are joined.
  rpc.onNotification("item/reasoning/summaryPartAdded", (p) => {
    const { threadId, turnId, itemId, summaryIndex } = p as ReasoningSummaryPartAddedNotification;
    if (summaryIndex > 0) appendStream(threadId, turnId ?? "", itemId, "\n");
  });
  rpc.onNotification("item/reasoning/summaryTextDelta", (p) => {
    const { threadId, turnId, itemId, delta } = p as ReasoningSummaryTextDeltaNotification;
    clearRetry(threadId);
    appendStream(threadId, turnId ?? "", itemId, delta);
  });

  // The server takes a question back when its turn ends or is stopped, and says so. The card
  // then goes without an answer: there is nobody left to hear one.
  rpc.onNotification("serverRequest/resolved", (p) => {
    const { requestId } = p as ServerRequestResolvedNotification;
    const key = String(requestId);
    if (state.approvals.some((a) => a.key === key)) set({ approvals: state.approvals.filter((a) => a.key !== key) });
  });

  const ask = (kind: Approval["kind"]) => (params: unknown, id: number | string): Promise<unknown> =>
    new Promise((resolve) => {
      const key = String(id);
      const approval = {
        key,
        kind,
        params,
        threadId: (params as { threadId: string }).threadId,
        resolve: (answer: Answer) => {
          set({ approvals: state.approvals.filter((a) => a.key !== key) });
          resolve(typeof answer === "string" ? { decision: answer } : answer);
        },
      } as Approval;
      // The server asks again, under the same id, when a thread that waits for an answer is
      // opened again. It stays one card, in its place, and the answer goes to the later asking.
      const again = state.approvals.some((a) => a.key === key);
      set({ approvals: again ? state.approvals.map((a) => (a.key === key ? approval : a)) : [...state.approvals, approval] });
      if (again) return;
      const root = rootOf(state.threads, approval.threadId);
      tell("question", state.threads[root] ? root : null, asksFor(kind, params));
    });
  // The server hears an error with this reason, and the user reads the same one.
  const refuse = (threadId: string | null | undefined, reason: string) => {
    notice(threadId, reason);
    throw new Error(reason);
  };

  // Every request the protocol has is a question for the user or is refused here, with a reason
  // the transcript shows; the type checker names one that is missing. The server waits for an
  // answer without a time limit, so a request nobody handles would hold its turn up for good.
  const requests: Record<ServerRequest["method"], (params: unknown, id: number | string) => unknown> = {
    "item/commandExecution/requestApproval": ask("command"),
    "item/fileChange/requestApproval": ask("file"),
    "item/tool/requestUserInput": ask("input"),
    "item/permissions/requestApproval": ask("permissions"),
    "mcpServer/elicitation/request": (params, id) => {
      const p = params as McpServerElicitationRequestParams;
      const reason = cannotAsk(p);
      if (!reason) return ask("elicitation")(params, id);
      notice(p.threadId, `The MCP server ${p.serverName} asked a question that was declined, because ${reason}: ${p.message}`);
      return { action: "decline", content: null, _meta: null } satisfies McpServerElicitationRequestResponse;
    },
    // The app registers no tools of its own; a session another program started may name one. The
    // agent reads the answer as the tool's output and goes on.
    "item/tool/call": (params) => {
      const p = params as DynamicToolCallParams;
      const text = `The tool ${p.namespace ? `${p.namespace}.` : ""}${p.tool} was not run: it belongs to another program, and this app has no tools of its own.`;
      notice(p.threadId, text);
      return { contentItems: [{ type: "inputText", text }], success: false } satisfies DynamicToolCallResponse;
    },
    "account/chatgptAuthTokens/refresh": () =>
      refuse(null, "hcodex asked this app for new ChatGPT tokens, which it does not keep. Sign in again with `hcodex login`."),
    "attestation/generate": () => refuse(null, "hcodex asked for proof of the device, which this app cannot give."),
    // The questions of the old protocol, which a thread started by this app never raises.
    applyPatchApproval: (params) =>
      refuse((params as { conversationId: string }).conversationId, "A file change was refused: it was asked for in the old protocol, which this app does not show."),
    execCommandApproval: (params) =>
      refuse((params as { conversationId: string }).conversationId, "A command was refused: it was asked for in the old protocol, which this app does not show."),
  };
  for (const [method, handler] of Object.entries(requests)) rpc.onServerRequest(method, handler);
  // The server may be newer than the app.
  rpc.onServerRequest("*", (params, _id, method) =>
    refuse((params as { threadId?: string } | null)?.threadId, `hcodex asked something this app does not know (${method}). It was refused; a newer app may be needed.`),
  );
}

// ---------------------------------------------------------------- actions

export type ModelChoice = { provider: string; model: string };

function adopt(r: ThreadStartResponse | ThreadResumeResponse | ThreadForkResponse) {
  upsertThread(r.thread, { provider: r.modelProvider, model: r.model });
  opened.add(r.thread.id);
  return r.thread.id;
}

/**
 * How much a session may touch. Chat sessions are read-only and never ask for approval:
 * they answer questions without changing files or running anything that needs a grant.
 */
export type SessionKind = "chat" | "code";

const CHAT_INSTRUCTIONS =
  "This is a chat session with no project workspace. Answer directly. " +
  "Do not try to edit files or run project commands; the sandbox is read-only.";

const CHAT_PERMISSIONS = { approvalPolicy: "never", sandbox: "read-only", developerInstructions: CHAT_INSTRUCTIONS };
const CODE_PERMISSIONS = { approvalPolicy: "on-request", sandbox: "workspace-write" };

/**
 * Sent on every start, resume and fork. The app-server does not carry a session's sandbox
 * over: without these, a resumed or forked thread gets the config default for its folder,
 * which is read-only unless the folder is a trusted project.
 */
const permissionsFor = (kind: SessionKind | undefined) => (kind === "chat" ? CHAT_PERMISSIONS : CODE_PERMISSIONS);

/**
 * Per-thread config overrides. `[agents] default_subagent_model` names a model of the default
 * provider; on any other provider that name does not exist and every spawn fails, so sub-agents
 * of such a session default to the session's own model.
 */
export function configOverrides(choice: ModelChoice | null, defaultProvider: string) {
  if (!choice?.model || !choice.provider || choice.provider === defaultProvider) return {};
  return { config: { "agents.default_subagent_model": choice.model } };
}

export type StartOptions = { kind?: SessionKind; defaultProvider?: string };

export async function startThread(cwd: string, choice: ModelChoice | null, opts: StartOptions = {}): Promise<string> {
  const r = await rpc.request<ThreadStartResponse>("thread/start", {
    cwd,
    model: choice?.model || null,
    modelProvider: choice?.provider || null,
    ...permissionsFor(opts.kind),
    ...configOverrides(choice, opts.defaultProvider ?? ""),
  });
  return adopt(r);
}

/**
 * Load a saved thread so it can continue; fills its history. A code session is reopened
 * writable inside its workspace, a chat session read-only, whatever they were recorded with.
 */
export async function resumeThread(threadId: string, kind: SessionKind = "code"): Promise<string> {
  const r = await rpc.request<ThreadResumeResponse>("thread/resume", { threadId, ...permissionsFor(kind) });
  const id = adopt(r);
  setHistory(id, r.thread.turns);
  return id;
}

/** Continue a conversation on another provider: fork it, or start fresh if it has no turns yet. */
export async function switchProvider(threadId: string, cwd: string, choice: ModelChoice, opts: StartOptions = {}): Promise<string> {
  try {
    const r = await rpc.request<ThreadForkResponse>("thread/fork", {
      threadId,
      modelProvider: choice.provider,
      model: choice.model,
      ...permissionsFor(opts.kind),
      ...configOverrides(choice, opts.defaultProvider ?? ""),
    });
    const id = adopt(r);
    setHistory(id, r.thread.turns);
    return id;
  } catch (e) {
    // A thread without a turn has no rollout to fork from.
    if (String(e).includes("no rollout found")) return startThread(cwd, choice, opts);
    throw e;
  }
}

/** Fetch a thread's persisted turns (used when opening a sub-agent). */
export async function loadHistory(threadId: string): Promise<void> {
  try {
    const r = await rpc.request<ThreadReadResponse>("thread/read", { threadId, includeTurns: true });
    upsertThread(r.thread);
    setHistory(threadId, r.thread.turns);
  } catch {
    // Ephemeral or not yet persisted: the live items are all there is.
    patchThread(threadId, { historyLoaded: true });
  }
}

const userInput = (text: string): TurnStartParams["input"] => [{ type: "text", text, text_elements: [] }];

/**
 * Starts a turn. `false` when the server did not take it: the reason is then the thread's error,
 * and the text waits to be taken back (`useReturned`).
 */
export function sendTurn(threadId: string, text: string, model: string | null): Promise<boolean> {
  return startTurn(threadId, text, model);
}

/** `pendingId`: the message was meant for a turn that is over, and is on the list of its thread. */
async function startTurn(threadId: string, text: string, model: string | null, pendingId?: string): Promise<boolean> {
  const params: TurnStartParams = { threadId, input: userInput(text), model: model || null };
  if (pendingId) params.clientUserMessageId = pendingId;
  patchThread(threadId, { state: "running", turnStartedAt: Date.now() });
  // Why the last turn failed says nothing about this one.
  const { [threadId]: _dropped, ...errors } = state.errors;
  set({ errors, diffs: { ...state.diffs, [threadId]: null } });
  starting.add(threadId);
  stopped.delete(threadId);
  try {
    const r = await rpc.request<Partial<TurnStartResponse> | null>("turn/start", params);
    const turnId = r?.turn?.id;
    if (!pendingId || !turnId) return true;
    patchPending(threadId, pendingId, { turnId });
    if (ended.get(threadId) === turnId) handBack(threadId, (p) => p.id === pendingId);
    // The old turn was still there, and the server put the message into it: no start of a turn
    // will be announced.
    if (starting.has(threadId) && state.threads[threadId]?.turnId === turnId && ended.get(threadId) !== turnId) {
      starting.delete(threadId);
      sendHeld(threadId);
    }
    return true;
  } catch (e) {
    starting.delete(threadId);
    patchThread(threadId, { state: "error", turnStartedAt: null });
    set({ errors: { ...state.errors, [threadId]: String(e) } });
    if (!pendingId) giveBack(threadId, [text]);
    handBack(threadId, (p) => p.held || p.id === pendingId, false);
    return false;
  }
}

/** Threads whose turn was asked for and has not been announced: its id is not known yet. */
const starting = new Set<string>();

/** Threads whose turn the user has stopped, until they start another. */
const stopped = new Set<string>();

/** The last turn of each thread that is over. */
const ended = new Map<string, string>();

/**
 * Stops the running turn. The server wants the id of the turn it should stop and refuses any
 * other; an empty id stops a turn that is still starting.
 */
export function interrupt(threadId: string) {
  const turnId = starting.has(threadId) ? "" : (state.threads[threadId]?.turnId ?? "");
  const params: TurnInterruptParams = { threadId, turnId };
  stopped.add(threadId);
  rpc.request("turn/interrupt", params).catch(() => {});
}

// ---------------------------------------------------------------- messages for a running turn

let messages = 0;
const session = Date.now().toString(36);

function setPending(threadId: string, list: Pending[]) {
  const { [threadId]: _old, ...rest } = state.pending;
  set({ pending: list.length ? { ...rest, [threadId]: list } : rest });
}

const findPending = (threadId: string, id: string) => state.pending[threadId]?.find((p) => p.id === id);

function patchPending(threadId: string, id: string, patch: Partial<Pending>) {
  if (findPending(threadId, id)) setPending(threadId, state.pending[threadId].map((p) => (p.id === id ? { ...p, ...patch } : p)));
}

/** The agent has read a message: from here on it is an item of the transcript like any other. */
function arrived(threadId: string, item: ThreadItem) {
  if (item.type !== "userMessage" || !item.clientId || !findPending(threadId, item.clientId)) return;
  setPending(threadId, state.pending[threadId].filter((p) => p.id !== item.clientId));
}

function giveBack(threadId: string, texts: string[]) {
  const before = state.returned[threadId];
  set({ returned: { ...state.returned, [threadId]: [...(before ? [before] : []), ...texts].join("\n") } });
}

/** Takes the messages `which` names off the list and gives them back; `tell` says so in the transcript. */
function handBack(threadId: string, which: (p: Pending) => boolean, tell = true) {
  const list = state.pending[threadId] ?? NO_PENDING;
  const back = list.filter(which);
  if (!back.length) return;
  setPending(threadId, list.filter((p) => !which(p)));
  giveBack(threadId, back.map((p) => p.text));
  if (!tell) return;
  notice(threadId, back.length === 1 ? "The agent stopped before it read your message. It is back in the box." : `The agent stopped before it read your ${back.length} messages. They are back in the box.`);
}

function sendHeld(threadId: string) {
  for (const p of state.pending[threadId] ?? NO_PENDING) if (p.held) void deliver(threadId, p.id);
}

const isLive = (t: ThreadMeta | undefined) => t?.state === "running" || t?.state === "waiting";

/** The turn that runs is one that takes no messages: a compaction, a review. */
function takesNone(e: unknown): boolean {
  const info = ((e as { data?: Partial<TurnError> | null } | null)?.data ?? null)?.codexErrorInfo;
  return typeof info === "object" && info !== null && "activeTurnNotSteerable" in info;
}

/** The turn was over, or another one had begun, when the message got there. */
const tooLate = (e: unknown) => /no active turn to steer|expected active turn id/.test(String(e));

/** Hands one message of the list to the running turn, or starts a turn with it when none runs. */
async function deliver(threadId: string, id: string): Promise<void> {
  const p = findPending(threadId, id);
  if (!p) return;
  if (starting.has(threadId)) return patchPending(threadId, id, { held: true });
  if (p.held) patchPending(threadId, id, { held: false });
  const t = state.threads[threadId];
  if (!isLive(t) || !t.turnId) return void (await startTurn(threadId, p.text, p.model, id));
  const turnId = t.turnId;
  const params: TurnSteerParams = { threadId, input: userInput(p.text), expectedTurnId: turnId, clientUserMessageId: id };
  try {
    await rpc.request("turn/steer", params);
  } catch (e) {
    // Given back meanwhile, as its thread was closed.
    if (!findPending(threadId, id)) return;
    const now = state.threads[threadId];
    const same = isLive(now) && now.turnId === turnId;
    if (takesNone(e)) {
      if (same) return patchPending(threadId, id, { held: true });
    } else if (!tooLate(e)) {
      set({ errors: { ...state.errors, [threadId]: String(e) } });
      return handBack(threadId, (x) => x.id === id, false);
    }
    // A stop means that nothing more is to happen; so does a turn that failed.
    if (stopped.has(threadId) || now?.state === "error") return handBack(threadId, (x) => x.id === id);
    // The server knows of the end before the app does: a turn is started all the same.
    if (same) return void (await startTurn(threadId, p.text, p.model, id));
    return deliver(threadId, id);
  }
  patchPending(threadId, id, { turnId });
  // The turn was over by the time the server's yes was heard, and the message was not read.
  if (ended.get(threadId) === turnId) handBack(threadId, (x) => x.id === id);
}

/**
 * Sends a message into the turn that runs, whichever session is in view by then. The agent reads
 * it at its next step. A turn that is over before the message arrives is followed by one that
 * starts with it; one that is stopped or fails before the agent reads it gives it back.
 */
export function addToTurn(threadId: string, text: string, model: string | null) {
  const id = `app-${session}-${++messages}`;
  setPending(threadId, [...(state.pending[threadId] ?? NO_PENDING), { id, text, model, turnId: null, held: false }]);
  void deliver(threadId, id);
}

/** The messages nobody read, for the composer; they are its own from then on. */
export function takeReturned(threadId: string): string {
  const { [threadId]: text = "", ...returned } = state.returned;
  if (text) set({ returned });
  return text;
}

/** Whether a turn typed for this thread is taken, as far as the app can tell. */
export function takesDirectInput(t: ThreadMeta): boolean {
  // Without the server's word, an agent path marks a sub-agent that its parent owns.
  return t.directInput ?? !(t.parentId && t.path);
}

/** How a message for an agent travelled: as a turn of its own, or as mail it reads later. */
export type Delivery = "turn" | "mail";

/**
 * Sends `text` to one agent of the session. An agent that takes direct input gets a turn (or
 * has the running one steered). A sub-agent owned by its parent takes no turn from outside:
 * it gets mail, which it reads at its next step if it is working, and otherwise when its
 * parent next wakes it. Rejects with the server's reason.
 */
export async function messageAgent(threadId: string, text: string): Promise<Delivery> {
  const t = state.threads[threadId];
  if (!t) throw new Error("This agent is not part of the open session.");
  const input = userInput(text);
  if (takesDirectInput(t)) {
    if (t.state === "running" && t.turnId && !starting.has(threadId)) {
      const params: TurnSteerParams = { threadId, input, expectedTurnId: t.turnId };
      await rpc.request("turn/steer", params);
    } else {
      const params: TurnStartParams = { threadId, input, model: null };
      await rpc.request("turn/start", params);
    }
    return "turn";
  }
  if (!t.path) throw new Error("This agent has no address to send mail to.");
  const params: ThreadInjectItemsParams = {
    threadId,
    items: [{ type: "agent_message", author: "/root", recipient: t.path, content: [{ type: "input_text", text }] }],
  };
  await rpc.request("thread/inject_items", params);
  return "mail";
}

/** Asks the server to summarise the conversation so far, which frees context. */
export async function compactThread(threadId: string): Promise<void> {
  await rpc.request("thread/compact/start", { threadId });
}

// ---------------------------------------------------------------- selectors

/** Root of the tree a thread belongs to. */
export function rootOf(threads: Record<string, ThreadMeta>, id: string): string {
  let cur = id;
  for (let i = 0; i < 16; i++) {
    const parent = threads[cur]?.parentId;
    if (!parent || !threads[parent]) break;
    cur = parent;
  }
  return cur;
}

export type AgentRow = ThreadMeta & { depth: number };

const ORDER: Record<AgentState, number> = { waiting: 0, running: 1, error: 2, idle: 3, done: 3, notLoaded: 3, closed: 4 };

/** Main thread first, then its sub-agents: waiting, running, finished, closed. */
export function agentRows(threads: Record<string, ThreadMeta>, rootId: string | null): AgentRow[] {
  if (!rootId || !threads[rootId]) return [];
  const children = new Map<string, ThreadMeta[]>();
  for (const t of Object.values(threads)) {
    if (!t.parentId) continue;
    const list = children.get(t.parentId) ?? [];
    list.push(t);
    children.set(t.parentId, list);
  }
  const rows: AgentRow[] = [];
  const walk = (t: ThreadMeta, depth: number) => {
    rows.push({ ...t, depth });
    if (depth > 8) return;
    const kids = (children.get(t.id) ?? []).slice().sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.id.localeCompare(b.id));
    for (const k of kids) walk(k, depth + 1);
  };
  walk(threads[rootId], 0);
  return rows;
}

export function agentLabel(t: ThreadMeta): string {
  if (!t.parentId) return "Main";
  if (t.path) return t.path;
  if (t.nickname && t.role) return `${t.nickname} [${t.role}]`;
  return t.nickname ?? t.role ?? `agent ${t.id.slice(-6)}`;
}

export function useThreads() {
  return useSyncExternalStore(subscribe, () => state.threads);
}

export function useThread(id: string | null): ThreadMeta | null {
  return useSyncExternalStore(subscribe, () => (id ? (state.threads[id] ?? null) : null));
}

export function useItems(id: string | null): UiItem[] {
  return useSyncExternalStore(subscribe, () => (id ? (state.items[id] ?? EMPTY_ITEMS) : EMPTY_ITEMS));
}

/** True once a thread has anything in it. Unlike `useItems`, no new render for each word that arrives. */
export function useHasItems(id: string | null): boolean {
  return useSyncExternalStore(subscribe, () => !!id && !!state.items[id]?.length);
}

/** Every thread's items, for views that span the session (the Tasks pane). */
export function useAllItems(): Record<string, UiItem[]> {
  return useSyncExternalStore(subscribe, () => state.items);
}

export function usePlan(id: string | null): Plan | null {
  return useSyncExternalStore(subscribe, () => (id ? (state.plans[id] ?? null) : null));
}

export function useDiff(id: string | null): string | null {
  return useSyncExternalStore(subscribe, () => (id ? (state.diffs[id] ?? null) : null));
}

export function useUsage(id: string | null): Usage | null {
  return useSyncExternalStore(subscribe, () => (id ? (state.usage[id] ?? null) : null));
}

export function useError(id: string | null): string {
  return useSyncExternalStore(subscribe, () => (id ? (state.errors[id] ?? "") : ""));
}

/** Why the running turn is trying its last request again; empty when it is not. */
export function useRetry(id: string | null): string {
  return useSyncExternalStore(subscribe, () => (id ? (state.retries[id] ?? "") : ""));
}

export function useNotices(): Notice[] {
  return useSyncExternalStore(subscribe, () => state.notices);
}

/** Messages sent into the running turn that the agent has not read yet. */
export function usePending(id: string | null): Pending[] {
  return useSyncExternalStore(subscribe, () => (id ? (state.pending[id] ?? NO_PENDING) : NO_PENDING));
}

/** Text of messages nobody read, until `takeReturned` takes it. */
export function useReturned(id: string | null): string {
  return useSyncExternalStore(subscribe, () => (id ? (state.returned[id] ?? "") : ""));
}

export function useAgentRows(rootId: string | null): AgentRow[] {
  const threads = useThreads();
  return useMemo(() => agentRows(threads, rootId), [threads, rootId]);
}

/**
 * Approvals raised by any thread of the tree rooted at `rootId`, and those of a thread the app
 * has not been told about. Such a request belongs to no session it can name, and the turn that
 * raised it waits for an answer: it is shown in the open session rather than nowhere.
 */
export function useApprovals(rootId: string | null): Approval[] {
  const approvals = useSyncExternalStore(subscribe, () => state.approvals);
  const threads = useThreads();
  return useMemo(
    () => approvals.filter((a) => rootId != null && (rootOf(threads, a.threadId) === rootId || !threads[a.threadId])),
    [approvals, threads, rootId],
  );
}
