// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "./dom";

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
// Only the live states of the store matter to the list; each test says what they are.
vi.mock("../src/lib/store", async (original) => ({ ...(await original<typeof import("../src/lib/store")>()), useThreads: vi.fn() }));

import { Sessions } from "../src/components/Sessions";
import { rpc } from "../src/lib/rpc";
import { useThreads, type AgentState, type ThreadMeta } from "../src/lib/store";
import type { Thread } from "../src/protocol/v2/Thread";
import type { ThreadListResponse } from "../src/protocol/v2/ThreadListResponse";

type Props = ComponentProps<typeof Sessions>;

const CHAT_DIR = "/home/me/.hcodex/chat";
const NOW = "2026-12-10T08:00:00Z"; // 15:00 on the 10th in the test time zone (UTC+7)
const seconds = (iso: string) => Date.parse(iso) / 1000;
const minutesAgo = (m: number) => seconds(NOW) - m * 60;

function thread(id: string, over: Partial<Thread> = {}): Thread {
  return {
    id,
    sessionId: id,
    forkedFromId: null,
    parentThreadId: null,
    preview: `first message of ${id}`,
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "legacy",
    modelProvider: "hibox",
    model: "claude-opus-4",
    reasoningEffort: null,
    createdAt: minutesAgo(600),
    updatedAt: minutesAgo(5),
    recencyAt: null,
    status: { type: "notLoaded" },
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

const page = (data: Thread[], nextCursor: string | null = null): ThreadListResponse => ({ data, nextCursor, backwardsCursor: null });

/** A `thread/list` answer the test settles when it wants to. */
function deferred() {
  let resolve!: (r: ThreadListResponse) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<ThreadListResponse>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const request = vi.mocked(rpc.request);
/** Params of every `thread/list` sent so far. */
const listCalls = () => request.mock.calls.filter(([method]) => method === "thread/list").map(([, params]) => params as Record<string, unknown>);
const lastList = () => listCalls()[listCalls().length - 1] as Record<string, unknown> | undefined;

/** Lets the debounce timer fire and the answer settle. */
const tick = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const live = (states: Record<string, AgentState>) =>
  vi.mocked(useThreads).mockReturnValue(Object.fromEntries(Object.entries(states).map(([id, state]) => [id, { id, state } as ThreadMeta])));

function setup(over: Partial<Props> = {}) {
  const props: Props = {
    kind: "code",
    cwd: "/work/app",
    chatDir: CHAT_DIR,
    activeRootId: null,
    refreshKey: 0,
    onOpen: vi.fn(),
    onWorkspace: vi.fn(),
    ...over,
  };
  const view = render(<Sessions {...props} />);
  return { props, view, rerender: (next: Partial<Props>) => view.rerender(<Sessions {...props} {...next} />) };
}

/** Renders and waits for the first answer. */
async function loaded(over: Partial<Props> = {}) {
  const s = setup(over);
  await tick();
  return s;
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>(".session-row"));
const rowTitles = () => rows().map((r) => r.querySelector(".session-title")?.textContent);
const row = (title: string) => {
  const found = rows().find((r) => r.querySelector(".session-title")?.textContent === title);
  if (!found) throw new Error(`no session "${title}"`);
  return found;
};
const workspaces = () => Array.from(document.querySelectorAll<HTMLElement>(".workspace-row"));
const workspace = (name: string) => {
  const found = workspaces().find((w) => w.querySelector(".workspace-name")?.textContent === name);
  if (!found) throw new Error(`no workspace "${name}"`);
  return found;
};
const searchButton = () => screen.getByRole("button", { name: "Search sessions" });
const addButton = () => screen.getByRole("button", { name: "Open another folder" });
const folderInput = () => document.querySelector<HTMLInputElement>("input.add-folder");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  request.mockResolvedValue(page([]));
  live({});
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Sessions: what is asked of the server", () => {
  it("asks for the newest sessions of every folder and every provider in a code session", async () => {
    await loaded({ kind: "code" });
    expect(listCalls()).toEqual([{ limit: 60, sortKey: "recency_at", cursor: null, searchTerm: null, modelProviders: [], cwd: null }]);
  });

  it("asks only for the sessions of the chat folder in a chat session", async () => {
    await loaded({ kind: "chat" });
    expect(listCalls()).toEqual([{ limit: 60, sortKey: "recency_at", cursor: null, searchTerm: null, modelProviders: [], cwd: CHAT_DIR }]);
  });

  it("asks once on mount, not once per render", async () => {
    const { rerender } = await loaded();
    rerender({ activeRootId: "t1" });
    rerender({ cwd: "/work/other" });
    await tick();
    expect(listCalls()).toHaveLength(1);
  });

  it("asks again from the start when the app bumps the refresh key", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "Old title" })]));
    const { rerender } = await loaded({ refreshKey: 1 });
    expect(rowTitles()).toEqual(["Old title"]);

    request.mockResolvedValueOnce(page([thread("a", { name: "New title" }), thread("b", { name: "Second" })]));
    rerender({ refreshKey: 2 });
    await tick();
    expect(listCalls()).toHaveLength(2);
    expect(lastList()?.cursor).toBeNull();
    expect(rowTitles()).toEqual(["New title", "Second"]);
  });

  it("asks again, for the chat folder, when the mode changes to chat", async () => {
    const { rerender } = await loaded({ kind: "code" });
    rerender({ kind: "chat" });
    await tick();
    expect(listCalls()).toHaveLength(2);
    expect(lastList()?.cwd).toBe(CHAT_DIR);
  });

  it("asks again when the chat folder becomes known", async () => {
    const { rerender } = await loaded({ kind: "chat", chatDir: "" });
    expect(lastList()?.cwd).toBe("");
    rerender({ kind: "chat", chatDir: CHAT_DIR });
    await tick();
    expect(lastList()?.cwd).toBe(CHAT_DIR);
  });
});

