// @vitest-environment jsdom
import { useState, type Dispatch, type SetStateAction } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));

// Monaco needs a real browser. The stand-in is a text box that gets the same props.
type MonacoProps = { theme: string; path: string; language: string; value: string; onChange: (value: string | undefined) => void; options: Record<string, unknown> };
const monaco = vi.hoisted(() => ({ props: null as MonacoProps | null }));
vi.mock("@monaco-editor/react", () => ({
  default: (props: MonacoProps) => {
    monaco.props = props;
    return <textarea data-testid="monaco" value={props.value} onChange={(e) => props.onChange(e.target.value)} />;
  },
}));
vi.mock("../src/lib/monaco", () => ({}));
// An icon is told apart by its name here, not by its path data.
vi.mock("../src/components/Icon", () => ({ Icon: ({ name }: { name: string }) => <i data-icon={name} /> }));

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

import { act, fireEvent, flush, render, screen } from "./dom";
import { Editor, useReloadOnChange, type OpenFile } from "../src/components/Editor";
import { b64ToText, textToB64 } from "../src/lib/fs";
import { rpc } from "../src/lib/rpc";
import type { FsChangedNotification } from "../src/protocol/v2/FsChangedNotification";

const request = vi.mocked(rpc.request);
const onNotification = vi.mocked(rpc.onNotification);

const ROOT = "/work/app";
const PATH = "/work/app/src/lib/store.ts";

const open = (path: string, content: string, saved = content): OpenFile => ({ path, content, saved });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** What the server has on disk, and every write it was asked for. */
let disk: Map<string, string>;
let writes: Array<{ path: string; text: string }>;
let writeFails: string | null;

/** The open files as the app would hold them. */
let files: OpenFile[];
let setFiles: Dispatch<SetStateAction<OpenFile[]>>;

function Host({ root, path, initial }: { root: string; path: string; initial: OpenFile[] }) {
  const [state, setState] = useState(initial);
  files = state;
  setFiles = setState;
  return <Editor root={root} file={state.find((f) => f.path === path)!} setFiles={setState} />;
}

function setup(initial: OpenFile[] = [open(PATH, "let a = 1;\n")], path = initial[0].path, root = ROOT) {
  return render(<Host root={root} path={path} initial={initial} />);
}

const status = () => document.querySelector(".crumbs > .tiny.muted")!.textContent;
const crumbs = () => Array.from(document.querySelectorAll(".crumbs-path bdi > span")).map((el) => el.textContent);
const type = (text: string) => fireEvent.change(screen.getByTestId("monaco"), { target: { value: text } });
const copyButton = () => document.querySelector<HTMLButtonElement>(".crumbs button.icon-btn")!;
const copyIcon = () => copyButton().querySelector("[data-icon]")!.getAttribute("data-icon");

/** Press a key on the window; false when the app kept the key for itself. */
const press = (init: KeyboardEventInit) => fireEvent.keyDown(window, init);
/** Press the save shortcut and let the write finish. */
const save = (init: KeyboardEventInit = { key: "s", ctrlKey: true }) =>
  act(async () => {
    press(init);
    await flush();
  });

