// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rpc", () => ({
  rpc: { request: vi.fn(), notify: vi.fn(), onNotification: vi.fn(), onServerRequest: vi.fn(), onLog: vi.fn(), onExit: vi.fn() },
}));
// An icon is told apart by its name here, not by its path data.
vi.mock("../src/components/Icon", () => ({
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
  FileIcon: ({ name }: { name: string }) => <i data-file-icon={name} />,
}));

import { act, fireEvent, flush, render, screen } from "./dom";
import { FileTree, type TreeChanges } from "../src/components/FileTree";
import { useTreeMemory } from "../src/lib/paneMemory";
import type { FileStatus } from "../src/lib/diff";
import { shCommand } from "../src/lib/platform";
import { rpc } from "../src/lib/rpc";
import type { CommandExecResponse } from "../src/protocol/v2/CommandExecResponse";
import type { FsReadDirectoryEntry } from "../src/protocol/v2/FsReadDirectoryEntry";

const request = vi.mocked(rpc.request);

const ROOT = "/work/app";
const NO_CHANGES: TreeChanges = { files: new Map(), dirs: new Set() };

const dir = (fileName: string): FsReadDirectoryEntry => ({ fileName, isDirectory: true, isFile: false });
const file = (fileName: string): FsReadDirectoryEntry => ({ fileName, isDirectory: false, isFile: true });
const exec = (stdout: string): CommandExecResponse => ({ exitCode: 0, stdout, stderr: "" });
const changes = (files: Record<string, FileStatus>, dirs: string[] = []): TreeChanges => ({ files: new Map(Object.entries(files)), dirs: new Set(dirs) });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The folders of the host, by path. A path that is not here cannot be read. */
let disk: Record<string, FsReadDirectoryEntry[]>;
/** What the file list of a workspace answers, by workspace folder. */
let listing: (cwd: string) => Promise<CommandExecResponse>;

type Props = { root: string; version: number; changes: TreeChanges };

function setup(over: Partial<Props> = {}) {
  const props: Props = { root: ROOT, version: 0, changes: NO_CHANGES, ...over };
  const onOpen = vi.fn();
  const view = render(<FileTree {...props} onOpen={onOpen} />);
  return { onOpen, view, show: (next: Partial<Props>) => view.rerender(<FileTree {...props} {...next} onOpen={onOpen} />) };
}

/** Lets the requests under way answer and the tree take them in. */
const settle = () => act(flush);

const rows = () => Array.from(document.querySelectorAll<HTMLElement>(".tree-row"));
const names = () => rows().map((r) => r.querySelector(".ellipsis")!.textContent);
const row = (name: string) => {
  const found = rows().find((r) => r.querySelector(".ellipsis")!.textContent === name);
  if (!found) throw new Error(`no row "${name}" among ${JSON.stringify(names())}`);
  return found;
};
const badge = (name: string) => row(name).querySelector(".tree-badge");
const reads = () => request.mock.calls.filter(([method]) => method === "fs/readDirectory").map(([, params]) => (params as { path: string }).path);
const lists = () => request.mock.calls.filter(([method]) => method === "command/exec").map(([, params]) => params as { command: string[]; cwd: string });

const box = () => screen.getByLabelText("Search files") as HTMLInputElement;
const clearButton = () => screen.queryByRole("button", { name: "Clear the search" });
const hint = () => document.querySelector(".tree > .muted.pad")?.textContent ?? null;
const selectedNames = () =>
  rows()
    .filter((r) => r.classList.contains("selected"))
    .map((r) => r.querySelector(".ellipsis")!.textContent);
/** Type into the search box and let the file list answer. */
const find = async (query: string) => {
  fireEvent.change(box(), { target: { value: query } });
  await settle();
};
const key = (name: string) => fireEvent.keyDown(box(), { key: name });