describe("Sessions: heading", () => {
  it("is Workspaces, with search and open-folder buttons, in a code session", async () => {
    await loaded({ kind: "code" });
    expect(document.querySelector(".side-heading .grow")?.textContent).toBe("Workspaces");
    expect(searchButton().getAttribute("title")).toBe("Search sessions");
    expect(addButton().getAttribute("title")).toBe("Open another folder");
  });

  it("is History, with search only, in a chat session: a chat has no folder to open", async () => {
    await loaded({ kind: "chat" });
    expect(document.querySelector(".side-heading .grow")?.textContent).toBe("History");
    expect(searchButton()).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Open another folder" })).toBeNull();
  });
});

describe("Sessions: code sessions, by workspace", () => {
  it("groups sessions under their folder, shown by its last part with the full path as tooltip", async () => {
    request.mockResolvedValueOnce(
      page([
        thread("a", { name: "Fix login", cwd: "/work/app" }),
        thread("b", { name: "Add tests", cwd: "/work/site" }),
        thread("c", { name: "Bump deps", cwd: "/work/app" }),
      ]),
    );
    await loaded({ cwd: "/work/app" });
    const groups = Array.from(document.querySelectorAll(".session-group")).map((g) => [
      g.querySelector(".workspace-name")?.textContent,
      Array.from(g.querySelectorAll(".session-title")).map((t) => t.textContent),
    ]);
    expect(groups).toEqual([
      ["app", ["Fix login", "Bump deps"]],
      ["site", ["Add tests"]],
    ]);
    expect(workspace("app").getAttribute("title")).toBe("/work/app");
    expect(workspace("site").getAttribute("title")).toBe("/work/site");
  });

  it("lists the current workspace first, whatever the order of the sessions", async () => {
    request.mockResolvedValueOnce(page([thread("a", { cwd: "/work/site" }), thread("b", { cwd: "/work/zeta" }), thread("c", { cwd: "/work/app" })]));
    await loaded({ cwd: "/work/app" });
    expect(workspaces().map((w) => w.querySelector(".workspace-name")?.textContent)).toEqual(["app", "site", "zeta"]);
  });

  it("marks the current workspace, and only it", async () => {
    request.mockResolvedValueOnce(page([thread("a", { cwd: "/work/site" })]));
    await loaded({ cwd: "/work/app" });
    expect(workspace("app").classList.contains("current")).toBe(true);
    expect(workspace("site").classList.contains("current")).toBe(false);
  });

  it("shows the current workspace even with no session in it yet", async () => {
    await loaded({ cwd: "/work/brand-new" });
    expect(workspaces()).toHaveLength(1);
    const group = document.querySelector(".session-group")!;
    expect(group.querySelector(".workspace-name")?.textContent).toBe("brand-new");
    expect(group.querySelector(".session-empty")?.textContent).toBe("No sessions yet");
    expect(group.querySelector(".workspace-count")).toBeNull();
  });

  it("counts the sessions of a workspace beside its name", async () => {
    request.mockResolvedValueOnce(page([thread("a"), thread("b"), thread("c", { cwd: "/work/site" })]));
    await loaded({ cwd: "/work/app" });
    expect(workspace("app").querySelector(".workspace-count")?.textContent).toBe("2");
    expect(workspace("site").querySelector(".workspace-count")?.textContent).toBe("1");
  });

  it("names a Windows folder by its last part too", async () => {
    request.mockResolvedValueOnce(page([thread("a", { cwd: "C:\\Users\\Người Dùng\\Dự án\\hcodex" })]));
    await loaded({ cwd: "F:\\PROJECT GIT\\codex" });
    expect(workspaces().map((w) => w.querySelector(".workspace-name")?.textContent)).toEqual(["codex", "hcodex"]);
    expect(workspace("hcodex").getAttribute("title")).toBe("C:\\Users\\Người Dùng\\Dự án\\hcodex");
  });

  it("names a folder that has no last part by its whole path", async () => {
    request.mockResolvedValueOnce(page([thread("a", { cwd: "/" })]));
    await loaded({ cwd: "/work/app" });
    expect(workspaces().map((w) => w.querySelector(".workspace-name")?.textContent)).toEqual(["app", "/"]);
  });

  it("leaves the sessions of the chat folder out: they are chat history, not a workspace", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "A chat", cwd: CHAT_DIR }), thread("b", { name: "Code work", cwd: "/work/app" })]));
    await loaded({ cwd: "/work/app" });
    expect(rowTitles()).toEqual(["Code work"]);
    expect(workspaces()).toHaveLength(1);
  });

  it("leaves them out on Windows too, where the server writes the chat folder its own way", async () => {
    // The app joins with a forward slash; the server records the folder with backslashes.
    const chatDir = "C:\\Users\\Some User\\.hcodex/chat";
    request.mockResolvedValueOnce(page([thread("a", { name: "A chat", cwd: "C:\\Users\\Some User\\.hcodex\\chat" }), thread("b", { name: "Code work", cwd: "F:\\proj\\app" })]));
    await loaded({ cwd: "F:\\proj\\app", chatDir });
    expect(rowTitles()).toEqual(["Code work"]);
    expect(workspaces().map((w) => w.querySelector(".workspace-name")?.textContent)).toEqual(["app"]);
  });

  it("keeps one workspace for a folder that is spelled two ways", async () => {
    // Typed into "Open another folder" one way, recorded by the server another.
    request.mockResolvedValueOnce(page([thread("a", { name: "First", cwd: "F:\\Proj\\App" }), thread("b", { name: "Second", cwd: "f:/proj/app/" })]));
    await loaded({ cwd: "F:/proj/app" });
    expect(workspaces()).toHaveLength(1);
    expect(workspace("app").getAttribute("title")).toBe("F:/proj/app");
    expect(workspace("app").classList.contains("current")).toBe(true);
    expect(workspace("app").querySelector(".workspace-count")?.textContent).toBe("2");
    expect(rowTitles()).toEqual(["First", "Second"]);
  });

  it("keeps two workspaces for folders that differ only by case where the host tells them apart", async () => {
    request.mockResolvedValueOnce(page([thread("a", { cwd: "/work/App" })]));
    await loaded({ cwd: "/work/app" });
    expect(workspaces().map((w) => w.getAttribute("title"))).toEqual(["/work/app", "/work/App"]);
    expect(workspaces().map((w) => w.classList.contains("current"))).toEqual([true, false]);
  });

  it("shows no workspace before the app knows its folder", async () => {
    await loaded({ cwd: "" });
    expect(workspaces()).toHaveLength(0);
    expect(document.querySelector(".tree-scroll")?.textContent).toBe("No sessions yet.");
  });

  it("makes a folder the workspace when its row is clicked", async () => {
    request.mockResolvedValueOnce(page([thread("a", { cwd: "/work/site" })]));
    const { props } = await loaded({ cwd: "/work/app" });
    fireEvent.click(workspace("site"));
    expect(props.onWorkspace).toHaveBeenCalledTimes(1);
    expect(props.onWorkspace).toHaveBeenCalledWith("/work/site");
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it("reports a click on the current workspace too", async () => {
    const { props } = await loaded({ cwd: "/work/app" });
    fireEvent.click(workspace("app"));
    expect(props.onWorkspace).toHaveBeenCalledWith("/work/app");
  });
});