beforeEach(() => {
  disk = new Map();
  writes = [];
  writeFails = null;
  scheme.set(false);
  monaco.props = null;
  request.mockImplementation(async (method: string, params?: unknown) => {
    const p = params as { path: string; dataBase64: string };
    if (method === "fs/writeFile") {
      if (writeFails) throw new Error(writeFails);
      writes.push({ path: p.path, text: b64ToText(p.dataBase64) });
      disk.set(p.path, b64ToText(p.dataBase64));
      return {};
    }
    if (method === "fs/readFile") {
      if (!disk.has(p.path)) throw new Error(`No such file: ${p.path}`);
      return { dataBase64: textToB64(disk.get(p.path)!) };
    }
    throw new Error(`unexpected request ${method}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
  delete (navigator as { clipboard?: unknown }).clipboard;
});

describe("Editor: path bar", () => {
  it("shows the path below the workspace, one part per folder", () => {
    setup();
    expect(crumbs()).toEqual(["src", "/lib", "/store.ts"]);
    expect(document.querySelectorAll(".crumbs-path .sep")).toHaveLength(2);
  });

  it("marks the file name as the last part", () => {
    setup();
    const parts = Array.from(document.querySelectorAll(".crumbs-path bdi > span"));
    expect(parts.map((el) => el.classList.contains("last"))).toEqual([false, false, true]);
  });

  it("keeps the whole path in the bar's tooltip", () => {
    setup();
    expect(document.querySelector(".crumbs-path")!.getAttribute("title")).toBe(PATH);
  });

  it("shows a file at the top of the workspace by its name alone", () => {
    setup([open("/work/app/README.md", "# hi")]);
    expect(crumbs()).toEqual(["README.md"]);
  });

  it("shows the full path of a file outside the workspace", () => {
    setup([open("/etc/hosts", "127.0.0.1 localhost")]);
    expect(crumbs()).toEqual(["etc", "/hosts"]);
  });

  it("does not take a folder whose name only starts like the workspace for the workspace", () => {
    setup([open("/work/app-old/src/a.ts", "")]);
    expect(crumbs()).toEqual(["work", "/app-old", "/src", "/a.ts"]);
  });

  it("shows Vietnamese names and names with spaces as they are", () => {
    setup([open("/work/dự án/tài liệu/ghi chú tuần này.md", "")], undefined, "/work/dự án");
    expect(crumbs()).toEqual(["tài liệu", "/ghi chú tuần này.md"]);
  });

  it("shows a file of a Windows workspace below its folder, as the explorer builds the path", () => {
    // `join` adds `/` after a folder given with backslashes.
    setup([open("C:\\Users\\Some User\\dự án/src/main.rs", "")], undefined, "C:\\Users\\Some User\\dự án");
    expect(crumbs()).toEqual(["src", "/main.rs"]);
  });

  it("keeps the name of a very long file whole", () => {
    const name = `${"rất-dài-".repeat(40)}cuối.ts`;
    setup([open(`/work/app/${name}`, "")]);
    expect(crumbs()).toEqual([name]);
  });
});

describe("Editor: the editor itself", () => {
  it("gives Monaco the file, its language and its text", () => {
    setup([open(PATH, "let a = 1;\n")]);
    expect(monaco.props).toMatchObject({ path: PATH, language: "typescript", value: "let a = 1;\n" });
    expect((screen.getByTestId("monaco") as HTMLTextAreaElement).value).toBe("let a = 1;\n");
  });

  it.each([
    ["/work/app/Cargo.toml", "ini"],
    ["/work/app/Dockerfile", "dockerfile"],
    ["/work/app/notes.MD", "markdown"],
    ["/work/app/LICENSE", "plaintext"],
    ["C:\\work\\app\\src\\main.rs", "rust"],
  ])("picks the language of %s", (path, language) => {
    setup([open(path, "")]);
    expect(monaco.props!.language).toBe(language);
  });

  it("turns the minimap off and lets the editor follow the size of its pane", () => {
    setup();
    expect(monaco.props!.options).toEqual({ fontSize: 13, minimap: { enabled: false }, automaticLayout: true, scrollBeyondLastLine: false });
  });

  it("uses the dark theme on a dark system", () => {
    setup();
    expect(monaco.props!.theme).toBe("hcodex-dark");
  });

  it("follows the system when it turns light, and back", () => {
    setup();
    act(() => scheme.set(true));
    expect(monaco.props!.theme).toBe("hcodex-light");
    act(() => scheme.set(false));
    expect(monaco.props!.theme).toBe("hcodex-dark");
  });
});

describe("Editor: unsaved edits", () => {
  it("says nothing about a file that is as saved", () => {
    setup([open(PATH, "same")]);
    expect(status()).toBe("");
  });

  it("marks a file whose text differs from what was saved", () => {
    setup([open(PATH, "edited", "saved")]);
    expect(status()).toBe("Unsaved · ⌘S");
  });

  it("puts what is typed into the open file and marks it unsaved", () => {
    setup([open(PATH, "one")]);
    type("one two");
    expect(files).toEqual([{ path: PATH, content: "one two", saved: "one" }]);
    expect(status()).toBe("Unsaved · ⌘S");
    expect(monaco.props!.value).toBe("one two");
  });

  it("drops the mark when the text is typed back to what was saved", () => {
    setup([open(PATH, "one")]);
    type("one two");
    type("one");
    expect(status()).toBe("");
  });

  it("changes only the file in front", () => {
    const other = open("/work/app/src/other.ts", "untouched");
    setup([other, open(PATH, "one")], PATH);
    type("two");
    expect(files).toEqual([other, { path: PATH, content: "two", saved: "one" }]);
    expect(files[0]).toBe(other);
  });

  it("takes an editor without a value as an empty file", () => {
    setup([open(PATH, "one")]);
    act(() => monaco.props!.onChange(undefined));
    expect(files[0]).toEqual({ path: PATH, content: "", saved: "one" });
  });

  it("writes nothing while the user only types", () => {
    setup([open(PATH, "one")]);
    type("two");
    expect(request).not.toHaveBeenCalled();
  });
});

describe("Editor: saving", () => {
  it("saves the file with Ctrl+S and clears the unsaved mark", async () => {
    setup([open(PATH, "let a = 2;\n", "let a = 1;\n")]);
    await save({ key: "s", ctrlKey: true });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("fs/writeFile", { path: PATH, dataBase64: textToB64("let a = 2;\n") });
    expect(files).toEqual([{ path: PATH, content: "let a = 2;\n", saved: "let a = 2;\n" }]);
    expect(status()).toBe("Saved");
  });

  it("saves with ⌘S too", async () => {
    setup([open(PATH, "new", "old")]);
    await save({ key: "s", metaKey: true });
    expect(writes).toEqual([{ path: PATH, text: "new" }]);
  });

  it("saves what was typed last", async () => {
    setup([open(PATH, "one")]);
    type("one two");
    type("one two three");
    await save();
    expect(writes).toEqual([{ path: PATH, text: "one two three" }]);
    expect(files[0].saved).toBe("one two three");
  });

  it("writes Vietnamese text, emoji and Windows line ends byte for byte", async () => {
    const text = "// Tiếng Việt có dấu 🚀\r\nconst tên = \"Việt\";\r\n";
    const path = "C:\\Users\\Some User\\dự án/src/tệp tin.ts";
    setup([open(path, text, "")], path, "C:\\Users\\Some User\\dự án");
    await save();
    expect(request).toHaveBeenCalledWith("fs/writeFile", { path, dataBase64: textToB64(text) });
    expect(writes).toEqual([{ path, text }]);
  });

  it("saves an emptied file as an empty file", async () => {
    setup([open(PATH, "", "was here")]);
    await save();
    expect(request).toHaveBeenCalledWith("fs/writeFile", { path: PATH, dataBase64: "" });
    expect(files[0]).toEqual({ path: PATH, content: "", saved: "" });
  });

  it("writes nothing when there is nothing to save", async () => {
    setup([open(PATH, "same")]);
    await save();
    expect(request).not.toHaveBeenCalled();
    expect(status()).toBe("");
  });

  it("keeps the browser's own save dialog away, also when there is nothing to save", () => {
    setup([open(PATH, "same")]);
    expect(press({ key: "s", ctrlKey: true })).toBe(false);
    expect(press({ key: "s", metaKey: true })).toBe(false);
  });

  it.each([
    ["S without a modifier", { key: "s" }],
    ["Ctrl+Shift+S", { key: "s", ctrlKey: true, shiftKey: true }],
    ["Alt+S", { key: "s", altKey: true }],
    ["Ctrl+A", { key: "a", ctrlKey: true }],
  ])("leaves %s alone", async (_name, init) => {
    setup([open(PATH, "new", "old")]);
    let passedOn = false;
    await act(async () => {
      passedOn = press(init);
      await flush();
    });
    expect(passedOn).toBe(true);
    expect(request).not.toHaveBeenCalled();
    expect(status()).toBe("Unsaved · ⌘S");
  });

  it("saves only the file in front", async () => {
    const other = open("/work/app/src/other.ts", "also edited", "before");
    setup([other, open(PATH, "new", "old")], PATH);
    await save();
    expect(writes).toEqual([{ path: PATH, text: "new" }]);
    expect(files[0]).toEqual(other);
  });

  it("shows Saved for a second and a half", async () => {
    vi.useFakeTimers();
    setup([open(PATH, "new", "old")]);
    await act(async () => {
      press({ key: "s", ctrlKey: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(status()).toBe("Saved");
    await act(() => vi.advanceTimersByTimeAsync(1499));
    expect(status()).toBe("Saved");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(status()).toBe("");
  });

  it("keeps the edits made while the write was under way as unsaved", async () => {
    const write = deferred<unknown>();
    request.mockImplementation(() => write.promise);
    setup([open(PATH, "first", "old")]);
    act(() => void press({ key: "s", ctrlKey: true }));
    type("first and more");
    await act(async () => {
      write.resolve({});
      await flush();
    });
    expect(files[0]).toEqual({ path: PATH, content: "first and more", saved: "first" });
  });

  it("says why a save failed and keeps the file unsaved", async () => {
    writeFails = "disk full";
    setup([open(PATH, "new", "old")]);
    await save();
    expect(status()).toBe("Save failed: Error: disk full");
    expect(files[0]).toEqual({ path: PATH, content: "new", saved: "old" });
  });

  it("leaves the failure on screen instead of hiding it after a moment", async () => {
    vi.useFakeTimers();
    writeFails = "read-only file system";
    setup([open(PATH, "new", "old")]);
    await act(async () => {
      press({ key: "s", ctrlKey: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(status()).toBe("Save failed: Error: read-only file system");
  });

  it("saves on the next try after a failure", async () => {
    writeFails = "disk full";
    setup([open(PATH, "new", "old")]);
    await save();
    writeFails = null;
    await save();
    expect(writes).toEqual([{ path: PATH, text: "new" }]);
    expect(status()).toBe("Saved");
    expect(files[0].saved).toBe("new");
  });

  it("saves with Caps Lock on, when the key arrives as S", async () => {
    setup([open(PATH, "new", "old")]);
    await save({ key: "S", ctrlKey: true });
    expect(writes).toEqual([{ path: PATH, text: "new" }]);
    type("newer");
    await save({ key: "S", metaKey: true });
    expect(writes).toEqual([
      { path: PATH, text: "new" },
      { path: PATH, text: "newer" },
    ]);
  });

  it("keeps a failure on screen when the Saved of the save before it runs out", async () => {
    vi.useFakeTimers();
    setup([open(PATH, "one", "old")]);
    await act(async () => {
      press({ key: "s", ctrlKey: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(status()).toBe("Saved");
    await act(() => vi.advanceTimersByTimeAsync(1000));
    writeFails = "disk full";
    type("two");
    await act(async () => {
      press({ key: "s", ctrlKey: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(status()).toBe("Save failed: Error: disk full");
    // The first save's timer would have fired here.
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(status()).toBe("Save failed: Error: disk full");
  });

  it("shows the Saved of a second save for its own second and a half", async () => {
    vi.useFakeTimers();
    setup([open(PATH, "one", "old")]);
    await act(async () => {
      press({ key: "s", ctrlKey: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    type("two");
    await act(async () => {
      press({ key: "s", ctrlKey: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(() => vi.advanceTimersByTimeAsync(1499));
    expect(status()).toBe("Saved");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(status()).toBe("");
  });

  it("stops listening for the shortcut when the file is closed", async () => {
    const view = setup([open(PATH, "new", "old")]);
    view.unmount();
    let passedOn = false;
    await act(async () => {
      passedOn = press({ key: "s", ctrlKey: true });
      await flush();
    });
    expect(passedOn).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("Editor: copying the path", () => {
  const withClipboard = (writeText: (text: string) => Promise<void>) => {
    const spy = vi.fn(writeText);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: spy } });
    return spy;
  };

  it("names the file on the button", () => {
    setup();
    expect(copyButton().getAttribute("aria-label")).toBe("Copy the path of store.ts");
    expect(copyButton().getAttribute("title")).toBe("Copy the path");
    expect(copyIcon()).toBe("copy");
  });

  it("names a file whose path uses backslashes by its last part", () => {
    setup([open("C:\\work\\app\\src\\tệp tin.ts", "")], undefined, "C:\\work\\app");
    expect(copyButton().getAttribute("aria-label")).toBe("Copy the path of tệp tin.ts");
  });

  it("copies the path below the workspace and shows a tick", async () => {
    const writeText = withClipboard(async () => {});
    setup();
    await act(async () => {
      fireEvent.click(copyButton());
      await flush();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("src/lib/store.ts");
    expect(copyIcon()).toBe("check");
  });

  it("copies the full path of a file outside the workspace", async () => {
    const writeText = withClipboard(async () => {});
    setup([open("/etc/hosts", "")]);
    await act(async () => {
      fireEvent.click(copyButton());
      await flush();
    });
    expect(writeText).toHaveBeenCalledWith("/etc/hosts");
  });

  it("shows the copy icon again after a moment", async () => {
    vi.useFakeTimers();
    withClipboard(async () => {});
    setup();
    await act(async () => {
      fireEvent.click(copyButton());
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(copyIcon()).toBe("check");
    await act(() => vi.advanceTimersByTimeAsync(1199));
    expect(copyIcon()).toBe("check");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(copyIcon()).toBe("copy");
  });

  it("shows no tick when the clipboard refuses", async () => {
    const writeText = withClipboard(async () => {
      throw new Error("NotAllowedError");
    });
    setup();
    await act(async () => {
      fireEvent.click(copyButton());
      await flush();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(copyIcon()).toBe("copy");
  });

  it("does nothing where there is no clipboard", async () => {
    expect(navigator.clipboard).toBeUndefined();
    setup();
    await act(async () => {
      fireEvent.click(copyButton());
      await flush();
    });
    expect(copyIcon()).toBe("copy");
  });
});

describe("useReloadOnChange", () => {
  type Handler = (params: FsChangedNotification, method: string) => unknown;
  let changed: Handler;
  let off: ReturnType<typeof vi.fn>;

  function Watcher({ initial }: { initial: OpenFile[] }) {
    const [state, setState] = useState(initial);
    files = state;
    setFiles = setState;
    useReloadOnChange(state, setState);
    return null;
  }

  /** The server says these paths changed on disk. */
  const notify = (...changedPaths: string[]) =>
    act(async () => {
      await changed({ watchId: "ide-root", changedPaths }, "fs/changed");
    });

  const A = "/work/app/a.ts";
  const B = "/work/app/b.ts";

  beforeEach(() => {
    off = vi.fn();
    onNotification.mockImplementation((_method, cb) => {
      changed = cb as Handler;
      return off as unknown as () => void;
    });
  });

  it("listens for file changes once, however often the files change", () => {
    render(<Watcher initial={[open(A, "a")]} />);
    act(() => setFiles([open(A, "a"), open(B, "b")]));
    expect(onNotification).toHaveBeenCalledTimes(1);
    expect(onNotification.mock.calls[0][0]).toBe("fs/changed");
  });

  it("reads an open file again when it changes on disk", async () => {
    disk.set(A, "written by the agent");
    render(<Watcher initial={[open(A, "old")]} />);
    await notify(A);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("fs/readFile", { path: A });
    expect(files).toEqual([{ path: A, content: "written by the agent", saved: "written by the agent" }]);
  });

  it("reads a file on Windows again, where the server names it with backslashes", async () => {
    // The app opened it as the file tree joins it; `fs/changed` carries the server's own form.
    const opened = "C:\\work\\app/src/a.ts";
    disk.set(opened, "written by the agent");
    render(<Watcher initial={[open(opened, "old")]} />);
    await notify("C:\\work\\app\\src\\a.ts");
    expect(request).toHaveBeenCalledWith("fs/readFile", { path: opened });
    expect(files).toEqual([{ path: opened, content: "written by the agent", saved: "written by the agent" }]);
  });

  it("reads it again whatever the case of the drive and the folders in the notice", async () => {
    const opened = "C:\\Work\\App/a.ts";
    disk.set(opened, "new");
    render(<Watcher initial={[open(opened, "old")]} />);
    await notify("c:\\work\\app\\a.ts");
    expect(files).toEqual([{ path: opened, content: "new", saved: "new" }]);
  });

  it("does not take a file for another whose name differs only by case, off Windows", async () => {
    disk.set(A, "a");
    render(<Watcher initial={[open(A, "a")]} />);
    await notify("/work/app/A.ts");
    expect(request).not.toHaveBeenCalled();
  });

  it("leaves a file with unsaved edits alone, without even reading it", async () => {
    disk.set(A, "written by the agent");
    render(<Watcher initial={[open(A, "my edit", "old")]} />);
    await notify(A);
    expect(request).not.toHaveBeenCalled();
    expect(files).toEqual([{ path: A, content: "my edit", saved: "old" }]);
  });

  it("ignores changes to files that are not open", async () => {
    const before = [open(A, "a")];
    render(<Watcher initial={before} />);
    await notify("/work/app/elsewhere.ts", "/work/app");
    expect(request).not.toHaveBeenCalled();
    expect(files).toBe(before);
  });

  it("reads every open file a single notification names, and no other", async () => {
    const C = "/work/app/c.ts";
    disk.set(A, "a2").set(B, "b2").set(C, "c2");
    render(<Watcher initial={[open(A, "a1"), open(B, "b1"), open(C, "c1")]} />);
    await notify(A, C);
    expect(request.mock.calls.map(([, params]) => (params as { path: string }).path).sort()).toEqual([A, C]);
    expect(files).toEqual([open(A, "a2"), open(B, "b1"), open(C, "c2")]);
  });

  it("follows a file opened after the listener was set up", async () => {
    disk.set(B, "b2");
    render(<Watcher initial={[open(A, "a")]} />);
    act(() => setFiles((now) => [...now, open(B, "b1")]));
    await notify(B);
    expect(files).toEqual([open(A, "a"), open(B, "b2")]);
  });

  it("keeps what is shown when the file was deleted or cannot be read", async () => {
    disk.set(B, "b2");
    render(<Watcher initial={[open(A, "still here"), open(B, "b1")]} />);
    await notify(A, B);
    expect(files).toEqual([open(A, "still here"), open(B, "b2")]);
  });

  it("does not overwrite what the user typed while the file was being read", async () => {
    const read = deferred<{ dataBase64: string }>();
    request.mockImplementation(() => read.promise);
    render(<Watcher initial={[open(A, "old")]} />);
    let done!: Promise<unknown>;
    act(() => {
      done = Promise.resolve(changed({ watchId: "ide-root", changedPaths: [A] }, "fs/changed"));
    });
    act(() => setFiles([open(A, "typing…", "old")]));
    await act(async () => {
      read.resolve({ dataBase64: textToB64("written by the agent") });
      await done;
    });
    expect(files).toEqual([{ path: A, content: "typing…", saved: "old" }]);
  });

  it("does not bring back a file that was closed while it was being read", async () => {
    const read = deferred<{ dataBase64: string }>();
    request.mockImplementation(() => read.promise);
    render(<Watcher initial={[open(A, "old"), open(B, "b")]} />);
    let done!: Promise<unknown>;
    act(() => {
      done = Promise.resolve(changed({ watchId: "ide-root", changedPaths: [A] }, "fs/changed"));
    });
    act(() => setFiles([open(B, "b")]));
    await act(async () => {
      read.resolve({ dataBase64: textToB64("new") });
      await done;
    });
    expect(files).toEqual([open(B, "b")]);
  });

  it("stops listening when the pane goes away", () => {
    const view = render(<Watcher initial={[open(A, "a")]} />);
    expect(off).not.toHaveBeenCalled();
    view.unmount();
    expect(off).toHaveBeenCalledTimes(1);
  });
});
