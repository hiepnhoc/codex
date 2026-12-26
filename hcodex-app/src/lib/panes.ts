/** The tabs of the workspace pane: which ones are open, in what order, and which one is in front. */
import { samePath } from "./fs";
import type { IconName } from "../components/Icon";

/** What the "+" menu can open. Terminal and Browser open a new tab at every pick; the others exist once. */
export type PaneKind = "changes" | "files" | "tasks" | "agents" | "terminal" | "browser";

type SingleKind = Exclude<PaneKind, "terminal" | "browser">;
const SINGLE: readonly string[] = ["changes", "files", "tasks", "agents"] satisfies SingleKind[];
const isSingle = (kind: unknown): kind is SingleKind => typeof kind === "string" && SINGLE.includes(kind);

export type PaneTab =
  | { id: string; kind: SingleKind }
  | { id: string; kind: "terminal"; n: number }
  | { id: string; kind: "browser"; n: number; url: string }
  | { id: string; kind: "file"; path: string };

export type Panes = { tabs: PaneTab[]; active: string | null };

/** `key` is matched against `KeyboardEvent.key` (lower-cased) together with ⌘ (Ctrl elsewhere) and, if set, ⇧. */
export const PANE_KINDS: Array<{ kind: PaneKind; label: string; icon: IconName; key: string; shift: boolean; keys: string }> = [
  { kind: "changes", label: "Changes", icon: "diff", key: "d", shift: true, keys: "⇧⌘D" },
  { kind: "browser", label: "Browser", icon: "globe", key: "b", shift: true, keys: "⇧⌘B" },
  { kind: "files", label: "Files", icon: "folder", key: "f", shift: true, keys: "⇧⌘F" },
  { kind: "tasks", label: "Tasks", icon: "pulse", key: "t", shift: true, keys: "⇧⌘T" },
  { kind: "agents", label: "Agents", icon: "agent", key: "a", shift: true, keys: "⇧⌘A" },
  { kind: "terminal", label: "Terminal", icon: "terminal", key: "j", shift: false, keys: "⌘J" },
];

type PaneKindInfo = (typeof PANE_KINDS)[number];
type KeyPress = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/**
 * The pane a key press asks for, if any. On a Mac the modifier is ⌘ alone, which leaves Ctrl+J
 * and Ctrl+D to the shell. A Windows keyboard has no ⌘ (its ⊞ key belongs to the system), so
 * there the modifier is Ctrl alone.
 */
export function paneForKey(e: KeyPress, windows: boolean): PaneKindInfo | undefined {
  const held = windows ? e.ctrlKey && !e.metaKey : e.metaKey && !e.ctrlKey;
  if (!held || e.altKey) return undefined;
  return PANE_KINDS.find((p) => p.key === e.key.toLowerCase() && p.shift === e.shiftKey);
}

/** The shortcut of a pane as its keyboard writes it: `⇧⌘D`, or `Ctrl+Shift+D` on Windows. */
export function paneKeys(p: PaneKindInfo, windows: boolean): string {
  return windows ? `Ctrl+${p.shift ? "Shift+" : ""}${p.key.toUpperCase()}` : p.keys;
}

const DEFAULT: Panes = {
  tabs: [
    { id: "changes", kind: "changes" },
    { id: "files", kind: "files" },
    { id: "terminal-1", kind: "terminal", n: 1 },
  ],
  active: "files",
};

const fileId = (path: string) => `file:${path}`;

/**
 * Bring a pane forward, opening it if needed. `fresh` (the "+" menu) always adds another
 * terminal or browser; without it (a shortcut) the last one of that kind is reused.
 */
export function openPane(panes: Panes, kind: PaneKind, fresh = false): Panes {
  if (isSingle(kind)) {
    if (panes.tabs.some((t) => t.id === kind)) return { ...panes, active: kind };
    return { tabs: [...panes.tabs, { id: kind, kind }], active: kind };
  }
  const same = panes.tabs.filter((t) => t.kind === kind) as Array<Extract<PaneTab, { n: number }>>;
  if (!fresh && same.length) {
    const current = same.find((t) => t.id === panes.active);
    return { ...panes, active: (current ?? same[same.length - 1]).id };
  }
  const n = Math.max(0, ...same.map((t) => t.n)) + 1;
  const id = `${kind}-${n}`;
  const tab: PaneTab = kind === "terminal" ? { id, kind, n } : { id, kind, n, url: "" };
  return { tabs: [...panes.tabs, tab], active: id };
}