describe("Sessions: folding a workspace", () => {
  const caret = (name: string) => workspace(name).querySelector<HTMLElement>(".caret")!;

  beforeEach(() => {
    request.mockResolvedValueOnce(page([thread("a", { name: "In app" }), thread("b", { name: "In site", cwd: "/work/site" })]));
  });

  it("starts with every workspace open", async () => {
    await loaded();
    expect(caret("app").classList.contains("open")).toBe(true);
    expect(caret("site").classList.contains("open")).toBe(true);
    expect(rowTitles()).toEqual(["In app", "In site"]);
  });

  it("hides the sessions of the workspace whose caret is clicked, and keeps its count", async () => {
    await loaded();
    fireEvent.click(caret("app"));
    expect(rowTitles()).toEqual(["In site"]);
    expect(caret("app").classList.contains("open")).toBe(false);
    expect(caret("site").classList.contains("open")).toBe(true);
    expect(workspace("app").querySelector(".workspace-count")?.textContent).toBe("1");
  });

  it("does not switch workspace on a caret click", async () => {
    const { props } = await loaded();
    fireEvent.click(caret("site"));
    expect(props.onWorkspace).not.toHaveBeenCalled();
  });

  it("opens it again on a second click", async () => {
    await loaded();
    fireEvent.click(caret("app"));
    fireEvent.click(caret("app"));
    expect(rowTitles()).toEqual(["In app", "In site"]);
    expect(caret("app").classList.contains("open")).toBe(true);
  });

  it("hides the No sessions yet line of a folded empty workspace", async () => {
    request.mockReset();
    request.mockResolvedValue(page([]));
    await loaded({ cwd: "/work/empty" });
    expect(document.querySelector(".session-empty")).not.toBeNull();
    fireEvent.click(caret("empty"));
    expect(document.querySelector(".session-empty")).toBeNull();
  });

  it("stays folded when the list is fetched again", async () => {
    const { rerender } = await loaded();
    fireEvent.click(caret("app"));
    request.mockResolvedValueOnce(page([thread("a", { name: "In app" }), thread("c", { name: "New in app" })]));
    rerender({ refreshKey: 1 });
    await tick();
    expect(rowTitles()).toEqual([]);
    expect(workspace("app").querySelector(".workspace-count")?.textContent).toBe("2");
  });
});

