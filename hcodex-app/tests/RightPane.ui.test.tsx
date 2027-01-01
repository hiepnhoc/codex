// @vitest-environment jsdom
import { useState, type Dispatch, type SetStateAction } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));
// An icon is told apart by its name here, not by its path data.
vi.mock("../src/components/Icon", () => ({
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
  FileIcon: ({ name }: { name: string }) => <i data-file-icon={name} />,
}));

// What goes inside the pane has tests of its own. Each stand-in shows the props it was given
// and keeps the last ones, so a test can call the callbacks the pane handed down.
type Seen = {
  agents: { rootId: string | null; agentId: string | null; links: boolean; notes: Memory<AgentNotes>; onSelect: (id: string) => void; onOpenFile: (path: string) => void } | null;
  tasks: { rootId: string | null; onSelectAgent: (id: string) => void } | null;
  diff: { diff: string; onOpen: (path: string) => void } | null;
  fileTree: { root: string; memory: Memory<TreeMemory>; onOpen: (path: string) => void; version: number; changes: { files: Map<string, string>; dirs: Set<string> } } | null;
  editor: { root: string; file: { path: string; content: string; saved: string }; setFiles: unknown } | null;
  reload: unknown[] | null;
  terminalMounts: number;
};
const seen = vi.hoisted(() => ({ agents: null, tasks: null, diff: null, fileTree: null, editor: null, reload: null, terminalMounts: 0 }) as Seen);

vi.mock("../src/components/AgentsPane", () => ({
  AgentsPane: (props: NonNullable<Seen["agents"]>) => {
    seen.agents = props;
    return <div data-testid="agents" />;
  },
}));
vi.mock("../src/components/TasksPane", () => ({
  TasksPane: (props: NonNullable<Seen["tasks"]>) => {
    seen.tasks = props;
    return <div data-testid="tasks" />;
  },
}));
vi.mock("../src/components/DiffView", () => ({
  DiffView: (props: NonNullable<Seen["diff"]>) => {
    seen.diff = props;
    return <div data-testid="diff">{props.diff}</div>;
  },
}));
vi.mock("../src/components/FileTree", () => ({
  FileTree: (props: NonNullable<Seen["fileTree"]>) => {
    seen.fileTree = props;
    return <div data-testid="file-tree" />;
  },
}));
vi.mock("../src/components/Editor", () => ({
  Editor: (props: NonNullable<Seen["editor"]>) => {
    seen.editor = props;
    return <div data-testid="editor">{props.file.content}</div>;
  },
  useReloadOnChange: (...args: unknown[]) => {
    seen.reload = args;
  },
}));
vi.mock("../src/components/Browser", () => ({
  Browser: ({ url, onUrl }: { url: string; onUrl: (url: string) => void }) => (
    <div data-testid="browser" data-url={url}>
      <button onClick={() => onUrl("http://localhost:5173/")}>go to 5173</button>
    </div>
  ),
}));
vi.mock("../src/components/Terminal", async () => {
  const { useState } = await import("react");
  return {
    Terminal: (props: { cwd: string; scheme: string; active: boolean; focusOnStart: boolean }) => {
      // A shell reads `focusOnStart` once, and a second mount would be a second shell.
      const [start] = useState(() => ({ mount: ++seen.terminalMounts, focus: props.focusOnStart }));
      return <div data-testid="terminal" data-cwd={props.cwd} data-scheme={props.scheme} data-active={String(props.active)} data-mount={start.mount} data-focus-on-start={String(start.focus)} />;
    },
  };
});

// `lib/theme` asks for the colour scheme once, when it is imported: the answer has to exist before that.
const scheme = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const list = {
    matches: false,
    addEventListener: (_type: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_type: string, cb: () => void) => listeners.delete(cb),
  };
  window.matchMedia = (() => list) as unknown as typeof window.matchMedia;
  return {
    set(light: boolean) {
      list.matches = light;
      listeners.forEach((cb) => cb());
    },
  };
});

import { act, fireEvent, render, screen, within } from "./dom";
import { RightPane } from "../src/components/RightPane";
import type { OpenFile } from "../src/components/Editor";
import { closePane, openFilePane, openPane, type PaneTab, type Panes } from "../src/lib/panes";
import type { AgentNotes, Memory, TreeMemory } from "../src/lib/paneMemory";
import { shCommand } from "../src/lib/platform";
import { rpc } from "../src/lib/rpc";
import type { SessionKind } from "../src/lib/store";
import type { CommandExecResponse } from "../src/protocol/v2/CommandExecResponse";
import type { FsChangedNotification } from "../src/protocol/v2/FsChangedNotification";

const request = vi.mocked(rpc.request);
const onNotification = vi.mocked(rpc.onNotification);

const CWD = "/work/app";

const CHANGES: PaneTab = { id: "changes", kind: "changes" };
const FILES: PaneTab = { id: "files", kind: "files" };
const TASKS: PaneTab = { id: "tasks", kind: "tasks" };
const TERMINAL: PaneTab = { id: "terminal-1", kind: "terminal", n: 1 };
const TERMINAL_2: PaneTab = { id: "terminal-2", kind: "terminal", n: 2 };
const BROWSER: PaneTab = { id: "browser-1", kind: "browser", n: 1, url: "" };
const DOCS: PaneTab = { id: "browser-2", kind: "browser", n: 2, url: "https://docs.example.com/guide" };
const fileTab = (path: string): PaneTab => ({ id: `file:${path}`, kind: "file", path });
const panesOf = (active: string | null, ...tabs: PaneTab[]): Panes => ({ tabs, active });

const exec = (stdout: string, exitCode = 0, stderr = ""): CommandExecResponse => ({ exitCode, stdout, stderr });
/** Two files: one edited (+2 −1), one new with a Vietnamese name (+1). */
const GIT_DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1 +1,2 @@",
  "-old",
  "+new",
  "+more",
  "diff --git a/ghi chú.md b/ghi chú.md",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/ghi chú.md",
  "@@ -0,0 +1 @@",
  "+xin chào",
  "",
].join("\n");
const TURN_DIFF = ["diff --git a/notes.txt b/notes.txt", "--- a/notes.txt", "+++ b/notes.txt", "@@ -1 +1 @@", "-a", "+b", ""].join("\n");
const NOT_A_REPOSITORY = exec("", 3, "fatal: not a git repository");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Options = {
  kind: SessionKind;
  cwd: string;
  turnDiff: string | null;
  refreshKey: number;
  files: OpenFile[];
  rootId: string | null;
  agentId: string | null;
};
const DEFAULTS: Options = { kind: "code", cwd: CWD, turnDiff: null, refreshKey: 0, files: [], rootId: "thread-root", agentId: null };

/** The tabs as the app would hold them, and the way to change them from outside the pane. */
let panes: Panes;
let setPanes: Dispatch<SetStateAction<Panes>>;
/** What `git` answers for a workspace folder. */
let workspace: (cwd: string) => Promise<CommandExecResponse>;
let watchAnswer: () => Promise<unknown>;
let handlers: Map<string, Set<(params: unknown, method: string) => void>>;
let scrollIntoView: ReturnType<typeof vi.fn>;

function setup(initial: Panes, over: Partial<Options> = {}) {
  const options = { ...DEFAULTS, ...over };
  const spies = { onOpenPane: vi.fn(), onClosePane: vi.fn(), onOpenFile: vi.fn(), onSelectAgent: vi.fn(), setFiles: vi.fn() };
  function Host(props: Options) {
    const [state, setState] = useState(initial);
    panes = state;
    setPanes = setState;
    return <RightPane {...props} {...spies} panes={state} setPanes={setState} />;
  }
  const view = render(<Host {...options} />);
  return { ...spies, view, show: (next: Partial<Options>) => view.rerender(<Host {...options} {...next} />) };
}