beforeEach(() => {
  disk = {
    "/work/app": [file("README.md"), dir("src"), file("package.json"), dir("docs"), dir(".git"), dir("node_modules"), dir("target"), file(".gitignore")],
    "/work/app/src": [dir("lib"), file("main.ts"), file("App.tsx")],
    "/work/app/src/lib": [file("store.ts")],
    "/work/app/docs": [],
  };
  listing = async () => exec(["README.md", "package.json", "src/main.ts", "src/App.tsx", "src/lib/store.ts", "docs/guides/store.md", ""].join("\n"));
  request.mockImplementation((async (method: string, params: { path: string; cwd: string }) => {
    if (method === "fs/readDirectory") {
      if (!disk[params.path]) throw new Error(`No such directory: ${params.path}`);
      return { entries: disk[params.path] };
    }
    if (method === "command/exec") return listing(params.cwd);
    throw new Error(`unexpected request ${method}`);
  }) as typeof rpc.request);
});

describe("FileTree: no workspace", () => {
  it("says there is no folder and asks the server nothing", async () => {
    setup({ root: "" });
    await settle();
    expect(document.querySelector(".empty")?.textContent).toBe("No workspace folder.");
    expect(screen.queryByLabelText("Search files")).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
});

describe("FileTree: the tree", () => {
  it("reads the workspace folder once and lists it under its name", async () => {
    setup();
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("fs/readDirectory", { path: "/work/app" });
    expect(names()[0]).toBe("app");
  });

  it("lists folders first, then files, each in alphabetical order", async () => {
    setup();
    await settle();
    expect(names()).toEqual(["app", "docs", "src", ".gitignore", "package.json", "README.md"]);
  });

  it("leaves out .git, node_modules and target", async () => {
    setup();
    await settle();
    for (const hidden of [".git", "node_modules", "target"]) expect(names()).not.toContain(hidden);
  });

  it("shows the workspace folder open and the folders in it closed", async () => {
    setup();
    await settle();
    expect(row("app").querySelector(".caret")!.classList.contains("open")).toBe(true);
    expect(row("app").querySelector("[data-icon='folderOpen']")).not.toBeNull();
    expect(row("src").querySelector(".caret")!.classList.contains("open")).toBe(false);
    expect(row("src").querySelector("[data-icon='folder']")).not.toBeNull();
  });

  it("shows only the workspace's name until its content has been read", () => {
    setup();
    expect(names()).toEqual(["app"]);
  });

  it.each([
    ["C:\\Users\\Some User\\dự án", "dự án"],
    ["/home/người dùng/việc làm", "việc làm"],
    ["/", "/"],
    ["C:\\", "C:\\"],
  ])("names the workspace %s as %s", async (root, name) => {
    disk[root] = [];
    setup({ root });
    await settle();
    expect(names()).toEqual([name]);
    expect(reads()).toEqual([root]);
  });

  it("comes back with the folders and the search it had, when the pane around it keeps them", async () => {
    let shown = true;
    function Pane() {
      const memory = useTreeMemory(ROOT);
      return shown ? <FileTree root={ROOT} memory={memory} onOpen={() => {}} version={0} changes={NO_CHANGES} /> : null;
    }
    const view = render(<Pane />);
    await settle();
    fireEvent.click(row("src"));
    await settle();
    fireEvent.click(row("lib"));
    await settle();
    shown = false;
    view.rerender(<Pane />);
    expect(rows()).toHaveLength(0);
    shown = true;
    view.rerender(<Pane />);
    await settle();
    await settle();
    await settle();
    expect(names()).toEqual(["app", "docs", "src", "lib", "store.ts", "App.tsx", "main.ts", ".gitignore", "package.json", "README.md"]);
  });

  it("shuts the folders below a folder that is shut, so it opens again with a short list", async () => {
    setup();
    await settle();
    for (const name of ["src", "lib", "src", "src"]) {
      fireEvent.click(row(name));
      await settle();
    }
    expect(row("src").querySelector(".caret")!.classList.contains("open")).toBe(true);
    expect(names()).not.toContain("store.ts");
  });

  it("does not read a folder before it is opened", async () => {
    setup();
    await settle();
    expect(reads()).toEqual(["/work/app"]);
  });

  it("reads a folder when it is clicked and lists its content below it", async () => {
    setup();
    await settle();
    fireEvent.click(row("src"));
    await settle();
    expect(reads()).toEqual(["/work/app", "/work/app/src"]);
    expect(names()).toEqual(["app", "docs", "src", "lib", "App.tsx", "main.ts", ".gitignore", "package.json", "README.md"]);
    expect(row("src").querySelector(".caret")!.classList.contains("open")).toBe(true);
    expect(row("src").querySelector("[data-icon='folderOpen']")).not.toBeNull();
  });

  it("indents each level by the same step", async () => {
    setup();
    await settle();
    fireEvent.click(row("src"));
    await settle();
    fireEvent.click(row("lib"));
    await settle();
    const indent = (name: string) => row(name).style.paddingLeft;
    expect(indent("app")).toBe("6px");
    expect(indent("src")).toBe("20px");
    expect(indent("README.md")).toBe("20px");
    expect(indent("lib")).toBe("34px");
    expect(indent("main.ts")).toBe("34px");
    expect(indent("store.ts")).toBe("48px");
  });

  it("closes an open folder on a second click", async () => {
    setup();
    await settle();
    fireEvent.click(row("src"));
    await settle();
    fireEvent.click(row("src"));
    expect(names()).toEqual(["app", "docs", "src", ".gitignore", "package.json", "README.md"]);
    expect(row("src").querySelector("[data-icon='folder']")).not.toBeNull();
    // Closing reads nothing.
    expect(reads()).toEqual(["/work/app", "/work/app/src"]);
  });

  it("reads a folder again each time it is opened, so new files show", async () => {
    setup();
    await settle();
    fireEvent.click(row("src"));
    await settle();
    fireEvent.click(row("src"));
    disk["/work/app/src"] = [...disk["/work/app/src"], file("new.ts")];
    fireEvent.click(row("src"));
    await settle();
    expect(reads()).toEqual(["/work/app", "/work/app/src", "/work/app/src"]);
    expect(names()).toContain("new.ts");
  });

  it("closes the whole tree from the workspace's row", async () => {
    setup();
    await settle();
    fireEvent.click(row("app"));
    expect(names()).toEqual(["app"]);
    expect(row("app").querySelector(".caret")!.classList.contains("open")).toBe(false);
  });

  it("shows an empty folder as open with nothing in it", async () => {
    setup();
    await settle();
    fireEvent.click(row("docs"));
    await settle();
    expect(row("docs").querySelector(".caret")!.classList.contains("open")).toBe(true);
    expect(names()).toEqual(["app", "docs", "src", ".gitignore", "package.json", "README.md"]);
  });

  it("keeps a very long name in one row", async () => {
    const long = `${"tên-rất-dài-".repeat(30)}.md`;
    disk["/work/app"] = [file(long)];
    setup();
    await settle();
    expect(names()).toEqual(["app", long]);
  });
});

describe("FileTree: opening a file", () => {
  it("opens a file of the workspace folder by its full path", async () => {
    const { onOpen } = setup();
    await settle();
    fireEvent.click(row("README.md"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("/work/app/README.md");
  });

  it("opens a file two folders down by its full path", async () => {
    const { onOpen } = setup();
    await settle();
    fireEvent.click(row("src"));
    await settle();
    fireEvent.click(row("lib"));
    await settle();
    fireEvent.click(row("store.ts"));
    expect(onOpen).toHaveBeenCalledWith("/work/app/src/lib/store.ts");
  });

  it("does not open anything when a folder is clicked", async () => {
    const { onOpen } = setup();
    await settle();
    fireEvent.click(row("src"));
    await settle();
    fireEvent.click(row("app"));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("builds the path of a Windows workspace with a slash after the folder", async () => {
    const root = "C:\\Users\\Some User\\dự án";
    disk[root] = [dir("tài liệu"), file("ghi chú.md")];
    disk[`${root}/tài liệu`] = [file("báo cáo quý 4.docx")];
    const { onOpen } = setup({ root });
    await settle();
    fireEvent.click(row("ghi chú.md"));
    expect(onOpen).toHaveBeenLastCalledWith("C:\\Users\\Some User\\dự án/ghi chú.md");
    fireEvent.click(row("tài liệu"));
    await settle();
    expect(reads()).toEqual([root, "C:\\Users\\Some User\\dự án/tài liệu"]);
    fireEvent.click(row("báo cáo quý 4.docx"));
    expect(onOpen).toHaveBeenLastCalledWith("C:\\Users\\Some User\\dự án/tài liệu/báo cáo quý 4.docx");
  });

  it.each([
    ["/", "/etc"],
    ["C:\\", "C:\\etc"],
    ["/work/app/", "/work/app/etc"],
  ])("adds no second separator below %s", async (root, child) => {
    disk[root] = [dir("etc"), file("hosts")];
    disk[child] = [];
    const { onOpen } = setup({ root });
    await settle();
    fireEvent.click(row("hosts"));
    expect(onOpen).toHaveBeenCalledWith(`${root}hosts`);
    fireEvent.click(row("etc"));
    await settle();
    expect(reads()).toEqual([root, child]);
  });

  it("marks no row while nothing is being searched", async () => {
    setup();
    await settle();
    expect(selectedNames()).toEqual([]);
  });
});

describe("FileTree: uncommitted changes", () => {
  it("marks added, modified and deleted files with their letter", async () => {
    setup({ changes: changes({ "/work/app/README.md": "modified", "/work/app/package.json": "added", "/work/app/.gitignore": "deleted" }) });
    await settle();
    expect(badge("README.md")?.textContent).toBe("M");
    expect(badge("package.json")?.textContent).toBe("A");
    expect(badge(".gitignore")?.textContent).toBe("D");
    expect(badge("README.md")!.classList.contains("modified")).toBe(true);
    expect(row("package.json").classList.contains("added")).toBe(true);
    expect(row(".gitignore").classList.contains("deleted")).toBe(true);
  });

  it("puts a dot on every folder that contains a change", async () => {
    setup({ changes: changes({ "/work/app/src/main.ts": "modified" }, ["/work/app", "/work/app/src"]) });
    await settle();
    expect(badge("app")?.classList.contains("dot")).toBe(true);
    expect(badge("src")?.getAttribute("title")).toBe("Contains uncommitted changes");
    expect(badge("docs")).toBeNull();
  });

  it("marks nothing in a clean workspace", async () => {
    setup();
    await settle();
    expect(document.querySelector(".tree-badge")).toBeNull();
  });

  it("follows the changes it is given later", async () => {
    const { show } = setup();
    await settle();
    show({ changes: changes({ "/work/app/README.md": "modified" }, ["/work/app"]) });
    expect(badge("README.md")?.textContent).toBe("M");
    expect(badge("app")).not.toBeNull();
    // New marks are no reason to read the folder again.
    expect(reads()).toEqual(["/work/app"]);
  });
});

describe("FileTree: a folder that cannot be read", () => {
  it("shows the reason below the folder and keeps the rest of the tree", async () => {
    delete disk["/work/app/src"];
    setup();
    await settle();
    fireEvent.click(row("src"));
    await settle();
    expect(row("src").parentElement!.querySelector(".muted.tiny")?.textContent).toBe("Error: No such directory: /work/app/src");
    expect(names()).toEqual(["app", "docs", "src", ".gitignore", "package.json", "README.md"]);
  });

  it("shows the reason in place of the tree when the workspace folder itself cannot be read", async () => {
    setup({ root: "/gone" });
    await settle();
    expect(names()).toEqual(["gone"]);
    expect(document.querySelector(".tree .muted.tiny")?.textContent).toBe("Error: No such directory: /gone");
  });

  it("lists the folder once it can be read again", async () => {
    const { show } = setup({ root: "/gone" });
    await settle();
    disk["/gone"] = [file("back.txt")];
    show({ root: "/gone", version: 1 });
    await settle();
    expect(document.querySelector(".tree .muted.tiny")).toBeNull();
    expect(names()).toEqual(["gone", "back.txt"]);
  });

  it("shows the reason instead of what was listed before, when a folder stops being readable", async () => {
    const { show } = setup();
    await settle();
    delete disk["/work/app"];
    show({ version: 1 });
    await settle();
    expect(names()).toEqual(["app"]);
    expect(document.querySelector(".tree .muted.tiny")?.textContent).toBe("Error: No such directory: /work/app");
  });
});

describe("FileTree: changes on disk", () => {
  it("reads every open folder again when the workspace changes, and no closed one", async () => {
    const { show } = setup();
    await settle();
    fireEvent.click(row("src"));
    await settle();
    request.mockClear();
    disk["/work/app"] = [...disk["/work/app"], file("CHANGELOG.md")];
    disk["/work/app/src"] = [file("main.ts")];
    show({ version: 1 });
    await settle();
    expect(reads().sort()).toEqual(["/work/app", "/work/app/src"]);
    expect(names()).toContain("CHANGELOG.md");
    expect(names()).not.toContain("App.tsx");
    expect(names()).not.toContain("lib");
  });

  it("keeps a folder open across a reread", async () => {
    const { show } = setup();
    await settle();
    fireEvent.click(row("src"));
    await settle();
    show({ version: 1 });
    await settle();
    expect(row("src").querySelector(".caret")!.classList.contains("open")).toBe(true);
    expect(names()).toContain("main.ts");
  });

  it("reads nothing again for a render that changes nothing on disk", async () => {
    const { show } = setup();
    await settle();
    show({});
    await settle();
    expect(reads()).toEqual(["/work/app"]);
  });
});

describe("FileTree: search", () => {
  it("asks for the file list of the workspace with the first letter typed", async () => {
    setup();
    await settle();
    await find("s");
    expect(lists()).toHaveLength(1);
    const { command } = lists()[0];
    expect(command).toEqual(shCommand(command[2]));
    expect(command[2]).toContain("git -c core.quotepath=off ls-files -co --exclude-standard");
    expect(request).toHaveBeenLastCalledWith("command/exec", {
      command,
      cwd: "/work/app",
      timeoutMs: 15000,
      outputBytesCap: 4_000_000,
      env: { GIT_OPTIONAL_LOCKS: "0" },
    });
  });

  it("does not ask for the file list before anybody searches", async () => {
    setup();
    await settle();
    expect(lists()).toHaveLength(0);
  });

  it("says that the list is being read until it arrives", async () => {
    const slow = deferred<CommandExecResponse>();
    listing = () => slow.promise;
    setup();
    await find("store");
    expect(hint()).toBe("Reading the file list…");
    expect(rows()).toHaveLength(0);
    await act(async () => {
      slow.resolve(exec("src/lib/store.ts\n"));
      await flush();
    });
    expect(hint()).toBeNull();
    expect(names()).toEqual(["store.ts"]);
  });

  it("replaces the tree with the files whose path contains what was typed", async () => {
    setup();
    await find("store");
    expect(names()).toEqual(["store.ts", "store.md"]);
    expect(rows().map((r) => r.querySelector(".tree-dir")!.textContent)).toEqual(["src/lib", "docs/guides"]);
    expect(rows().map((r) => r.getAttribute("title"))).toEqual(["src/lib/store.ts", "docs/guides/store.md"]);
    expect(document.querySelector(".caret")).toBeNull();
  });

  it("shows no folder for a file at the top of the workspace", async () => {
    setup();
    await find("readme");
    expect(names()).toEqual(["README.md"]);
    expect(row("README.md").querySelector(".tree-dir")!.textContent).toBe("");
  });

  it("finds a file by words from different parts of its path, in any order", async () => {
    setup();
    await find("store src");
    expect(names()).toEqual(["store.ts"]);
  });

  it("finds Vietnamese names and names with spaces", async () => {
    listing = async () => exec("tài liệu/báo cáo quý 4.md\nsrc/main.ts\n");
    setup();
    await find("báo cáo");
    expect(names()).toEqual(["báo cáo quý 4.md"]);
    expect(row("báo cáo quý 4.md").querySelector(".tree-dir")!.textContent).toBe("tài liệu");
  });

  it("says when no file matches", async () => {
    setup();
    await find("zzz");
    expect(rows()).toHaveLength(0);
    expect(hint()).toBe("No file matches.");
  });

  it("says when the workspace has no files at all", async () => {
    listing = async () => exec("");
    setup();
    await find("a");
    expect(hint()).toBe("No file matches.");
  });

  it("shows why the list could not be read", async () => {
    listing = async () => {
      throw new Error("command timed out");
    };
    setup();
    await find("store");
    expect(hint()).toBe("Error: command timed out");
  });

  it("reads the list once, however much is typed", async () => {
    setup();
    await find("s");
    await find("st");
    await find("store");
    expect(lists()).toHaveLength(1);
    expect(names()).toEqual(["store.ts", "store.md"]);
  });

  it("does not take spaces alone for a search", async () => {
    setup();
    await settle();
    await find("   ");
    expect(lists()).toHaveLength(0);
    expect(names()[0]).toBe("app");
    expect(clearButton()).toBeNull();
  });

  it("opens a result by its full path on a click", async () => {
    const { onOpen } = setup();
    await find("store");
    fireEvent.click(row("store.md"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("/work/app/docs/guides/store.md");
  });

  it("opens a result of a Windows workspace below the folder as given", async () => {
    const root = "C:\\Users\\Some User\\dự án";
    disk[root] = [];
    listing = async () => exec("tài liệu/ghi chú.md\n");
    const { onOpen } = setup({ root });
    await find("ghi");
    expect(lists()[0].cwd).toBe(root);
    fireEvent.click(row("ghi chú.md"));
    expect(onOpen).toHaveBeenCalledWith("C:\\Users\\Some User\\dự án/tài liệu/ghi chú.md");
  });

  it("marks a result that has uncommitted changes", async () => {
    setup({ changes: changes({ "/work/app/src/lib/store.ts": "modified", "/work/app/docs/guides/store.md": "added" }) });
    await find("store");
    expect(badge("store.ts")?.textContent).toBe("M");
    expect(badge("store.md")?.textContent).toBe("A");
    expect(badge("store.md")!.classList.contains("added")).toBe(true);
  });

  it("shows no more than eighty results", async () => {
    listing = async () => exec(Array.from({ length: 200 }, (_, i) => `src/file-${i}.ts`).join("\n"));
    setup();
    await find("file");
    expect(rows()).toHaveLength(80);
  });
});

describe("FileTree: search with the keyboard", () => {
  it("starts on the first result", async () => {
    setup();
    await find("store");
    expect(selectedNames()).toEqual(["store.ts"]);
  });

  it("opens the result in front with Enter", async () => {
    const { onOpen } = setup();
    await find("store");
    key("Enter");
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("/work/app/src/lib/store.ts");
  });

  it("moves down and up with the arrow keys, keeping the cursor in the box", async () => {
    setup();
    await find("s");
    const all = names();
    expect(all.length).toBeGreaterThan(2);
    // false: the key was kept, so the text cursor does not jump to the start or the end.
    expect(key("ArrowDown")).toBe(false);
    expect(selectedNames()).toEqual([all[1]]);
    expect(key("ArrowDown")).toBe(false);
    expect(selectedNames()).toEqual([all[2]]);
    expect(key("ArrowUp")).toBe(false);
    expect(selectedNames()).toEqual([all[1]]);
  });

  it("stops at the first and at the last result", async () => {
    setup();
    await find("store");
    key("ArrowUp");
    expect(selectedNames()).toEqual(["store.ts"]);
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowDown");
    expect(selectedNames()).toEqual(["store.md"]);
  });

  it("opens the result the arrows moved to", async () => {
    const { onOpen } = setup();
    await find("store");
    key("ArrowDown");
    key("Enter");
    expect(onOpen).toHaveBeenCalledWith("/work/app/docs/guides/store.md");
  });

  it("moves to the result under the mouse", async () => {
    const { onOpen } = setup();
    await find("store");
    fireEvent.mouseEnter(row("store.md"));
    expect(selectedNames()).toEqual(["store.md"]);
    key("Enter");
    expect(onOpen).toHaveBeenCalledWith("/work/app/docs/guides/store.md");
  });

  it("goes back to the first result when the search text changes", async () => {
    setup();
    await find("s");
    key("ArrowDown");
    key("ArrowDown");
    await find("st");
    expect(selectedNames()).toEqual([names()[0]]);
  });

  it("opens nothing with Enter when nothing matches", async () => {
    const { onOpen } = setup();
    await find("zzz");
    key("Enter");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("leaves other keys to the text box", async () => {
    setup();
    await find("store");
    expect(key("Home")).toBe(true);
    expect(key("a")).toBe(true);
    expect(selectedNames()).toEqual(["store.ts"]);
  });
});

describe("FileTree: leaving the search", () => {
  it("offers a button to clear the search only while there is one", async () => {
    setup();
    await settle();
    expect(clearButton()).toBeNull();
    await find("store");
    expect(clearButton()).not.toBeNull();
  });

  it("goes back to the tree from the clear button", async () => {
    setup();
    await settle();
    await find("store");
    fireEvent.click(clearButton()!);
    await settle();
    expect(box().value).toBe("");
    expect(names()[0]).toBe("app");
    expect(names()).toContain("README.md");
    expect(clearButton()).toBeNull();
  });

  it("goes back to the tree with Escape", async () => {
    setup();
    await settle();
    await find("store");
    key("Escape");
    await settle();
    expect(box().value).toBe("");
    expect(names()[0]).toBe("app");
  });

  it("reads the file list again for the next search, answering from the old list meanwhile", async () => {
    setup();
    await find("store");
    key("Escape");
    const slow = deferred<CommandExecResponse>();
    listing = () => slow.promise;
    await find("main");
    expect(lists()).toHaveLength(2);
    expect(names()).toEqual(["main.ts"]);
    await act(async () => {
      slow.resolve(exec("src/main.ts\nsrc/main.test.ts\n"));
      await flush();
    });
    expect(names()).toEqual(["main.ts", "main.test.ts"]);
  });
});

describe("FileTree: search while the workspace changes", () => {
  it("reads the file list again when files come or go", async () => {
    const { show } = setup();
    await find("store");
    listing = async () => exec("src/lib/store.ts\nsrc/lib/store.test.ts\n");
    show({ version: 1 });
    await settle();
    expect(lists()).toHaveLength(2);
    expect(names()).toEqual(["store.ts", "store.test.ts"]);
  });

  it("does not read the file list for a change on disk while nobody searches", async () => {
    const { show } = setup();
    await settle();
    show({ version: 1 });
    await settle();
    expect(lists()).toHaveLength(0);
  });

  it("keeps the results it has when a reread fails", async () => {
    const { show } = setup();
    await find("store");
    listing = async () => {
      throw new Error("command timed out");
    };
    show({ version: 1 });
    await settle();
    expect(names()).toEqual(["store.ts", "store.md"]);
  });

  it("drops the failure once the list can be read again", async () => {
    listing = async () => {
      throw new Error("command timed out");
    };
    const { show } = setup();
    await find("zzz");
    expect(hint()).toBe("Error: command timed out");
    listing = async () => exec("src/main.ts\n");
    show({ version: 1 });
    await settle();
    expect(hint()).toBe("No file matches.");
  });

  it("forgets the old workspace's files and reads the new workspace's", async () => {
    disk["/work/other"] = [];
    const slow = deferred<CommandExecResponse>();
    const { show } = setup();
    await find("store");
    listing = () => slow.promise;
    show({ root: "/work/other" });
    await settle();
    expect(lists().map((l) => l.cwd)).toEqual(["/work/app", "/work/other"]);
    expect(rows()).toHaveLength(0);
    expect(hint()).toBe("Reading the file list…");
    await act(async () => {
      slow.resolve(exec("lib/restore.rs\n"));
      await flush();
    });
    expect(names()).toEqual(["restore.rs"]);
  });

  it("ignores a file list that arrives for the workspace it has left", async () => {
    disk["/work/other"] = [];
    const old = deferred<CommandExecResponse>();
    listing = (cwd) => (cwd === "/work/app" ? old.promise : Promise.resolve(exec("lib/restore.rs\n")));
    const { show, onOpen } = setup();
    await find("store");
    show({ root: "/work/other" });
    await settle();
    await act(async () => {
      old.resolve(exec("src/lib/store.ts\n"));
      await flush();
    });
    expect(names()).toEqual(["restore.rs"]);
    key("Enter");
    expect(onOpen).toHaveBeenCalledWith("/work/other/lib/restore.rs");
  });
});