describe("Sessions: chat history, by day", () => {
  it("groups chats under Today, Yesterday, Previous 7 days and Older", async () => {
    request.mockResolvedValueOnce(
      page([
        thread("a", { name: "This morning", cwd: CHAT_DIR, updatedAt: seconds("2026-12-10T02:00:00Z") }),
        thread("b", { name: "Just after midnight", cwd: CHAT_DIR, updatedAt: seconds("2026-12-09T17:00:00Z") }),
        thread("c", { name: "Last night", cwd: CHAT_DIR, updatedAt: seconds("2026-12-09T16:59:59Z") }),
        thread("d", { name: "Last week", cwd: CHAT_DIR, updatedAt: seconds("2026-12-04T10:00:00Z") }),
        thread("e", { name: "Last month", cwd: CHAT_DIR, updatedAt: seconds("2026-11-01T10:00:00Z") }),
      ]),
    );
    await loaded({ kind: "chat" });
    const groups = Array.from(document.querySelectorAll(".session-group.flat")).map((g) => [
      g.querySelector(".session-day")?.textContent,
      Array.from(g.querySelectorAll(".session-title")).map((t) => t.textContent),
    ]);
    expect(groups).toEqual([
      ["Today", ["This morning", "Just after midnight"]],
      ["Yesterday", ["Last night"]],
      ["Previous 7 days", ["Last week"]],
      ["Older", ["Last month"]],
    ]);
  });

  it("puts a chat under the day it was last used, however old it is", async () => {
    const start = seconds("2026-11-01T10:00:00Z");
    request.mockResolvedValueOnce(page([thread("e", { cwd: CHAT_DIR, createdAt: start, updatedAt: start, recencyAt: seconds("2026-12-10T02:00:00Z") })]));
    await loaded({ kind: "chat" });
    expect(Array.from(document.querySelectorAll(".session-day")).map((d) => d.textContent)).toEqual(["Today"]);
  });

  it("shows only the days that have chats", async () => {
    request.mockResolvedValueOnce(page([thread("e", { cwd: CHAT_DIR, updatedAt: seconds("2026-11-01T10:00:00Z") })]));
    await loaded({ kind: "chat" });
    expect(Array.from(document.querySelectorAll(".session-day")).map((d) => d.textContent)).toEqual(["Older"]);
  });

  it("has no workspace rows, nor a row for the current workspace", async () => {
    request.mockResolvedValueOnce(page([thread("a", { cwd: CHAT_DIR })]));
    await loaded({ kind: "chat", cwd: "/work/app" });
    expect(workspaces()).toHaveLength(0);
    expect(document.querySelector(".session-empty")).toBeNull();
  });

  it("says there are no chats yet when the history is empty", async () => {
    await loaded({ kind: "chat" });
    expect(document.querySelector(".tree-scroll")?.textContent).toBe("No chats yet.");
  });

  it("does not say the history is empty while it is still being fetched", async () => {
    const pending = deferred();
    request.mockReturnValueOnce(pending.promise);
    setup({ kind: "chat" });
    await tick();
    expect(screen.queryByText("No chats yet.")).toBeNull();
    pending.resolve(page([]));
    await tick();
    expect(screen.getByText("No chats yet.")).not.toBeNull();
  });
});