/** Lets the watch and the diff answer, also under fake timers. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const calls = (method: string) => request.mock.calls.filter(([m]) => m === method).map(([, params]) => params as Record<string, unknown>);
const fsChanged = (params: FsChangedNotification) => act(() => handlers.get("fs/changed")?.forEach((cb) => cb(params, "fs/changed")));

const tabs = () => screen.queryAllByRole("tab");
const tab = (name: string) => {
  const found = tabs().find((t) => t.querySelector(".pane-tab-label")!.textContent === name);
  if (!found) throw new Error(`no tab "${name}"`);
  return found;
};
const tabNames = () => tabs().map((t) => t.querySelector(".pane-tab-label")!.textContent);
const addButton = () => screen.getByRole("button", { name: "Open a pane" });
const menu = () => document.querySelector<HTMLElement>(".pane-menu");
const emptyPane = () => document.querySelector<HTMLElement>(".pane-empty");
const body = () => document.querySelector<HTMLElement>(".right-body")!;
const terminals = () => screen.queryAllByTestId("terminal");
const browsers = () => screen.queryAllByTestId("browser");
const hidden = (el: HTMLElement) => el.parentElement!.classList.contains("hidden");
const last = <T,>(list: T[]): T | undefined => list[list.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  scheme.set(false);
  Object.assign(seen, { agents: null, tasks: null, diff: null, fileTree: null, editor: null, reload: null, terminalMounts: 0 });
  // jsdom has no layout, so it leaves this one out.
  scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element["scrollIntoView"];
  workspace = async () => exec(GIT_DIFF);
  watchAnswer = async () => ({});
  handlers = new Map();
  request.mockImplementation((async (method: string, params: { cwd: string }) => {
    if (method === "fs/watch") return watchAnswer();
    if (method === "fs/unwatch") return {};
    if (method === "command/exec") return workspace(params.cwd);
    throw new Error(`unexpected request ${method}`);
  }) as typeof rpc.request);
  onNotification.mockImplementation((method, cb) => {
    if (!handlers.has(method)) handlers.set(method, new Set());
    handlers.get(method)!.add(cb);
    return () => handlers.get(method)!.delete(cb);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RightPane: tab strip", () => {
  it("shows one tab per open pane, in their order, each with its name", async () => {
    setup(panesOf("files", CHANGES, FILES, TASKS, TERMINAL, TERMINAL_2, BROWSER, DOCS, fileTab("/work/app/src/main.ts")));
    await settle();
    expect(tabNames()).toEqual(["Changes", "Files", "Tasks", "Terminal", "Terminal 2", "Browser", "docs.example.com", "main.ts"]);
  });

  it("marks the tab in front, and only that one", async () => {
    setup(panesOf("files", CHANGES, FILES, TERMINAL));
    await settle();
    expect(tabs().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(tabs().map((t) => t.classList.contains("on"))).toEqual([false, true, false]);
  });

  it("gives each kind of tab its icon, and a file the icon of its type", async () => {
    setup(panesOf("files", CHANGES, FILES, TASKS, TERMINAL, BROWSER, fileTab("/work/app/src/main.ts")));
    await settle();
    const icon = (name: string) => tab(name).querySelector(":scope > [data-icon]")?.getAttribute("data-icon");
    expect(["Changes", "Files", "Tasks", "Terminal", "Browser"].map(icon)).toEqual(["diff", "folder", "pulse", "terminal", "globe"]);
    expect(tab("main.ts").querySelector("[data-file-icon]")?.getAttribute("data-file-icon")).toBe("/work/app/src/main.ts");
  });

  it("tells a file's full path, a page's address, and otherwise the tab's name, on hover", async () => {
    setup(panesOf("files", FILES, BROWSER, DOCS, fileTab("/work/app/src/main.ts")));
    await settle();
    expect(tab("Files").getAttribute("title")).toBe("Files");
    expect(tab("Browser").getAttribute("title")).toBe("Browser");
    expect(tab("docs.example.com").getAttribute("title")).toBe("https://docs.example.com/guide");
    expect(tab("main.ts").getAttribute("title")).toBe("/work/app/src/main.ts");
  });

  it("names a file tab by the last part of a Windows path, spaces and Vietnamese letters kept", async () => {
    setup(panesOf("files", FILES, fileTab("C:\\Users\\Some User\\dự án\\tài liệu\\ghi chú tuần này.md")));
    await settle();
    expect(tabNames()).toEqual(["Files", "ghi chú tuần này.md"]);
  });

  it("brings a tab to the front on a click", async () => {
    setup(panesOf("files", CHANGES, FILES, TERMINAL));
    await settle();
    fireEvent.click(tab("Changes"));
    expect(panes).toEqual(panesOf("changes", CHANGES, FILES, TERMINAL));
    expect(tab("Changes").getAttribute("aria-selected")).toBe("true");
    expect(tab("Files").getAttribute("aria-selected")).toBe("false");
  });

  it.each(["Enter", " "])("brings a tab to the front with the %j key", async (key) => {
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    expect(tab("Changes").getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(tab("Changes"), { key });
    expect(panes.active).toBe("changes");
  });

  it("leaves the tab in front alone for any other key", async () => {
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    for (const key of ["Tab", "Escape", "a", "ArrowRight"]) fireEvent.keyDown(tab("Changes"), { key });
    expect(panes.active).toBe("files");
  });

  it("asks to close a tab from its close button, without bringing it to the front", async () => {
    const { onClosePane } = setup(panesOf("files", CHANGES, FILES, TERMINAL));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Close Terminal" }));
    expect(onClosePane).toHaveBeenCalledTimes(1);
    expect(onClosePane).toHaveBeenCalledWith("terminal-1");
    expect(panes.active).toBe("files");
  });

  it("names the tab on each close button", async () => {
    setup(panesOf("files", FILES, TERMINAL_2, DOCS, fileTab("/work/app/src/main.ts")));
    await settle();
    const names = tabs().map((t) => t.querySelector("button")!.getAttribute("aria-label"));
    expect(names).toEqual(["Close Files", "Close Terminal 2", "Close docs.example.com", "Close main.ts"]);
  });

  it("asks to close a tab on a click with the middle mouse button", async () => {
    const { onClosePane } = setup(panesOf("files", CHANGES, FILES));
    await settle();
    fireEvent(tab("Changes"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onClosePane).toHaveBeenCalledTimes(1);
    expect(onClosePane).toHaveBeenCalledWith("changes");
  });

  it("does not close a tab on a right click", async () => {
    const { onClosePane } = setup(panesOf("files", CHANGES, FILES));
    await settle();
    fireEvent(tab("Changes"), new MouseEvent("auxclick", { bubbles: true, button: 2 }));
    expect(onClosePane).not.toHaveBeenCalled();
  });

  it("closes nothing by itself: the tab stays until the app removes it", async () => {
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Close Changes" }));
    expect(tabNames()).toEqual(["Changes", "Files"]);
    act(() => setPanes((p) => closePane(p, "changes")));
    expect(tabNames()).toEqual(["Files"]);
  });

  it("scrolls the strip sideways with an up-down mouse wheel", async () => {
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    const strip = screen.getByRole("tablist");
    fireEvent.wheel(strip, { deltaY: 120, deltaX: 0 });
    expect(strip.scrollLeft).toBe(120);
    fireEvent.wheel(strip, { deltaY: -50, deltaX: 10 });
    expect(strip.scrollLeft).toBe(70);
  });

  it("leaves a sideways wheel or swipe to the strip itself", async () => {
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    const strip = screen.getByRole("tablist");
    fireEvent.wheel(strip, { deltaY: 5, deltaX: 80 });
    fireEvent.wheel(strip, { deltaY: 40, deltaX: -40 });
    expect(strip.scrollLeft).toBe(0);
  });

  it("scrolls the tab in front into view at start and whenever another comes to the front", async () => {
    setup(panesOf("files", CHANGES, FILES, TERMINAL));
    await settle();
    expect(scrollIntoView.mock.contexts).toEqual([tab("Files")]);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });
    fireEvent.click(tab("Terminal"));
    expect(scrollIntoView.mock.contexts).toEqual([tab("Files"), tab("Terminal")]);
  });

  it("scrolls to the tab in front again when a tab is added or removed", async () => {
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    scrollIntoView.mockClear();
    act(() => setPanes((p) => ({ ...p, tabs: [...p.tabs, TERMINAL] })));
    expect(scrollIntoView.mock.contexts).toEqual([tab("Files")]);
  });

  it("does so when the file in front gets its unsaved dot, which makes its tab longer, not for one behind it", async () => {
    const [front, behind] = ["/work/app/src/a.ts", "/work/app/src/b.ts"];
    const file = (path: string, content: string) => ({ path, content, saved: "old" });
    const { show } = setup(panesOf(`file:${front}`, FILES, fileTab(front), fileTab(behind)), { files: [file(front, "old"), file(behind, "old")] });
    await settle();
    scrollIntoView.mockClear();
    show({ files: [file(front, "old"), file(behind, "edited")] });
    expect(scrollIntoView).not.toHaveBeenCalled();
    show({ files: [file(front, "edited"), file(behind, "edited")] });
    // One for the dot, none for each key after it: the strip may have been scrolled away by hand.
    show({ files: [file(front, "edited more"), file(behind, "edited")] });
    expect(scrollIntoView.mock.contexts).toEqual([tab("a.ts")]);
  });

  it("scrolls nowhere when no tab is in front", async () => {
    setup(panesOf(null, CHANGES, FILES));
    await settle();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});

describe("RightPane: marks on the tabs", () => {
  it("counts the changed files on the Changes tab", async () => {
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    expect(tab("Changes").querySelector(".count")?.textContent).toBe("2");
    expect(tab("Files").querySelector(".count")).toBeNull();
  });

  it("shows no count before the diff has been read", () => {
    workspace = () => new Promise(() => {});
    setup(panesOf("files", CHANGES, FILES));
    expect(tab("Changes").querySelector(".count")).toBeNull();
  });

  it("shows no count for a clean workspace", async () => {
    workspace = async () => exec("");
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    expect(tab("Changes").querySelector(".count")).toBeNull();
  });

  it("counts the files of the turn's patch where there is no git", async () => {
    workspace = async () => NOT_A_REPOSITORY;
    setup(panesOf("files", CHANGES, FILES), { turnDiff: TURN_DIFF });
    await settle();
    expect(tab("Changes").querySelector(".count")?.textContent).toBe("1");
  });

  it("marks a file tab with unsaved edits, and no other", async () => {
    const dirty = "/work/app/src/dirty.ts";
    const clean = "/work/app/src/clean.ts";
    const loading = "/work/app/src/loading.ts";
    setup(panesOf("files", FILES, fileTab(dirty), fileTab(clean), fileTab(loading)), {
      files: [
        { path: dirty, content: "edited", saved: "as on disk" },
        { path: clean, content: "same", saved: "same" },
      ],
    });
    await settle();
    expect(tab("dirty.ts").querySelector(".dirty")?.getAttribute("title")).toBe("Unsaved changes");
    expect(tab("clean.ts").querySelector(".dirty")).toBeNull();
    expect(tab("loading.ts").querySelector(".dirty")).toBeNull();
    expect(tab("Files").querySelector(".dirty")).toBeNull();
  });

  it("marks one whose file somebody else changed on disk meanwhile differently, and says so", async () => {
    const path = "/work/app/src/a.ts";
    setup(panesOf("files", FILES, fileTab(path)), { files: [{ path, content: "edited", saved: "old", stale: true }] });
    await settle();
    const mark = tab("a.ts").querySelector(".dirty")!;
    expect(mark.classList.contains("stale")).toBe(true);
    expect(mark.getAttribute("title")).toBe("Unsaved changes, and changed on disk");
  });

  it("finds the text of a tab however the two spell the path", async () => {
    const path = "C:\\work\\app/src/a.ts";
    setup(panesOf(`file:${path}`, fileTab(path)), { cwd: "C:\\work\\app", files: [{ path: "C:\\work\\app\\src\\a.ts", content: "edited", saved: "old" }] });
    await settle();
    expect(screen.getByTestId("editor").textContent).toBe("edited");
    expect(tab("a.ts").querySelector(".dirty")).not.toBeNull();
  });

  it("drops the mark once the file is saved", async () => {
    const path = "/work/app/src/a.ts";
    const { show } = setup(panesOf("files", FILES, fileTab(path)), { files: [{ path, content: "edited", saved: "old" }] });
    await settle();
    show({ files: [{ path, content: "edited", saved: "edited" }] });
    expect(tab("a.ts").querySelector(".dirty")).toBeNull();
  });
});

describe("RightPane: the + menu", () => {
  it("is closed until the button is clicked", async () => {
    setup(panesOf("files", FILES));
    await settle();
    expect(menu()).toBeNull();
    expect(addButton().getAttribute("aria-expanded")).toBe("false");
    expect(addButton().getAttribute("aria-haspopup")).toBe("menu");
    expect(addButton().classList.contains("on")).toBe(false);
  });

  it("lists every pane that can be opened, with its shortcut", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    expect(addButton().getAttribute("aria-expanded")).toBe("true");
    expect(addButton().classList.contains("on")).toBe(true);
    const items = within(menu()!).getAllByRole("menuitem");
    expect(items.map((i) => [i.querySelector(".launch-label")!.textContent, i.querySelector("kbd")!.textContent])).toEqual([
      ["Changes", "⇧⌘D"],
      ["Browser", "⇧⌘B"],
      ["Files", "⇧⌘F"],
      ["Tasks", "⇧⌘T"],
      ["Agents", "⇧⌘A"],
      ["Terminal", "⌘J"],
    ]);
  });

  it.each([
    ["Changes", "changes"],
    ["Browser", "browser"],
    ["Files", "files"],
    ["Tasks", "tasks"],
    ["Terminal", "terminal"],
  ])("asks to open %s and closes", async (label, kind) => {
    const { onOpenPane } = setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    fireEvent.click(within(menu()!).getByRole("menuitem", { name: new RegExp(`^${label}`) }));
    expect(onOpenPane).toHaveBeenCalledTimes(1);
    expect(onOpenPane).toHaveBeenCalledWith(kind);
    expect(menu()).toBeNull();
  });

  it("closes on a second click of the button", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    fireEvent.click(addButton());
    expect(menu()).toBeNull();
    expect(addButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("closes with Escape, opening nothing", async () => {
    const { onOpenPane } = setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menu()).toBeNull();
    expect(onOpenPane).not.toHaveBeenCalled();
  });

  it("stays open for any other key", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(menu()).not.toBeNull();
  });

  it("closes when the pointer goes down anywhere else", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    fireEvent.pointerDown(tab("Files"));
    expect(menu()).toBeNull();
  });

  it("stays open when the pointer goes down inside it", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    fireEvent.pointerDown(within(menu()!).getAllByRole("menuitem")[0]);
    expect(menu()).not.toBeNull();
  });

  it("stops listening to the page once it is closed", async () => {
    const { onOpenPane } = setup(panesOf("files", FILES));
    await settle();
    const added = vi.spyOn(document, "addEventListener");
    const removed = vi.spyOn(document, "removeEventListener");
    fireEvent.click(addButton());
    fireEvent.keyDown(document, { key: "Escape" });
    const kinds = (spy: typeof added) => spy.mock.calls.map(([type]) => type).filter((type) => type === "pointerdown" || type === "keydown");
    expect(kinds(added)).toEqual(["pointerdown", "keydown"]);
    expect(kinds(removed)).toEqual(["pointerdown", "keydown"]);
    expect(onOpenPane).not.toHaveBeenCalled();
  });

  it("opens to the left of the button where there is room", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    expect(menu()!.classList.contains("left")).toBe(true);
    expect(menu()!.classList.contains("right")).toBe(false);
  });

  it("opens to the right when the button is too close to the window's edge", async () => {
    setup(panesOf("files", FILES));
    await settle();
    const button = addButton();
    button.getBoundingClientRect = () => ({ left: window.innerWidth - 269 }) as DOMRect;
    fireEvent.click(button);
    expect(menu()!.classList.contains("right")).toBe(true);
    fireEvent.click(button);
    button.getBoundingClientRect = () => ({ left: window.innerWidth - 270 }) as DOMRect;
    fireEvent.click(button);
    expect(menu()!.classList.contains("left")).toBe(true);
  });

  it("shows how much the workspace has changed next to Changes", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    const stats = within(menu()!).getByRole("menuitem", { name: /^Changes/ }).querySelector(".launch-stats")!;
    expect(stats.querySelector(".plus")!.textContent).toBe("+3");
    expect(stats.querySelector(".minus")!.textContent).toBe("−1");
    expect(menu()!.querySelectorAll(".launch-stats")).toHaveLength(1);
  });

  it("shows no numbers for a clean workspace", async () => {
    workspace = async () => exec("");
    setup(panesOf("files", FILES));
    await settle();
    fireEvent.click(addButton());
    expect(menu()!.querySelector(".launch-stats")).toBeNull();
  });
});

describe("RightPane: no tab in front", () => {
  it("fills the pane with the list of panes that can be opened", async () => {
    setup(panesOf(null));
    await settle();
    expect(tabs()).toHaveLength(0);
    expect(within(emptyPane()!).getAllByRole("menuitem").map((i) => i.querySelector(".launch-label")!.textContent)).toEqual(["Changes", "Browser", "Files", "Tasks", "Agents", "Terminal"]);
  });

  it("asks to open the pane that is picked there", async () => {
    const { onOpenPane } = setup(panesOf(null));
    await settle();
    fireEvent.click(within(emptyPane()!).getByRole("menuitem", { name: /^Terminal/ }));
    expect(onOpenPane).toHaveBeenCalledTimes(1);
    expect(onOpenPane).toHaveBeenCalledWith("terminal");
  });

  it("shows the list too when the tab said to be in front does not exist", async () => {
    setup(panesOf("terminal-9", CHANGES, FILES));
    await settle();
    expect(emptyPane()).not.toBeNull();
    expect(tabs().map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "false"]);
  });

  it("shows no list while a tab is in front", async () => {
    setup(panesOf("files", FILES));
    await settle();
    expect(emptyPane()).toBeNull();
  });

  it("shows the pane the app opens in answer", async () => {
    setup(panesOf(null));
    await settle();
    act(() => setPanes((p) => openPane(p, "files")));
    expect(emptyPane()).toBeNull();
    expect(screen.queryByTestId("file-tree")).not.toBeNull();
  });
});

describe("RightPane: Changes", () => {
  it("reads the workspace's uncommitted changes with git, in the workspace folder", async () => {
    setup(panesOf("changes", CHANGES));
    await settle();
    const diffs = calls("command/exec");
    expect(diffs).toHaveLength(1);
    const command = diffs[0].command as string[];
    expect(command).toEqual(shCommand(command[2]));
    expect(command[2]).toContain("git -c core.quotepath=off diff HEAD --no-color --relative");
    expect(diffs[0]).toEqual({ command, cwd: CWD, timeoutMs: 15000, outputBytesCap: 2_000_000, env: { GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } });
  });

  it("shows the diff git gave", async () => {
    setup(panesOf("changes", CHANGES));
    await settle();
    expect(seen.diff?.diff).toBe(GIT_DIFF);
    expect(screen.queryByTestId("diff")).not.toBeNull();
  });

  it("prefers git's diff to the patch of the turn", async () => {
    setup(panesOf("changes", CHANGES), { turnDiff: TURN_DIFF });
    await settle();
    expect(seen.diff?.diff).toBe(GIT_DIFF);
  });

  it("opens a file of the diff by its full path, whether the diff names it from the workspace or in full", async () => {
    const { onOpenFile } = setup(panesOf("changes", CHANGES));
    await settle();
    seen.diff!.onOpen("src/a.ts");
    seen.diff!.onOpen("/work/app/src/b.ts");
    expect(onOpenFile.mock.calls.map(([path]) => path)).toEqual(["/work/app/src/a.ts", "/work/app/src/b.ts"]);
  });

  it("opens a file a Windows diff names in full as that file, not as a name below the workspace", async () => {
    const { onOpenFile } = setup(panesOf("changes", CHANGES), { cwd: "C:\\work\\app" });
    await settle();
    seen.diff!.onOpen("C:\\work\\app\\src\\a.ts");
    seen.diff!.onOpen("src/b.ts");
    seen.diff!.onOpen("D:\\other\\c.ts");
    expect(onOpenFile.mock.calls.map(([path]) => path)).toEqual(["C:\\work\\app/src/a.ts", "C:\\work\\app/src/b.ts", "D:\\other\\c.ts"]);
  });

  it("says so when the workspace has no uncommitted changes", async () => {
    workspace = async () => exec("");
    setup(panesOf("changes", CHANGES), { turnDiff: TURN_DIFF });
    await settle();
    expect(screen.queryByTestId("diff")).toBeNull();
    expect(body().querySelector(".empty")?.textContent).toBe("No uncommitted changes in this workspace.");
  });

  it("shows the patch of the turn where the folder is not a git repository", async () => {
    workspace = async () => NOT_A_REPOSITORY;
    setup(panesOf("changes", CHANGES), { turnDiff: TURN_DIFF });
    await settle();
    expect(seen.diff?.diff).toBe(TURN_DIFF);
  });

  it("explains what will show where there is no git and no patch yet", async () => {
    workspace = async () => NOT_A_REPOSITORY;
    setup(panesOf("changes", CHANGES));
    await settle();
    expect(screen.queryByTestId("diff")).toBeNull();
    expect(body().querySelector(".empty")?.textContent).toBe("Not a git repository. Patches the agent applies in a turn show here.");
  });

  it("falls back to the patch of the turn when git cannot be run at all", async () => {
    workspace = async () => {
      throw new Error("spawn failed");
    };
    setup(panesOf("changes", CHANGES), { turnDiff: TURN_DIFF });
    await settle();
    expect(seen.diff?.diff).toBe(TURN_DIFF);
  });

  it("says that git could not be read, and why, where there is no patch to show", async () => {
    workspace = async () => {
      throw new Error("spawn failed");
    };
    setup(panesOf("changes", CHANGES));
    await settle();
    expect(screen.queryByTestId("diff")).toBeNull();
    const empty = body().querySelector(".empty")!;
    expect(empty.textContent).toContain("Could not read this workspace's changes.");
    // On Windows the bash git runs through follows the reason.
    expect(empty.querySelector(".git-failure")?.textContent).toMatch(/^spawn failed( \(git runs through .+\))?$/);
  });

  it("says what git itself answered when it refuses the repository", async () => {
    workspace = async () => exec("", 3, "fatal: detected dubious ownership in repository at '/work/app'\n");
    setup(panesOf("changes", CHANGES));
    await settle();
    expect(body().querySelector(".git-failure")?.textContent).toContain("fatal: detected dubious ownership in repository at '/work/app'");
  });

  it("gives no reason where the folder simply is not a repository", async () => {
    workspace = async () => NOT_A_REPOSITORY;
    setup(panesOf("changes", CHANGES));
    await settle();
    expect(body().querySelector(".git-failure")).toBeNull();
  });

  it("opens a file of the diff by its path below the workspace", async () => {
    const { onOpenFile } = setup(panesOf("changes", CHANGES));
    await settle();
    seen.diff!.onOpen("src/a.ts");
    seen.diff!.onOpen("ghi chú.md");
    expect(onOpenFile.mock.calls).toEqual([["/work/app/src/a.ts"], ["/work/app/ghi chú.md"]]);
  });

  it("opens a file the patch names by a full path as it is", async () => {
    const { onOpenFile } = setup(panesOf("changes", CHANGES));
    await settle();
    seen.diff!.onOpen("/etc/hosts");
    expect(onOpenFile).toHaveBeenCalledWith("/etc/hosts");
  });

  it("opens a file of a Windows workspace below the folder as given", async () => {
    const { onOpenFile } = setup(panesOf("changes", CHANGES), { cwd: "C:\\Users\\Some User\\dự án" });
    await settle();
    seen.diff!.onOpen("src/tệp tin.ts");
    expect(onOpenFile).toHaveBeenCalledWith("C:\\Users\\Some User\\dự án/src/tệp tin.ts");
  });

  it("reads the diff again when a turn finishes", async () => {
    const { show } = setup(panesOf("changes", CHANGES));
    await settle();
    workspace = async () => exec(TURN_DIFF);
    show({ refreshKey: 1 });
    await settle();
    expect(calls("command/exec")).toHaveLength(2);
    expect(seen.diff?.diff).toBe(TURN_DIFF);
  });

  it("reads the diff whichever tab is in front, so the count is right", async () => {
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    expect(calls("command/exec")).toHaveLength(1);
    expect(screen.queryByTestId("diff")).toBeNull();
  });

  it("ignores a diff that arrives for the workspace it has left", async () => {
    const old = deferred<CommandExecResponse>();
    workspace = (cwd) => (cwd === CWD ? old.promise : Promise.resolve(exec(TURN_DIFF)));
    const { show } = setup(panesOf("changes", CHANGES));
    show({ cwd: "/work/other" });
    await settle();
    await act(async () => {
      old.resolve(exec(GIT_DIFF));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(seen.diff?.diff).toBe(TURN_DIFF);
  });

  it("does not show the changes of the workspace it has left while those of the new one are read", async () => {
    const next = deferred<CommandExecResponse>();
    workspace = (cwd) => (cwd === CWD ? Promise.resolve(exec(GIT_DIFF)) : next.promise);
    const { show } = setup(panesOf("changes", CHANGES));
    await settle();
    expect(screen.getByTestId("diff").textContent).toBe(GIT_DIFF);
    show({ cwd: "/work/other" });
    await settle();
    expect(screen.queryByTestId("diff")).toBeNull();
    expect(tab("Changes").querySelector(".count")).toBeNull();
    await act(async () => {
      next.resolve(exec(TURN_DIFF));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId("diff").textContent).toBe(TURN_DIFF);
  });
});

describe("RightPane: Files", () => {
  it("shows the tree of the workspace folder, with no file marked", async () => {
    setup(panesOf("files", FILES));
    await settle();
    expect(screen.queryByTestId("file-tree")).not.toBeNull();
    expect(seen.fileTree).toMatchObject({ root: CWD, version: 0 });
  });

  it("opens the file the tree asks for", async () => {
    const { onOpenFile } = setup(panesOf("files", FILES));
    await settle();
    seen.fileTree!.onOpen("/work/app/src/main.ts");
    expect(onOpenFile).toHaveBeenCalledWith("/work/app/src/main.ts");
  });

  it("tells the tree which files changed, by full path, and which folders hold them", async () => {
    setup(panesOf("files", FILES));
    await settle();
    expect([...seen.fileTree!.changes.files]).toEqual([
      ["/work/app/src/a.ts", "modified"],
      ["/work/app/ghi chú.md", "added"],
    ]);
    expect([...seen.fileTree!.changes.dirs].sort()).toEqual(["/work/app", "/work/app/src"]);
  });

  it("marks every folder on the way down to a deep change, and none above the workspace", async () => {
    workspace = async () => exec("diff --git a/a/b/c/deep.ts b/a/b/c/deep.ts\ndeleted file mode 100644\n--- a/a/b/c/deep.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n");
    setup(panesOf("files", FILES));
    await settle();
    expect([...seen.fileTree!.changes.files]).toEqual([["/work/app/a/b/c/deep.ts", "deleted"]]);
    expect([...seen.fileTree!.changes.dirs].sort()).toEqual(["/work/app", "/work/app/a", "/work/app/a/b", "/work/app/a/b/c"]);
  });

  it("builds the changed paths of a Windows workspace the way the tree builds its own", async () => {
    setup(panesOf("files", FILES), { cwd: "C:\\work\\dự án" });
    await settle();
    expect([...seen.fileTree!.changes.files.keys()]).toEqual(["C:\\work\\dự án/src/a.ts", "C:\\work\\dự án/ghi chú.md"]);
    expect([...seen.fileTree!.changes.dirs].sort()).toEqual(["C:\\work\\dự án", "C:\\work\\dự án/src"]);
  });

  it("takes the changes from the patch of the turn where there is no git", async () => {
    workspace = async () => NOT_A_REPOSITORY;
    setup(panesOf("files", FILES), { turnDiff: TURN_DIFF });
    await settle();
    expect([...seen.fileTree!.changes.files]).toEqual([["/work/app/notes.txt", "modified"]]);
  });

  it("keeps a full path of the patch as it is, marking the folders inside the workspace only", async () => {
    workspace = async () => NOT_A_REPOSITORY;
    const patch = (path: string) => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, "@@ -1 +1 @@", "-a", "+b", ""].join("\n");
    setup(panesOf("files", FILES), { turnDiff: patch("/work/app/src/inside.ts") + patch("/etc/hosts") });
    await settle();
    expect([...seen.fileTree!.changes.files.keys()]).toEqual(["/work/app/src/inside.ts", "/etc/hosts"]);
    expect([...seen.fileTree!.changes.dirs].sort()).toEqual(["/work/app", "/work/app/src"]);
  });

  it("reads a Windows full path of the patch as the file it names, written the way the tree writes it", async () => {
    workspace = async () => NOT_A_REPOSITORY;
    const patch = (path: string) => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, "@@ -1 +1 @@", "-a", "+b", ""].join("\n");
    setup(panesOf("files", FILES), {
      cwd: "C:\\work\\app",
      turnDiff: patch("C:\\work\\app\\src\\inside.ts") + patch("C:/work/app/top.ts") + patch("D:\\somewhere\\else\\outside.ts"),
    });
    await settle();
    expect([...seen.fileTree!.changes.files.keys()]).toEqual(["C:\\work\\app/src/inside.ts", "C:\\work\\app/top.ts", "D:\\somewhere\\else\\outside.ts"]);
    expect([...seen.fileTree!.changes.dirs].sort()).toEqual(["C:\\work\\app", "C:\\work\\app/src"]);
  });

  it("marks no folder for a changed file outside the workspace, however long its path", async () => {
    workspace = async () => NOT_A_REPOSITORY;
    const patch = (path: string) => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, "@@ -1 +1 @@", "-a", "+b", ""].join("\n");
    setup(panesOf("files", FILES), { turnDiff: patch("/somewhere/else/entirely/deep/outside.ts") });
    await settle();
    expect(seen.fileTree!.changes.dirs.size).toBe(0);
  });

  it("tells the tree of no changes in a clean workspace", async () => {
    workspace = async () => exec("");
    setup(panesOf("files", FILES));
    await settle();
    expect(seen.fileTree!.changes.files.size).toBe(0);
    expect(seen.fileTree!.changes.dirs.size).toBe(0);
  });
});

describe("RightPane: Tasks", () => {
  it("shows the tasks of the session", async () => {
    setup(panesOf("tasks", TASKS), { rootId: "thread-42" });
    await settle();
    expect(screen.queryByTestId("tasks")).not.toBeNull();
    expect(seen.tasks?.rootId).toBe("thread-42");
  });

  it("moves to the agent a task belongs to", async () => {
    const { onSelectAgent } = setup(panesOf("tasks", TASKS));
    await settle();
    seen.tasks!.onSelectAgent("thread-sub-1");
    expect(onSelectAgent).toHaveBeenCalledWith("thread-sub-1");
  });
});

describe("RightPane: only the pane in front shows", () => {
  it.each([
    ["changes", "diff"],
    ["files", "file-tree"],
    ["tasks", "tasks"],
  ])("shows %s alone", async (active, shown) => {
    setup(panesOf(active, CHANGES, FILES, TASKS));
    await settle();
    for (const id of ["diff", "file-tree", "tasks"]) expect(screen.queryByTestId(id) !== null, id).toBe(id === shown);
    expect(screen.queryByTestId("editor")).toBeNull();
    expect(terminals()).toHaveLength(0);
  });
});

describe("RightPane: terminals", () => {
  it("starts a shell in the workspace when its tab is in front", async () => {
    setup(panesOf("terminal-1", FILES, TERMINAL));
    await settle();
    expect(terminals()).toHaveLength(1);
    expect(terminals()[0].getAttribute("data-cwd")).toBe(CWD);
    expect(terminals()[0].getAttribute("data-scheme")).toBe("dark");
    expect(terminals()[0].getAttribute("data-active")).toBe("true");
    expect(hidden(terminals()[0])).toBe(false);
  });

  it("gives the shell the system's colour scheme, and the new one when the system changes", async () => {
    setup(panesOf("terminal-1", TERMINAL));
    await settle();
    act(() => scheme.set(true));
    expect(terminals()[0].getAttribute("data-scheme")).toBe("light");
    act(() => scheme.set(false));
    expect(terminals()[0].getAttribute("data-scheme")).toBe("dark");
    expect(seen.terminalMounts).toBe(1);
  });

  it("starts no shell for a terminal tab that has never been in front", async () => {
    setup(panesOf("files", FILES, TERMINAL, TERMINAL_2));
    await settle();
    expect(terminals()).toHaveLength(0);
  });

  it("starts the shell the first time its tab comes to the front", async () => {
    setup(panesOf("files", FILES, TERMINAL));
    await settle();
    fireEvent.click(tab("Terminal"));
    expect(terminals()).toHaveLength(1);
    expect(terminals()[0].getAttribute("data-active")).toBe("true");
  });

  it("keeps the shell alive, out of sight, while another tab is in front", async () => {
    setup(panesOf("terminal-1", FILES, TERMINAL));
    await settle();
    fireEvent.click(tab("Files"));
    expect(terminals()).toHaveLength(1);
    expect(hidden(terminals()[0])).toBe(true);
    expect(terminals()[0].getAttribute("data-active")).toBe("false");
    expect(screen.queryByTestId("file-tree")).not.toBeNull();
    fireEvent.click(tab("Terminal"));
    expect(hidden(terminals()[0])).toBe(false);
    // Still the first shell: nothing was started a second time.
    expect(terminals()[0].getAttribute("data-mount")).toBe("1");
    expect(seen.terminalMounts).toBe(1);
  });

  it("runs each terminal tab as a shell of its own, one in front at a time", async () => {
    setup(panesOf("terminal-1", TERMINAL, TERMINAL_2));
    await settle();
    fireEvent.click(tab("Terminal 2"));
    expect(terminals().map((t) => t.getAttribute("data-mount"))).toEqual(["1", "2"]);
    expect(terminals().map((t) => t.getAttribute("data-active"))).toEqual(["false", "true"]);
    expect(terminals().map(hidden)).toEqual([true, false]);
  });

  it("ends the shell when its tab is closed, and keeps the others", async () => {
    setup(panesOf("terminal-1", TERMINAL, TERMINAL_2));
    await settle();
    fireEvent.click(tab("Terminal 2"));
    act(() => setPanes((p) => closePane(p, "terminal-1")));
    expect(terminals().map((t) => t.getAttribute("data-mount"))).toEqual(["2"]);
  });

  it("does not hand the keyboard to the shell that was in front when the app started", async () => {
    setup(panesOf("terminal-1", FILES, TERMINAL));
    await settle();
    expect(terminals()[0].getAttribute("data-focus-on-start")).toBe("false");
  });

  it("hands the keyboard to a shell the user opens afterwards", async () => {
    setup(panesOf("files", FILES, TERMINAL));
    await settle();
    fireEvent.click(tab("Terminal"));
    expect(terminals()[0].getAttribute("data-focus-on-start")).toBe("true");
    act(() => setPanes((p) => openPane(p, "terminal", true)));
    expect(tabNames()).toEqual(["Files", "Terminal", "Terminal 2"]);
    expect(terminals()[1].getAttribute("data-focus-on-start")).toBe("true");
  });
});

describe("RightPane: browsers", () => {
  it("keeps every browser tab loaded, and shows only the one in front", async () => {
    setup(panesOf("browser-2", FILES, BROWSER, DOCS));
    await settle();
    expect(browsers().map((b) => b.getAttribute("data-url"))).toEqual(["", "https://docs.example.com/guide"]);
    expect(browsers().map(hidden)).toEqual([true, false]);
  });

  it("hides all of them while another kind of tab is in front", async () => {
    setup(panesOf("files", FILES, BROWSER, DOCS));
    await settle();
    expect(browsers().map(hidden)).toEqual([true, true]);
    expect(screen.queryByTestId("file-tree")).not.toBeNull();
  });

  it("keeps the address a browser tab moves to, on that tab only", async () => {
    setup(panesOf("browser-1", FILES, BROWSER, DOCS));
    await settle();
    fireEvent.click(within(browsers()[0]).getByRole("button", { name: "go to 5173" }));
    expect(panes.tabs).toEqual([FILES, { ...BROWSER, url: "http://localhost:5173/" }, DOCS]);
    expect(panes.active).toBe("browser-1");
    expect(browsers().map((b) => b.getAttribute("data-url"))).toEqual(["http://localhost:5173/", "https://docs.example.com/guide"]);
    // The tab is now named after the page.
    expect(tabNames()).toEqual(["Files", "localhost:5173", "docs.example.com"]);
  });
});

describe("RightPane: open files", () => {
  const PATH = "/work/app/src/main.ts";
  const OTHER = "/work/app/README.md";
  const OPEN: OpenFile[] = [
    { path: PATH, content: "fn main() {}", saved: "fn main() {}" },
    { path: OTHER, content: "# readme", saved: "# readme" },
  ];

  it("shows the editor on the file whose tab is in front", async () => {
    const { setFiles } = setup(panesOf(`file:${PATH}`, FILES, fileTab(PATH), fileTab(OTHER)), { files: OPEN });
    await settle();
    expect(screen.getByTestId("editor").textContent).toBe("fn main() {}");
    expect(seen.editor).toMatchObject({ root: CWD, file: OPEN[0] });
    expect(seen.editor!.setFiles).toBe(setFiles);
    expect(screen.queryByTestId("file-tree")).toBeNull();
  });

  it("moves the editor to another file when its tab is clicked", async () => {
    setup(panesOf(`file:${PATH}`, fileTab(PATH), fileTab(OTHER)), { files: OPEN });
    await settle();
    fireEvent.click(tab("README.md"));
    expect(screen.getAllByTestId("editor")).toHaveLength(1);
    expect(seen.editor!.file).toBe(OPEN[1]);
  });

  it("shows nothing yet for a file whose text has not been read", async () => {
    setup(panesOf(`file:${PATH}`, FILES, fileTab(PATH)), { files: [] });
    await settle();
    expect(screen.queryByTestId("editor")).toBeNull();
    expect(emptyPane()).toBeNull();
  });

  it("shows the editor as soon as the text arrives", async () => {
    const { show } = setup(panesOf(`file:${PATH}`, FILES, fileTab(PATH)), { files: [] });
    await settle();
    show({ files: OPEN });
    expect(screen.getByTestId("editor").textContent).toBe("fn main() {}");
  });

  it("shows no editor while another kind of tab is in front", async () => {
    setup(panesOf("files", FILES, fileTab(PATH)), { files: OPEN });
    await settle();
    expect(screen.queryByTestId("editor")).toBeNull();
  });

  it("shows the editor on a file the app opens", async () => {
    setup(panesOf("files", FILES), { files: OPEN });
    await settle();
    act(() => setPanes((p) => openFilePane(p, OTHER)));
    expect(tabNames()).toEqual(["Files", "README.md"]);
    expect(seen.editor!.file).toBe(OPEN[1]);
  });

  it("lets open files without edits follow the disk", async () => {
    const { setFiles } = setup(panesOf("files", FILES), { files: OPEN });
    await settle();
    expect(seen.reload).toEqual([OPEN, setFiles]);
  });
});

describe("RightPane: what a tab keeps while another one is in front", () => {
  const AGENTS: PaneTab = { id: "agents", kind: "agents" };

  it("has the folders and the search of Files as they were left", async () => {
    setup(panesOf("files", FILES, TASKS));
    await settle();
    expect(seen.fileTree!.memory[0]).toEqual({ root: CWD, query: "", open: [CWD] });
    act(() => seen.fileTree!.memory[1]((m) => ({ ...m, query: "ghi chú", open: [CWD, "/work/app/src"] })));
    fireEvent.click(tab("Tasks"));
    fireEvent.click(tab("Files"));
    expect(seen.fileTree!.memory[0]).toEqual({ root: CWD, query: "ghi chú", open: [CWD, "/work/app/src"] });
  });

  it("starts another workspace with its own folders shut", async () => {
    const { show } = setup(panesOf("files", FILES));
    await settle();
    act(() => seen.fileTree!.memory[1]((m) => ({ ...m, open: [CWD, "/work/app/src"] })));
    show({ cwd: "/work/site" });
    await settle();
    expect(seen.fileTree!.memory[0].open).toEqual(["/work/site"]);
  });

  it("has what was typed to an agent and the mail sent to it", async () => {
    setup(panesOf("agents", AGENTS, FILES));
    await settle();
    const notes: AgentNotes = { drafts: { a: "nửa câu" }, mail: { a: [{ text: "for a", at: 1, working: true }] } };
    act(() => seen.agents!.notes[1](notes));
    fireEvent.click(tab("Files"));
    fireEvent.click(tab("Agents"));
    expect(seen.agents!.notes[0]).toEqual(notes);
  });

  it("opens the files an agent names beside a code session, and has none to open beside a chat", async () => {
    const { show } = setup(panesOf("agents", AGENTS));
    await settle();
    expect(seen.agents!.links).toBe(true);
    show({ kind: "chat" });
    expect(seen.agents!.links).toBe(false);
  });
});

describe("RightPane: watching the workspace", () => {
  it("watches the workspace folder", async () => {
    setup(panesOf("files", FILES));
    await settle();
    expect(calls("fs/watch")).toEqual([{ watchId: "ide-root", path: CWD }]);
    expect(handlers.get("fs/changed")?.size).toBe(1);
  });

  it("watches a Windows folder with spaces as it is given", async () => {
    setup(panesOf("files", FILES), { cwd: "C:\\Users\\Some User\\dự án" });
    await settle();
    expect(calls("fs/watch")).toEqual([{ watchId: "ide-root", path: "C:\\Users\\Some User\\dự án" }]);
  });

  it("tells the tree and reads the diff again a moment after something changed", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fsChanged({ watchId: "ide-root", changedPaths: ["/work/app/src/a.ts"] });
    await wait(399);
    expect(seen.fileTree!.version).toBe(0);
    expect(calls("command/exec")).toHaveLength(1);
    await wait(1);
    expect(seen.fileTree!.version).toBe(1);
    expect(calls("command/exec")).toHaveLength(2);
  });

  it("takes a burst of changes as one", async () => {
    setup(panesOf("files", FILES));
    await settle();
    for (let i = 0; i < 5; i++) {
      fsChanged({ watchId: "ide-root", changedPaths: [`/work/app/src/file-${i}.ts`] });
      await wait(300);
    }
    expect(seen.fileTree!.version).toBe(0);
    await wait(100);
    expect(seen.fileTree!.version).toBe(1);
    expect(calls("command/exec")).toHaveLength(2);
  });

  it("counts each quiet period after changes", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fsChanged({ watchId: "ide-root", changedPaths: ["/work/app/a"] });
    await wait(400);
    fsChanged({ watchId: "ide-root", changedPaths: ["/work/app/b"] });
    await wait(400);
    expect(seen.fileTree!.version).toBe(2);
    expect(calls("command/exec")).toHaveLength(3);
  });

  // The server's watch on a folder does not see below it.
  describe("below its own folder", () => {
    const emit = (method: string, params: unknown) => act(() => handlers.get(method)?.forEach((cb) => cb(params, method)));
    const step = (item: Record<string, unknown>) => emit("item/completed", { threadId: "thread-root", turnId: "turn-1", item: { id: "i1", ...item } });
    /** Folders the user opens in the tree. */
    const openDirs = (...dirs: string[]) => act(() => seen.fileTree!.memory[1]((m) => ({ ...m, open: [CWD, ...dirs] })));

    it.each([
      ["a file change of the agent", () => step({ type: "fileChange", changes: [] })],
      ["a command of the agent", () => step({ type: "commandExecution", commandActions: [{ type: "unknown", command: "npm run build" }] })],
      ["the end of a turn", () => emit("turn/completed", { threadId: "thread-root", turn: { id: "turn-1", status: "completed" } })],
      ["a change in a folder open in the tree", () => fsChanged({ watchId: "ide-dir:/work/app/src", changedPaths: ["/work/app/src/a.ts"] })],
      ["a change of an open file", () => fsChanged({ watchId: "ide-file:/work/app/src/a.ts", changedPaths: ["/work/app/src/a.ts"] })],
    ])("reads the tree and the diff again after %s", async (_, happen) => {
      setup(panesOf("files", FILES));
      await settle();
      workspace = async () => exec(TURN_DIFF);
      happen();
      await wait(400);
      expect(seen.fileTree!.version).toBe(1);
      expect(calls("command/exec")).toHaveLength(2);
      expect(seen.fileTree!.changes.files.get("/work/app/notes.txt")).toBe("modified");
    });

    it("takes the steps of a busy agent as one, once they pause", async () => {
      setup(panesOf("files", FILES));
      await settle();
      for (let i = 0; i < 5; i++) {
        step({ type: "fileChange", changes: [] });
        await wait(100);
      }
      await wait(400);
      expect(seen.fileTree!.version).toBe(1);
    });

    it("reads nothing again for a step that cannot have changed a file", async () => {
      setup(panesOf("files", FILES));
      await settle();
      step({ type: "commandExecution", commandActions: [{ type: "read", command: "cat a.ts", name: "a.ts", path: "a.ts" }] });
      step({ type: "agentMessage", text: "ok" });
      await wait(1000);
      expect(seen.fileTree!.version).toBe(0);
    });

    it("watches each folder open in the tree besides the workspace, and lets go of one that is shut", async () => {
      setup(panesOf("files", FILES));
      await settle();
      openDirs("/work/app/src", "/work/app/dự án");
      await settle();
      expect(calls("fs/watch")).toEqual([
        { watchId: "ide-root", path: CWD },
        { watchId: "ide-dir:/work/app/src", path: "/work/app/src" },
        { watchId: "ide-dir:/work/app/dự án", path: "/work/app/dự án" },
      ]);
      openDirs("/work/app/dự án");
      await settle();
      expect(calls("fs/unwatch")).toEqual([{ watchId: "ide-dir:/work/app/src" }]);
      expect(calls("fs/watch")).toHaveLength(3);
    });

    it("lets go of all of them with the workspace and with the pane", async () => {
      const { show, view } = setup(panesOf("files", FILES));
      await settle();
      openDirs("/work/app/src");
      await settle();
      show({ cwd: "/work/site" });
      await settle();
      expect(calls("fs/unwatch").map((p) => p.watchId)).toEqual(expect.arrayContaining(["ide-dir:/work/app/src", "ide-root"]));
      expect(last(calls("fs/watch"))).toEqual({ watchId: "ide-root", path: "/work/site" });
      act(() => seen.fileTree!.memory[1]((m) => ({ ...m, open: ["/work/site", "/work/site/src"] })));
      await settle();
      view.unmount();
      expect(last(calls("fs/unwatch"))).toBeDefined();
      expect(calls("fs/unwatch").map((p) => p.watchId)).toContain("ide-dir:/work/site/src");
    });
  });

  it("ignores changes reported for another watch", async () => {
    setup(panesOf("files", FILES));
    await settle();
    fsChanged({ watchId: "somebody-else", changedPaths: ["/work/app/src/a.ts"] });
    await wait(1000);
    expect(seen.fileTree!.version).toBe(0);
    expect(calls("command/exec")).toHaveLength(1);
  });

  it("shows the new diff after a change on disk", async () => {
    setup(panesOf("changes", CHANGES));
    await settle();
    workspace = async () => exec(TURN_DIFF);
    fsChanged({ watchId: "ide-root", changedPaths: ["/work/app/notes.txt"] });
    await wait(400);
    expect(seen.diff?.diff).toBe(TURN_DIFF);
    expect(tab("Changes").querySelector(".count")?.textContent).toBe("1");
  });

  it("stops watching when the pane goes away", async () => {
    const { view } = setup(panesOf("files", FILES));
    await settle();
    view.unmount();
    expect(calls("fs/unwatch")).toEqual([{ watchId: "ide-root" }]);
    expect(handlers.get("fs/changed")?.size).toBe(0);
  });

  it("drops a change that was waiting when the pane goes away", async () => {
    const { view } = setup(panesOf("files", FILES));
    await settle();
    fsChanged({ watchId: "ide-root", changedPaths: ["/work/app/a"] });
    view.unmount();
    await wait(1000);
    expect(calls("command/exec")).toHaveLength(1);
  });

  it("moves the watch and the diff to another workspace", async () => {
    const { show } = setup(panesOf("files", FILES));
    await settle();
    show({ cwd: "/work/other" });
    await settle();
    expect(request.mock.calls.filter(([m]) => m.startsWith("fs/")).map(([m, p]) => [m, p])).toEqual([
      ["fs/watch", { watchId: "ide-root", path: CWD }],
      ["fs/unwatch", { watchId: "ide-root" }],
      ["fs/watch", { watchId: "ide-root", path: "/work/other" }],
    ]);
    expect(calls("command/exec").map((p) => p.cwd)).toEqual([CWD, "/work/other"]);
    expect(seen.fileTree!.root).toBe("/work/other");
    expect(handlers.get("fs/changed")?.size).toBe(1);
  });

  it("keeps working, with a warning in the console, when the folder cannot be watched", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    watchAnswer = async () => {
      throw new Error("watch limit reached");
    };
    setup(panesOf("files", CHANGES, FILES));
    await settle();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe("fs/watch failed");
    expect(String(warn.mock.calls[0][1])).toBe("Error: watch limit reached");
    expect(screen.queryByTestId("file-tree")).not.toBeNull();
    expect(tab("Changes").querySelector(".count")?.textContent).toBe("2");
  });

  it("watches and reads nothing without a workspace folder", async () => {
    setup(panesOf("changes", CHANGES, FILES), { cwd: "" });
    await settle();
    expect(request).not.toHaveBeenCalled();
    expect(onNotification).not.toHaveBeenCalled();
  });
});

