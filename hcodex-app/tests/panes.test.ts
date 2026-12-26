import { beforeEach, describe, expect, it, vi } from "vitest";
import { PANE_KINDS, addPane, closeFilePanes, closePane, loadPanes, openFilePane, openPane, paneForKey, paneKeys, paneLabel, savePanes, setBrowserUrl, type PaneTab, type Panes } from "../src/lib/panes";

const changes: PaneTab = { id: "changes", kind: "changes" };
const files: PaneTab = { id: "files", kind: "files" };
const tasks: PaneTab = { id: "tasks", kind: "tasks" };
const agents: PaneTab = { id: "agents", kind: "agents" };
const terminal = (n: number): PaneTab => ({ id: `terminal-${n}`, kind: "terminal", n });
const browser = (n: number, url = ""): PaneTab => ({ id: `browser-${n}`, kind: "browser", n, url });
const file = (path: string): PaneTab => ({ id: `file:${path}`, kind: "file", path });

const panes = (active: string | null, ...tabs: PaneTab[]): Panes => ({ tabs, active });
const ids = (p: Panes) => p.tabs.map((t) => t.id);

/** What the app starts with when nothing was saved. */
const DEFAULT = panes("files", changes, files, terminal(1));

describe("openPane", () => {
  it("adds Changes, Files or Tasks at the end and brings it forward", () => {
    const next = openPane(panes("files", files), "tasks");
    expect(next).toEqual(panes("tasks", files, tasks));
  });

  it("only brings an open Changes, Files or Tasks tab forward, never a second one", () => {
    const before = panes("terminal-1", changes, files, terminal(1));
    const next = openPane(before, "changes", true);
    expect(next.active).toBe("changes");
    expect(next.tabs).toBe(before.tabs);
  });

  it("has one Agents tab, like Tasks", () => {
    const opened = openPane(panes("files", files), "agents", true);
    expect(opened).toEqual(panes("agents", files, agents));
    expect(openPane(panes("files", files, agents), "agents", true)).toEqual(panes("agents", files, agents));
  });

  it("opens the first terminal as terminal-1 when there is none", () => {
    expect(openPane(panes("files", files), "terminal")).toEqual(panes("terminal-1", files, terminal(1)));
  });

  it("reuses the last terminal for the shortcut", () => {
    const before = panes("files", terminal(1), files, terminal(2));
    const next = openPane(before, "terminal");
    expect(next.active).toBe("terminal-2");
    expect(next.tabs).toBe(before.tabs);
  });

  it("stays on the terminal already in front for the shortcut", () => {
    expect(openPane(panes("terminal-1", terminal(1), terminal(2)), "terminal").active).toBe("terminal-1");
  });

  it("adds another terminal from the + menu, numbered after the highest one", () => {
    const next = openPane(panes("terminal-1", terminal(1), terminal(2)), "terminal", true);
    expect(next).toEqual(panes("terminal-3", terminal(1), terminal(2), terminal(3)));
  });

  it("does not reuse the number of a closed terminal while a higher one is open", () => {
    expect(openPane(panes("terminal-3", terminal(3)), "terminal", true).active).toBe("terminal-4");
  });

  it("opens a browser tab with no address, numbered apart from terminals", () => {
    const next = openPane(panes("terminal-2", terminal(1), terminal(2)), "browser", true);
    expect(next.tabs[2]).toEqual({ id: "browser-1", kind: "browser", n: 1, url: "" });
    expect(next.active).toBe("browser-1");
  });

  it("leaves the panes it was given untouched", () => {
    const before = panes("files", files);
    openPane(before, "terminal", true);
    expect(before).toEqual(panes("files", files));
  });
});

describe("openFilePane", () => {
  it("adds a tab for the file and brings it forward", () => {
    expect(openFilePane(panes("files", files), "/work/a.ts")).toEqual(panes("file:/work/a.ts", files, file("/work/a.ts")));
  });

  it("brings the file's tab forward instead of opening it twice", () => {
    const before = panes("files", files, file("/work/a.ts"), file("/work/b.ts"));
    const next = openFilePane(before, "/work/a.ts");
    expect(next.active).toBe("file:/work/a.ts");
    expect(next.tabs).toBe(before.tabs);
  });

  it("brings the tab forward however the path is spelled this time", () => {
    const before = panes("files", files, file("C:\\work/src/a.ts"));
    for (const path of ["C:\\work\\src\\a.ts", "c:/Work/src/A.ts"]) {
      const next = openFilePane(before, path);
      expect(next.active).toBe("file:C:\\work/src/a.ts");
      expect(next.tabs).toBe(before.tabs);
    }
    // Where the disk tells the two apart, so does the app.
    expect(openFilePane(panes(null, file("/work/a.ts")), "/work/A.ts").tabs).toHaveLength(2);
  });

  it("keeps two files with the same name in different folders apart", () => {
    const next = openFilePane(openFilePane(panes(null), "C:\\work\\a\\index.ts"), "C:\\work\\b\\index.ts");
    expect(ids(next)).toEqual(["file:C:\\work\\a\\index.ts", "file:C:\\work\\b\\index.ts"]);
  });
});