describe("Sessions: a session's row", () => {
  it("is titled by the session's name", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "Sửa lỗi đăng nhập", preview: "please fix the login" })]));
    await loaded();
    expect(rowTitles()).toEqual(["Sửa lỗi đăng nhập"]);
    expect(row("Sửa lỗi đăng nhập").querySelector(".session-title")?.classList.contains("blank")).toBe(false);
  });

  it("is titled by the first line of the first message when the session has no name", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: null, preview: "  \n  Viết unit test cho toàn bộ source   \nvà chạy thử\n" })]));
    await loaded();
    expect(rowTitles()).toEqual(["Viết unit test cho toàn bộ source"]);
  });

  it("keeps only the first line of a name of several lines", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "Line one  \nLine two" })]));
    await loaded();
    expect(rowTitles()).toEqual(["Line one"]);
  });

  it("is Untitled, and marked blank, when it has neither a name nor a message", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: null, preview: "" })]));
    await loaded();
    expect(rowTitles()).toEqual(["Untitled"]);
    expect(rows()[0].querySelector(".session-title")?.classList.contains("blank")).toBe(true);
  });

  it("shows a long title whole, leaving the cut to CSS", async () => {
    const long = "Một tiêu đề rất dài ".repeat(30).trim();
    request.mockResolvedValueOnce(page([thread("a", { name: long })]));
    await loaded();
    expect(rowTitles()).toEqual([long]);
  });

  it("tells the title, the provider with the model, and the folder in its tooltip", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "Fix login", modelProvider: "openrouter", model: "gpt-5", cwd: "/work/app" })]));
    await loaded();
    expect(row("Fix login").getAttribute("title")).toBe("Fix login\nopenrouter · gpt-5\n/work/app");
  });

  it("puts ? for a model the server does not know, and Untitled for a blank title, in the tooltip", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: null, preview: "", model: null })]));
    await loaded();
    expect(rows()[0].getAttribute("title")).toBe("Untitled\nhibox · ?\n/work/app");
  });

  it.each([
    [0, "now"],
    [5, "5m"],
    [59, "59m"],
    [60, "1h"],
    [3 * 24 * 60, "3d"],
  ])("shows how long ago it was updated: %i minutes ago reads %s", async (minutes, text) => {
    request.mockResolvedValueOnce(page([thread("a", { name: "T", updatedAt: minutesAgo(minutes) })]));
    await loaded();
    expect(row("T").querySelector(".session-age")?.textContent).toBe(text);
    expect(row("T").querySelector(".dot")).toBeNull();
  });

  it("counts from the last turn, not from the start, which is all `updatedAt` says", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "T", updatedAt: minutesAgo(600), recencyAt: minutesAgo(2) })]));
    await loaded();
    expect(row("T").querySelector(".session-age")?.textContent).toBe("2m");
  });

  it("shows a live dot instead of the age while its turn runs", async () => {
    live({ a: "running" });
    request.mockResolvedValueOnce(page([thread("a", { name: "Busy" }), thread("b", { name: "Quiet" })]));
    await loaded();
    expect(row("Busy").querySelector(".dot.status-running")).not.toBeNull();
    expect(row("Busy").querySelector(".session-age")).toBeNull();
    expect(row("Quiet").querySelector(".dot")).toBeNull();
    expect(row("Quiet").querySelector(".session-age")?.textContent).toBe("5m");
  });

  it("sets a session that waits for the user apart from one that runs, by its dot and its tooltip", async () => {
    live({ a: "waiting", b: "running" });
    request.mockResolvedValueOnce(page([thread("a", { name: "Asks" }), thread("b", { name: "Busy" })]));
    await loaded();
    expect(row("Asks").querySelector(".dot.status-waiting")).not.toBeNull();
    expect(row("Asks").querySelector(".status-running, .session-age")).toBeNull();
    expect(row("Asks").getAttribute("title")!.split("\n")[1]).toBe("Waiting for your answer");
    expect(row("Busy").querySelector(".status-waiting")).toBeNull();
    expect(row("Busy").getAttribute("title")).not.toContain("Waiting");
  });

  it.each([
    ["finished", "status-ready", "Finished, not opened yet"],
    ["failed", "status-error", "Failed, not opened yet"],
  ] as const)("marks a session that %s while nobody looked, in place of its age", async (unread, dot, words) => {
    vi.mocked(useThreads).mockReturnValue({ a: { id: "a", state: "idle", unread } as ThreadMeta, b: { id: "b", state: "running", unread } as ThreadMeta });
    request.mockResolvedValueOnce(page([thread("a", { name: "Over" }), thread("b", { name: "Busy" })]));
    await loaded();
    expect(row("Over").querySelector(`.dot.${dot}`)).not.toBeNull();
    expect(row("Over").querySelector(".session-age")).toBeNull();
    expect(row("Over").getAttribute("title")!.split("\n")[1]).toBe(words);
    // What a session does now comes before what it did.
    expect(row("Busy").querySelector(`.${dot}`)).toBeNull();
    expect(row("Busy").querySelector(".status-running")).not.toBeNull();
    expect(row("Busy").getAttribute("title")).not.toContain("not opened");
  });

  it.each(["idle", "done", "error", "closed", "notLoaded"] as const)("shows the age of a session the store holds as %s", async (state) => {
    live({ a: state });
    request.mockResolvedValueOnce(page([thread("a", { name: "T" })]));
    await loaded();
    expect(row("T").querySelector(".dot")).toBeNull();
    expect(row("T").querySelector(".session-age")?.textContent).toBe("5m");
  });

  it("marks the open session, and only it", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "One" }), thread("b", { name: "Two" })]));
    const { rerender } = await loaded({ activeRootId: "b" });
    expect(row("One").classList.contains("selected")).toBe(false);
    expect(row("Two").classList.contains("selected")).toBe(true);
    rerender({ activeRootId: null });
    expect(document.querySelectorAll(".session-row.selected")).toHaveLength(0);
  });

  it("opens the session on click, handing over the whole thread", async () => {
    const one = thread("a", { name: "One" });
    const two = thread("b", { name: "Two", cwd: "/work/site" });
    request.mockResolvedValueOnce(page([one, two]));
    const { props } = await loaded();
    fireEvent.click(row("Two"));
    expect(props.onOpen).toHaveBeenCalledTimes(1);
    expect(props.onOpen).toHaveBeenCalledWith(two);
    // Opening a session is not a click on its workspace.
    expect(props.onWorkspace).not.toHaveBeenCalled();
  });

  it("opens a chat on click", async () => {
    const chat = thread("a", { name: "A chat", cwd: CHAT_DIR });
    request.mockResolvedValueOnce(page([chat]));
    const { props } = await loaded({ kind: "chat" });
    fireEvent.click(row("A chat"));
    expect(props.onOpen).toHaveBeenCalledWith(chat);
  });
});