describe("RightPane: chat session", () => {
  it("hides the workspace part and gives the whole side to the agents", async () => {
    setup(panesOf("files", CHANGES, FILES), { kind: "chat" });
    await settle();
    expect(document.querySelector(".right > .hidden")).not.toBeNull();
    expect(document.querySelector(".right > .right-code")).toBeNull();
    expect(document.querySelector(".right > .right-body > [data-testid=agents]")).not.toBeNull();
  });

  it("shows none of the workspace panes, whichever tab was in front", async () => {
    for (const active of ["changes", "files", "tasks"]) {
      const { view } = setup(panesOf(active, CHANGES, FILES, TASKS), { kind: "chat" });
      await settle();
      for (const id of ["diff", "file-tree", "tasks"]) expect(screen.queryByTestId(id), `${id} with ${active} in front`).toBeNull();
      view.unmount();
    }
  });

  it("neither watches a folder nor runs git", async () => {
    setup(panesOf("files", CHANGES, FILES), { kind: "chat" });
    await settle();
    expect(request).not.toHaveBeenCalled();
    expect(onNotification).not.toHaveBeenCalled();
  });

  it("tells a shell left in front that its tab is not showing", async () => {
    setup(panesOf("terminal-1", TERMINAL), { kind: "chat" });
    await settle();
    expect(terminals().map((t) => t.getAttribute("data-active"))).toEqual(["false"]);
  });

  it("starts watching once the session turns into a code session, and stops on the way back", async () => {
    const { show } = setup(panesOf("files", CHANGES, FILES), { kind: "chat" });
    await settle();
    show({ kind: "code" });
    await settle();
    expect(calls("fs/watch")).toEqual([{ watchId: "ide-root", path: CWD }]);
    expect(calls("command/exec")).toHaveLength(1);
    expect(document.querySelector(".right > .right-code")).not.toBeNull();
    expect(screen.queryByTestId("agents")).toBeNull();
    expect(screen.queryByTestId("file-tree")).not.toBeNull();
    show({ kind: "chat" });
    await settle();
    expect(calls("fs/unwatch")).toEqual([{ watchId: "ide-root" }]);
    expect(screen.queryByTestId("file-tree")).toBeNull();
  });
});