describe("closePane", () => {
  it("moves to the right neighbour when the tab in front closes", () => {
    expect(closePane(panes("files", changes, files, terminal(1)), "files")).toEqual(panes("terminal-1", changes, terminal(1)));
  });

  it("moves to the left neighbour when the last tab closes in front", () => {
    expect(closePane(panes("terminal-1", changes, files, terminal(1)), "terminal-1")).toEqual(panes("files", changes, files));
  });

  it("leaves nothing in front after the only tab closes", () => {
    expect(closePane(panes("files", files), "files")).toEqual(panes(null));
  });

  it("keeps the tab in front when another one closes", () => {
    expect(closePane(panes("files", changes, files, terminal(1)), "changes")).toEqual(panes("files", files, terminal(1)));
  });

  it("returns the same panes for an id that is not open", () => {
    const before = panes("files", files);
    expect(closePane(before, "terminal-9")).toBe(before);
  });
});

describe("closeFilePanes", () => {
  it("closes every file tab and keeps the rest in order", () => {
    const next = closeFilePanes(panes("terminal-1", file("/a"), changes, file("/b"), terminal(1)));
    expect(next).toEqual(panes("terminal-1", changes, terminal(1)));
  });

  it("falls back to Files when a file was in front", () => {
    expect(closeFilePanes(panes("file:/a", changes, files, file("/a"))).active).toBe("files");
  });

  it("falls back to the first tab when a file was in front and Files is closed", () => {
    expect(closeFilePanes(panes("file:/a", terminal(2), file("/a"), changes)).active).toBe("terminal-2");
  });

  it("leaves nothing in front when only files were open", () => {
    expect(closeFilePanes(panes("file:/a", file("/a"), file("/b")))).toEqual(panes(null));
  });
});

describe("setBrowserUrl", () => {
  it("sets the address of that browser tab only", () => {
    const next = setBrowserUrl(panes("browser-2", browser(1, "http://localhost:3000/"), browser(2)), "browser-2", "https://example.com/");
    expect(next).toEqual(panes("browser-2", browser(1, "http://localhost:3000/"), browser(2, "https://example.com/")));
  });

  it("changes nothing for an id that is not a browser tab", () => {
    const before = panes("terminal-1", terminal(1), browser(1, "http://localhost:3000/"));
    expect(setBrowserUrl(before, "terminal-1", "https://example.com/")).toEqual(before);
    expect(setBrowserUrl(before, "browser-7", "https://example.com/")).toEqual(before);
  });
});

describe("addPane", () => {
  it("puts the tab at the end and leaves what is in front where it is", () => {
    expect(addPane(panes("terminal-1", files, terminal(1)), "agents")).toEqual(panes("terminal-1", files, terminal(1), agents));
  });

  it("changes nothing when the tab is there, in front or not", () => {
    const behind = panes("files", files, agents);
    expect(addPane(behind, "agents")).toBe(behind);
    const front = panes("agents", files, agents);
    expect(addPane(front, "agents")).toBe(front);
  });

  it("brings the tab forward only when nothing else is open", () => {
    expect(addPane(panes(null), "agents")).toEqual(panes("agents", agents));
  });
});