describe("Sessions: search", () => {
  const field = (placeholder = "Search sessions") => screen.getByPlaceholderText<HTMLInputElement>(placeholder);
  const type = (text: string, placeholder?: string) => fireEvent.change(field(placeholder), { target: { value: text } });

  it("has no search field until the search button is clicked", async () => {
    await loaded();
    expect(document.querySelector(".search")).toBeNull();
    expect(searchButton().classList.contains("on")).toBe(false);
  });

  it("opens a focused field, named after what it searches", async () => {
    const { view } = await loaded({ kind: "code" });
    fireEvent.click(searchButton());
    expect(document.activeElement).toBe(field("Search sessions"));
    expect(searchButton().classList.contains("on")).toBe(true);
    view.unmount();

    await loaded({ kind: "chat" });
    fireEvent.click(searchButton());
    expect(field("Search chats")).not.toBeNull();
  });

  it("does not ask the server again just for opening the field", async () => {
    await loaded();
    fireEvent.click(searchButton());
    await tick(1000);
    expect(listCalls()).toHaveLength(1);
  });

  it("asks for the typed text a quarter of a second after the last key", async () => {
    await loaded();
    fireEvent.click(searchButton());
    type("login");
    await tick(249);
    expect(listCalls()).toHaveLength(1);
    await tick(1);
    expect(listCalls()).toHaveLength(2);
    expect(lastList()).toEqual({ limit: 60, sortKey: "recency_at", cursor: null, searchTerm: "login", modelProviders: [], cwd: null });
  });

  it("asks once for the final text when keys follow each other quickly", async () => {
    await loaded();
    fireEvent.click(searchButton());
    type("l");
    await tick(100);
    type("lo");
    await tick(100);
    type("log");
    await tick(250);
    expect(listCalls().map((c) => c.searchTerm)).toEqual([null, "log"]);
  });

  it("shows what the search found in place of the full list", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "Fix login" }), thread("b", { name: "Add tests" })]));
    await loaded();
    fireEvent.click(searchButton());
    request.mockResolvedValueOnce(page([thread("a", { name: "Fix login" })]));
    type("login");
    await tick(250);
    expect(rowTitles()).toEqual(["Fix login"]);
  });

  it("sends the text without the spaces around it, and keeps them in the field", async () => {
    await loaded();
    fireEvent.click(searchButton());
    type("  đăng nhập  ");
    await tick(250);
    expect(lastList()?.searchTerm).toBe("đăng nhập");
    expect(field().value).toBe("  đăng nhập  ");
  });

  it("asks for everything when the field holds only spaces", async () => {
    await loaded();
    fireEvent.click(searchButton());
    type("   ");
    await tick(250);
    expect(lastList()?.searchTerm).toBeNull();
  });

  it("searches the chat folder only, in a chat session", async () => {
    await loaded({ kind: "chat" });
    fireEvent.click(searchButton());
    type("recipe", "Search chats");
    await tick(250);
    expect(lastList()).toEqual({ limit: 60, sortKey: "recency_at", cursor: null, searchTerm: "recipe", modelProviders: [], cwd: CHAT_DIR });
  });

  it("closes on Escape and asks for the full list again, at once", async () => {
    await loaded();
    fireEvent.click(searchButton());
    type("login");
    await tick(250);
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(document.querySelector(".search")).toBeNull();
    expect(searchButton().classList.contains("on")).toBe(false);
    await tick(0);
    expect(listCalls()).toHaveLength(3);
    expect(lastList()?.searchTerm).toBeNull();
  });

  it("closes on a second click of the search button, clearing the search", async () => {
    await loaded();
    fireEvent.click(searchButton());
    type("login");
    await tick(250);
    fireEvent.click(searchButton());
    await tick(0);
    expect(document.querySelector(".search")).toBeNull();
    expect(lastList()?.searchTerm).toBeNull();
    // Opened again, the field is empty.
    fireEvent.click(searchButton());
    expect(field().value).toBe("");
  });

  it("never sends a search that was closed before the quarter second was over", async () => {
    await loaded();
    fireEvent.click(searchButton());
    type("login");
    await tick(100);
    fireEvent.keyDown(field(), { key: "Escape" });
    await tick(1000);
    // The full list is asked for again; the typed text never left.
    expect(listCalls().map((c) => c.searchTerm)).toEqual([null, null]);
  });

  it("leaves other keys alone", async () => {
    await loaded();
    fireEvent.click(searchButton());
    fireEvent.keyDown(field(), { key: "Enter" });
    fireEvent.keyDown(field(), { key: "a" });
    expect(document.querySelector(".search")).not.toBeNull();
  });

  it("says there are no sessions when the search finds none and the app has no folder", async () => {
    await loaded({ cwd: "" });
    fireEvent.click(searchButton());
    type("nothing like this");
    await tick(250);
    expect(screen.getByText("No sessions yet.")).not.toBeNull();
  });
});