describe("RightPane: agents", () => {
  const AGENTS: PaneTab = { id: "agents", kind: "agents" };

  it("shows the agents of the session in their tab, with the one that was picked", async () => {
    setup(panesOf("agents", FILES, AGENTS), { rootId: "thread-root", agentId: "thread-sub-2" });
    await settle();
    expect(body().querySelector("[data-testid=agents]")).not.toBeNull();
    expect(seen.agents).toMatchObject({ rootId: "thread-root", agentId: "thread-sub-2" });
  });

  it("keeps them out of the way while another tab is in front", async () => {
    setup(panesOf("files", FILES, AGENTS));
    await settle();
    expect(screen.queryByTestId("agents")).toBeNull();
    fireEvent.click(tab("Agents"));
    expect(screen.queryByTestId("agents")).not.toBeNull();
  });

  it("shows them beside a chat, which has no tabs, whatever the tabs of the workspace are", async () => {
    setup(panesOf("files", FILES), { kind: "chat", rootId: "thread-root", agentId: "thread-sub-2" });
    await settle();
    expect(screen.queryByTestId("agents")).not.toBeNull();
    expect(seen.agents).toMatchObject({ rootId: "thread-root", agentId: "thread-sub-2" });
  });

  it("passes on that there is no session yet", async () => {
    setup(panesOf("agents", AGENTS), { rootId: null });
    await settle();
    expect(seen.agents).toMatchObject({ rootId: null, agentId: null });
  });

  it("moves to the agent that is picked", async () => {
    const { onSelectAgent } = setup(panesOf("agents", AGENTS));
    await settle();
    seen.agents!.onSelect("thread-sub-2");
    expect(onSelectAgent).toHaveBeenCalledTimes(1);
    expect(onSelectAgent).toHaveBeenCalledWith("thread-sub-2");
  });

  it("opens a file named in an agent's transcript", async () => {
    const { onOpenFile } = setup(panesOf("agents", AGENTS));
    await settle();
    seen.agents!.onOpenFile("/work/app/src/a.ts");
    expect(onOpenFile).toHaveBeenCalledWith("/work/app/src/a.ts");
  });
});