describe("paneLabel", () => {
  it("names the fixed tabs", () => {
    expect([changes, files, tasks].map(paneLabel)).toEqual(["Changes", "Files", "Tasks"]);
  });

  it("numbers every terminal but the first", () => {
    expect(paneLabel(terminal(1))).toBe("Terminal");
    expect(paneLabel(terminal(2))).toBe("Terminal 2");
  });

  it("shows the host and port of a browser tab's address", () => {
    expect(paneLabel(browser(1, "http://localhost:3000/dashboard?tab=1"))).toBe("localhost:3000");
    expect(paneLabel(browser(1, "https://docs.example.com/guide"))).toBe("docs.example.com");
  });

  it("says Browser for a tab with no address, a broken one, or one without a host", () => {
    expect(paneLabel(browser(1))).toBe("Browser");
    expect(paneLabel(browser(1, "not an address"))).toBe("Browser");
    expect(paneLabel(browser(1, "about:blank"))).toBe("Browser");
  });

  it("shows the file name of a POSIX path", () => {
    expect(paneLabel(file("/work/app/src/main.rs"))).toBe("main.rs");
  });

  it("shows the file name of a Windows path, with either separator", () => {
    expect(paneLabel(file("C:\\work\\app\\src\\main.rs"))).toBe("main.rs");
    expect(paneLabel(file("C:\\work\\app/src/main.rs"))).toBe("main.rs");
  });

  it("shows a path without a folder as it is", () => {
    expect(paneLabel(file("README.md"))).toBe("README.md");
  });
});

/** A `localStorage` holding `initial` under the app's key; `store` is what is in it now. */
function stubStorage(initial?: string) {
  const store = new Map<string, string>();
  if (initial !== undefined) store.set("hcodex.panes", initial);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  });
  return store;
}

describe("loadPanes", () => {
  it("starts with Changes, Files and one terminal, Files in front, when nothing was saved", () => {
    stubStorage();
    expect(loadPanes()).toEqual(DEFAULT);
  });

  it("starts with the default layout when what was saved is not JSON", () => {
    stubStorage("{tabs:");
    expect(loadPanes()).toEqual(DEFAULT);
  });

  it("starts with the default layout when what was saved is JSON of another shape", () => {
    for (const saved of ["null", "42", '"files"', "[]", "{}", '{"tabs":"files","active":"files"}']) {
      stubStorage(saved);
      expect(loadPanes(), saved).toEqual(DEFAULT);
    }
  });

  it("starts with the default layout when the store cannot be read at all", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("SecurityError");
      },
    });
    expect(loadPanes()).toEqual(DEFAULT);
  });

  it("restores the saved tabs in their order with the saved one in front", () => {
    const saved = panes("browser-2", terminal(3), tasks, browser(2, "http://localhost:5173/"), changes);
    stubStorage(JSON.stringify(saved));
    expect(loadPanes()).toEqual(saved);
  });

  it("restores a layout with every tab closed as empty, not as the default", () => {
    stubStorage(JSON.stringify(panes(null)));
    expect(loadPanes()).toEqual(panes(null));
  });

  it("drops file tabs: files belong to a workspace, not to the layout", () => {
    stubStorage(JSON.stringify(panes("files", file("/work/a.ts"), files, file("/work/b.ts"), terminal(1))));
    expect(loadPanes()).toEqual(panes("files", files, terminal(1)));
  });

  it("brings the first tab forward when the saved one is unknown or was a file", () => {
    stubStorage(JSON.stringify(panes("terminal-9", changes, terminal(1))));
    expect(loadPanes().active).toBe("changes");
    stubStorage(JSON.stringify(panes("file:/work/a.ts", file("/work/a.ts"), terminal(2), files)));
    expect(loadPanes().active).toBe("terminal-2");
  });

  it("starts with the default layout when two terminals or two browsers share a number", () => {
    stubStorage(JSON.stringify(panes("terminal-1", terminal(1), files, terminal(1))));
    expect(loadPanes()).toEqual(DEFAULT);
    stubStorage(JSON.stringify(panes("browser-2", browser(2, "http://a.test/"), browser(2, "http://b.test/"))));
    expect(loadPanes()).toEqual(DEFAULT);
  });

  it("keeps one of a fixed tab saved twice", () => {
    stubStorage(JSON.stringify(panes("files", files, changes, files)));
    expect(loadPanes()).toEqual(panes("files", files, changes));
  });

  it("builds each id from the kind and number, whatever id was saved", () => {
    stubStorage(JSON.stringify({ tabs: [{ id: "x", kind: "terminal", n: 4 }, { id: "terminal-4", kind: "files" }], active: "terminal-4" }));
    expect(loadPanes()).toEqual(panes("terminal-4", terminal(4), files));
  });

  it("skips entries it does not understand and keeps the rest", () => {
    const tabs = [null, "files", { kind: "settings" }, { kind: "terminal" }, { kind: "terminal", n: "2" }, { kind: "terminal", n: 1.5 }, { kind: "browser", n: 1, url: 7 }, files];
    stubStorage(JSON.stringify({ tabs, active: "files" }));
    expect(loadPanes()).toEqual(panes("files", browser(1, ""), files));
  });
});