describe("Sessions: opening another folder", () => {
  it("has no path field until the + button is clicked", async () => {
    await loaded();
    expect(folderInput()).toBeNull();
    expect(addButton().classList.contains("on")).toBe(false);
  });

  it("opens a focused path field that suggests the current folder", async () => {
    await loaded({ cwd: "/work/app" });
    fireEvent.click(addButton());
    expect(document.activeElement).toBe(folderInput());
    expect(folderInput()?.getAttribute("placeholder")).toBe("/work/app");
    expect(folderInput()?.getAttribute("title")).toBe("Folder path, Enter to open");
    expect(addButton().classList.contains("on")).toBe(true);
  });

  it("suggests the shape of a path when there is no current folder", async () => {
    await loaded({ cwd: "" });
    fireEvent.click(addButton());
    expect(folderInput()?.getAttribute("placeholder")).toBe("/path/to/folder");
  });

  it("opens the typed folder on Enter, without the spaces around it, and closes the field", async () => {
    const { props } = await loaded();
    fireEvent.click(addButton());
    fireEvent.change(folderInput()!, { target: { value: "  C:\\Users\\Người Dùng\\Dự án mới  " } });
    fireEvent.keyDown(folderInput()!, { key: "Enter" });
    expect(props.onWorkspace).toHaveBeenCalledTimes(1);
    expect(props.onWorkspace).toHaveBeenCalledWith("C:\\Users\\Người Dùng\\Dự án mới");
    expect(folderInput()).toBeNull();
  });

  it("starts empty the next time, after a folder was opened", async () => {
    await loaded();
    fireEvent.click(addButton());
    fireEvent.change(folderInput()!, { target: { value: "/work/site" } });
    fireEvent.keyDown(folderInput()!, { key: "Enter" });
    fireEvent.click(addButton());
    expect(folderInput()?.value).toBe("");
  });

  it("opens nothing on Enter in an empty or blank field, and closes it", async () => {
    const { props } = await loaded();
    fireEvent.click(addButton());
    fireEvent.keyDown(folderInput()!, { key: "Enter" });
    expect(folderInput()).toBeNull();

    fireEvent.click(addButton());
    fireEvent.change(folderInput()!, { target: { value: "    " } });
    fireEvent.keyDown(folderInput()!, { key: "Enter" });
    expect(folderInput()).toBeNull();
    expect(props.onWorkspace).not.toHaveBeenCalled();
  });

  it("closes on Escape without opening anything", async () => {
    const { props } = await loaded();
    fireEvent.click(addButton());
    fireEvent.change(folderInput()!, { target: { value: "/work/site" } });
    fireEvent.keyDown(folderInput()!, { key: "Escape" });
    expect(folderInput()).toBeNull();
    expect(props.onWorkspace).not.toHaveBeenCalled();
  });

  it("closes on a second click of the + button without opening anything", async () => {
    const { props } = await loaded();
    fireEvent.click(addButton());
    fireEvent.change(folderInput()!, { target: { value: "/work/site" } });
    fireEvent.click(addButton());
    expect(folderInput()).toBeNull();
    expect(props.onWorkspace).not.toHaveBeenCalled();
  });

  it("does not ask the server for anything", async () => {
    await loaded();
    fireEvent.click(addButton());
    fireEvent.change(folderInput()!, { target: { value: "/work/site" } });
    fireEvent.keyDown(folderInput()!, { key: "Enter" });
    await tick(1000);
    expect(listCalls()).toHaveLength(1);
  });

  it("is gone in a chat session, even if it was open", async () => {
    const { rerender } = await loaded({ kind: "code" });
    fireEvent.click(addButton());
    rerender({ kind: "chat" });
    expect(folderInput()).toBeNull();
  });

  it("can be open together with the search field", async () => {
    await loaded();
    fireEvent.click(searchButton());
    fireEvent.click(addButton());
    expect(document.querySelector(".search input")).not.toBeNull();
    expect(folderInput()).not.toBeNull();
  });
});

describe("Sessions: more than one page", () => {
  const more = () => screen.queryByRole<HTMLButtonElement>("button", { name: /load more|loading…/ });

  it("offers no load more when the server has no further page", async () => {
    request.mockResolvedValueOnce(page([thread("a")], null));
    await loaded();
    expect(more()).toBeNull();
  });

  it("offers load more when the server has a further page", async () => {
    request.mockResolvedValueOnce(page([thread("a")], "cursor-1"));
    await loaded();
    expect(more()?.textContent).toBe("load more");
    expect(more()?.disabled).toBe(false);
  });

  it("asks for the next page from the cursor, and adds it under the first", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "First" })], "cursor-1"));
    await loaded();
    request.mockResolvedValueOnce(page([thread("b", { name: "Second" })], "cursor-2"));
    fireEvent.click(more()!);
    await tick();
    expect(lastList()).toEqual({ limit: 60, sortKey: "recency_at", cursor: "cursor-1", searchTerm: null, modelProviders: [], cwd: null });
    expect(rowTitles()).toEqual(["First", "Second"]);
    expect(workspace("app").querySelector(".workspace-count")?.textContent).toBe("2");

    request.mockResolvedValueOnce(page([thread("c", { name: "Third" })], null));
    fireEvent.click(more()!);
    await tick();
    expect(lastList()?.cursor).toBe("cursor-2");
    expect(rowTitles()).toEqual(["First", "Second", "Third"]);
    expect(more()).toBeNull();
  });

  it("keeps the search text when asking for the next page of a search", async () => {
    await loaded();
    fireEvent.click(searchButton());
    request.mockResolvedValueOnce(page([thread("a")], "cursor-1"));
    fireEvent.change(screen.getByPlaceholderText("Search sessions"), { target: { value: "login" } });
    await tick(250);
    fireEvent.click(more()!);
    await tick();
    expect(lastList()).toMatchObject({ cursor: "cursor-1", searchTerm: "login" });
  });

  it("is disabled and says loading while the next page is on its way", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "First" })], "cursor-1"));
    await loaded();
    const pending = deferred();
    request.mockReturnValueOnce(pending.promise);
    fireEvent.click(more()!);
    await tick();
    expect(more()?.textContent).toBe("loading…");
    expect(more()?.disabled).toBe(true);
    // The first page stays while the second is fetched.
    expect(rowTitles()).toEqual(["First"]);

    pending.resolve(page([thread("b", { name: "Second" })], null));
    await tick();
    expect(rowTitles()).toEqual(["First", "Second"]);
  });

  it("starts over from the first page on a refresh", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "First" })], "cursor-1"));
    const { rerender } = await loaded();
    request.mockResolvedValueOnce(page([thread("b", { name: "Second" })], null));
    fireEvent.click(more()!);
    await tick();

    request.mockResolvedValueOnce(page([thread("z", { name: "Newest" })], "cursor-9"));
    rerender({ refreshKey: 1 });
    await tick();
    expect(lastList()?.cursor).toBeNull();
    expect(rowTitles()).toEqual(["Newest"]);
    expect(more()?.textContent).toBe("load more");
  });
});