/** Put a tab in the strip without bringing it forward: something to look at appeared, and what is in front stays. */
export function addPane(panes: Panes, kind: SingleKind): Panes {
  if (panes.tabs.some((t) => t.id === kind)) return panes;
  return { tabs: [...panes.tabs, { id: kind, kind }], active: panes.active ?? kind };
}

/** One tab per file, however its path is spelled this time. */
export function openFilePane(panes: Panes, path: string): Panes {
  const there = panes.tabs.find((t) => t.kind === "file" && samePath(t.path, path));
  if (there) return { ...panes, active: there.id };
  const id = fileId(path);
  return { tabs: [...panes.tabs, { id, kind: "file", path }], active: id };
}

/** Closing the tab in front moves to its right neighbour, else the left one. */
export function closePane(panes: Panes, id: string): Panes {
  const index = panes.tabs.findIndex((t) => t.id === id);
  if (index < 0) return panes;
  const tabs = panes.tabs.filter((t) => t.id !== id);
  const active = panes.active === id ? (tabs[index] ?? tabs[index - 1])?.id ?? null : panes.active;
  return { tabs, active };
}

/** A different workspace: its files are gone, everything else stays. */
export function closeFilePanes(panes: Panes): Panes {
  const tabs = panes.tabs.filter((t) => t.kind !== "file");
  const active = tabs.some((t) => t.id === panes.active) ? panes.active : tabs.find((t) => t.kind === "files")?.id ?? tabs[0]?.id ?? null;
  return { tabs, active };
}

export function setBrowserUrl(panes: Panes, id: string, url: string): Panes {
  return { ...panes, tabs: panes.tabs.map((t) => (t.id === id && t.kind === "browser" ? { ...t, url } : t)) };
}

export function paneLabel(tab: PaneTab): string {
  switch (tab.kind) {
    case "changes":
      return "Changes";
    case "files":
      return "Files";
    case "tasks":
      return "Tasks";
    case "agents":
      return "Agents";
    case "terminal":
      return tab.n === 1 ? "Terminal" : `Terminal ${tab.n}`;
    case "browser":
      try {
        return new URL(tab.url).host || "Browser";
      } catch {
        return "Browser";
      }
    case "file":
      // Either separator: a file the agent changed on Windows comes as `C:\…\name`.
      return tab.path.split(/[\\/]/).pop() || tab.path;
  }
}

const KEY = "hcodex.panes";

/** The layout is kept between launches; open files are not (they belong to a workspace). */
export function loadPanes(): Panes {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Panes | null;
    if (!saved || !Array.isArray(saved.tabs)) return DEFAULT;
    const tabs: PaneTab[] = [];
    for (const t of saved.tabs) {
      if (isSingle(t?.kind)) {
        if (!tabs.some((x) => x.id === t.kind)) tabs.push({ id: t.kind, kind: t.kind });
      } else if (t?.kind === "terminal" && Number.isInteger(t.n)) {
        tabs.push({ id: `terminal-${t.n}`, kind: "terminal", n: t.n });
      } else if (t?.kind === "browser" && Number.isInteger(t.n)) {
        tabs.push({ id: `browser-${t.n}`, kind: "browser", n: t.n, url: typeof t.url === "string" ? t.url : "" });
      }
    }
    if (new Set(tabs.map((t) => t.id)).size !== tabs.length) return DEFAULT;
    return { tabs, active: tabs.some((t) => t.id === saved.active) ? saved.active : tabs[0]?.id ?? null };
  } catch {
    return DEFAULT;
  }
}

export function savePanes(panes: Panes) {
  try {
    localStorage.setItem(KEY, JSON.stringify(closeFilePanes(panes)));
  } catch {
    // Private mode or a full store: the layout just is not remembered.
  }
}