describe("savePanes", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = stubStorage();
  });

  it("saves the layout without file tabs, with Files in front if a file was", () => {
    savePanes(panes("file:/work/a.ts", changes, files, file("/work/a.ts"), browser(1, "http://localhost:3000/")));
    expect(JSON.parse(store.get("hcodex.panes")!)).toEqual(panes("files", changes, files, browser(1, "http://localhost:3000/")));
  });

  it("is read back by loadPanes as the same layout", () => {
    const layout = panes("terminal-2", tasks, terminal(2), browser(3, "https://example.com/"), terminal(5));
    savePanes(layout);
    expect(loadPanes()).toEqual(layout);
  });

  it("does not throw when the store refuses the write", () => {
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    expect(() => savePanes(DEFAULT)).not.toThrow();
  });
});

describe("paneForKey", () => {
  const key = (k: string, held: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
    key: k,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...held,
  });

  it("takes ⌘ on a Mac and leaves Ctrl to the shell", () => {
    expect(paneForKey(key("j", { metaKey: true }), false)?.kind).toBe("terminal");
    expect(paneForKey(key("D", { metaKey: true, shiftKey: true }), false)?.kind).toBe("changes");
    expect(paneForKey(key("j", { ctrlKey: true }), false)).toBeUndefined();
    expect(paneForKey(key("D", { ctrlKey: true, shiftKey: true }), false)).toBeUndefined();
  });

  it("takes Ctrl on Windows, whose keyboard has no ⌘", () => {
    expect(paneForKey(key("j", { ctrlKey: true }), true)?.kind).toBe("terminal");
    expect(paneForKey(key("D", { ctrlKey: true, shiftKey: true }), true)?.kind).toBe("changes");
    expect(paneForKey(key("F", { ctrlKey: true, shiftKey: true }), true)?.kind).toBe("files");
    expect(paneForKey(key("T", { ctrlKey: true, shiftKey: true }), true)?.kind).toBe("tasks");
    expect(paneForKey(key("A", { ctrlKey: true, shiftKey: true }), true)?.kind).toBe("agents");
    expect(paneForKey(key("B", { ctrlKey: true, shiftKey: true }), true)?.kind).toBe("browser");
  });

  it("does not take the ⊞ key on Windows, alone or with Ctrl", () => {
    expect(paneForKey(key("j", { metaKey: true }), true)).toBeUndefined();
    expect(paneForKey(key("j", { metaKey: true, ctrlKey: true }), true)).toBeUndefined();
  });

  it("needs ⇧ where the shortcut has it and its absence where it has not, on both", () => {
    for (const windows of [false, true]) {
      const mod = windows ? { ctrlKey: true } : { metaKey: true };
      expect(paneForKey(key("d", mod), windows)).toBeUndefined();
      expect(paneForKey(key("J", { ...mod, shiftKey: true }), windows)).toBeUndefined();
    }
  });

  it("ignores Alt held with the modifier, a bare key, and a key that is no shortcut", () => {
    expect(paneForKey(key("j", { ctrlKey: true, altKey: true }), true)).toBeUndefined();
    expect(paneForKey(key("j", { metaKey: true, altKey: true }), false)).toBeUndefined();
    expect(paneForKey(key("j"), true)).toBeUndefined();
    expect(paneForKey(key("k", { ctrlKey: true }), true)).toBeUndefined();
  });
});

describe("paneKeys", () => {
  it("writes a shortcut the way the keyboard at hand does", () => {
    const of = (kind: string) => PANE_KINDS.find((p) => p.kind === kind)!;
    expect(paneKeys(of("changes"), false)).toBe("⇧⌘D");
    expect(paneKeys(of("terminal"), false)).toBe("⌘J");
    expect(paneKeys(of("changes"), true)).toBe("Ctrl+Shift+D");
    expect(paneKeys(of("terminal"), true)).toBe("Ctrl+J");
  });

  it("names a key that paneForKey takes, for every pane", () => {
    for (const p of PANE_KINDS) {
      const press = { key: p.shift ? p.key.toUpperCase() : p.key, metaKey: false, ctrlKey: true, altKey: false, shiftKey: p.shift };
      expect(paneForKey(press, true)).toBe(p);
      expect(paneKeys(p, true)).toBe(`Ctrl+${p.shift ? "Shift+" : ""}${p.key.toUpperCase()}`);
    }
  });
});