describe("Sessions: failures", () => {
  it("shows why the list could not be fetched", async () => {
    request.mockRejectedValueOnce(new Error("app-server not connected"));
    await loaded();
    expect(document.querySelector(".error")?.textContent).toBe("Error: app-server not connected");
  });

  it("shows a failure that is not an Error as it came", async () => {
    request.mockRejectedValueOnce("timed out");
    await loaded();
    expect(document.querySelector(".error")?.textContent).toBe("timed out");
  });

  it("keeps the sessions it already has when a refresh fails", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "Kept" })]));
    const { rerender } = await loaded();
    request.mockRejectedValueOnce(new Error("boom"));
    rerender({ refreshKey: 1 });
    await tick();
    expect(document.querySelector(".error")?.textContent).toBe("Error: boom");
    expect(rowTitles()).toEqual(["Kept"]);
  });

  it("clears the error once a fetch works again", async () => {
    request.mockRejectedValueOnce(new Error("boom"));
    const { rerender } = await loaded();
    request.mockResolvedValueOnce(page([thread("a", { name: "Back" })]));
    rerender({ refreshKey: 1 });
    await tick();
    expect(document.querySelector(".error")).toBeNull();
    expect(rowTitles()).toEqual(["Back"]);
  });

  it("lets load more be tried again after it failed", async () => {
    request.mockResolvedValueOnce(page([thread("a", { name: "First" })], "cursor-1"));
    await loaded();
    request.mockRejectedValueOnce(new Error("boom"));
    fireEvent.click(screen.getByRole("button", { name: "load more" }));
    await tick();
    expect(document.querySelector(".error")?.textContent).toBe("Error: boom");
    const again = screen.getByRole<HTMLButtonElement>("button", { name: "load more" });
    expect(again.disabled).toBe(false);

    request.mockResolvedValueOnce(page([thread("b", { name: "Second" })], null));
    fireEvent.click(again);
    await tick();
    expect(lastList()?.cursor).toBe("cursor-1");
    expect(rowTitles()).toEqual(["First", "Second"]);
    expect(document.querySelector(".error")).toBeNull();
  });
});

describe("Sessions: answers that arrive out of order", () => {
  it("ignores the answer to an older request that arrives after a newer one", async () => {
    const first = deferred();
    const second = deferred();
    request.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { rerender } = setup({ kind: "code" });
    await tick();
    rerender({ kind: "chat" });
    await tick();

    second.resolve(page([thread("chat", { name: "The chat", cwd: CHAT_DIR })]));
    await tick();
    first.resolve(page([thread("code", { name: "Stale code session" })], "stale-cursor"));
    await tick();
    expect(rowTitles()).toEqual(["The chat"]);
    expect(screen.queryByRole("button", { name: "load more" })).toBeNull();
  });

  it("ignores the failure of an older request", async () => {
    const first = deferred();
    const second = deferred();
    request.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { rerender } = setup({ refreshKey: 0 });
    await tick();
    rerender({ refreshKey: 1 });
    await tick();

    second.resolve(page([thread("a", { name: "Fresh" })]));
    await tick();
    first.reject(new Error("too late to matter"));
    await tick();
    expect(document.querySelector(".error")).toBeNull();
    expect(rowTitles()).toEqual(["Fresh"]);
  });

  it("keeps waiting for the newer request when the older one answers first", async () => {
    const first = deferred();
    const second = deferred();
    request.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { rerender } = setup({ kind: "chat", refreshKey: 0 });
    await tick();
    rerender({ kind: "chat", refreshKey: 1 });
    await tick();

    first.resolve(page([]));
    await tick();
    // Still loading: an empty stale answer must not read as an empty history.
    expect(screen.queryByText("No chats yet.")).toBeNull();
    second.resolve(page([thread("a", { name: "Fresh", cwd: CHAT_DIR })]));
    await tick();
    expect(rowTitles()).toEqual(["Fresh"]);
  });

  it("sends no request when it is unmounted before the debounce fires", async () => {
    const { view } = setup();
    view.unmount();
    await tick(1000);
    expect(listCalls()).toHaveLength(0);
  });
});
