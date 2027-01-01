import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { rpc } from "../lib/rpc";
import { failureDetail, workspaceDiff, type WorkspaceDiff } from "../lib/git";
import { diffStats, parseDiff, type DiffStats } from "../lib/diff";
import { dirname, resolveIn, samePath, watch, unwatch } from "../lib/fs";
import { isDirty, useWatches } from "../lib/openFiles";
import { onWorkDone } from "../lib/workDone";
import { useAgentNotes, useTreeMemory } from "../lib/paneMemory";
import { PANE_KINDS, paneKeys, paneLabel, setBrowserUrl, type PaneKind, type PaneTab, type Panes } from "../lib/panes";
import { isWindows } from "../lib/platform";
import type { SessionKind } from "../lib/store";
import { useColorScheme } from "../lib/theme";
import type { FsChangedNotification } from "../protocol/v2/FsChangedNotification";
import { FileIcon, Icon } from "./Icon";
import { AgentsPane } from "./AgentsPane";
import { Browser } from "./Browser";
import { DiffView } from "./DiffView";
import { Editor, useReloadOnChange, type OpenFile } from "./Editor";
import { FileTree, type TreeChanges } from "./FileTree";
import { Terminal } from "./Terminal";
import { TasksPane } from "./TasksPane";

type Props = {
  kind: SessionKind;
  cwd: string;
  panes: Panes;
  setPanes: Dispatch<SetStateAction<Panes>>;
  /** Open a pane from the "+" menu or the empty pane. */
  onOpenPane: (kind: PaneKind) => void;
  onClosePane: (id: string) => void;
  /** Unified diff of the current turn (from `turn/diff/updated`); used when the folder is not a git repository. */
  turnDiff: string | null;
  /** Bumped when a turn finishes, so the workspace diff is read again. */
  refreshKey: number;
  files: OpenFile[];
  setFiles: Dispatch<SetStateAction<OpenFile[]>>;
  onOpenFile: (path: string, line?: number) => void;
  rootId: string | null;
  /** The sub-agent the Agents tab shows; null leaves the choice to the tab. */
  agentId: string | null;
  onSelectAgent: (threadId: string) => void;
};

const WATCH_ID = "ide-root";
const DIR_WATCH = "ide-dir:";
/** Every watch the app sets on something in the workspace: its folder, a folder open in the tree, an open file. */
const WATCHES = /^ide-(root$|dir:|file:)/;

/**
 * Watch the workspace folder. The number goes up, debounced, whenever something in it
 * changes, so the explorer and the diff follow edits made through the shell too. A watch sees
 * the files right in its folder only: below that there are the watches on the folders open in
 * the explorer and on the open files, and every step of an agent that may have changed a file.
 */
function useWorkspaceVersion(cwd: string, enabled: boolean): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled || !cwd) return;
    watch(WATCH_ID, cwd).catch((e) => console.warn("fs/watch failed", e));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setVersion((n) => n + 1), 400);
    };
    const offChanged = rpc.onNotification("fs/changed", (p) => {
      if (WATCHES.test((p as FsChangedNotification).watchId)) soon();
    });
    const offWork = onWorkDone(soon);
    return () => {
      clearTimeout(timer);
      offChanged();
      offWork();
      unwatch(WATCH_ID);
    };
  }, [cwd, enabled]);
  return version;
}

/** The workspace's uncommitted changes, read again when a turn finishes or a file changes. */
function useWorkspaceDiff(cwd: string, enabled: boolean, refreshKey: number, version: number): WorkspaceDiff | null {
  // Kept with the folder it was read in: after a change of workspace the old folder's changes
  // are not shown as the new one's while the new ones are read, or when they are not read at all.
  const [held, setHeld] = useState<{ cwd: string; diff: WorkspaceDiff } | null>(null);
  useEffect(() => {
    if (!enabled || !cwd) return;
    let live = true;
    workspaceDiff(cwd).then((diff) => live && setHeld({ cwd, diff }));
    return () => {
      live = false;
    };
  }, [cwd, enabled, refreshKey, version]);
  return held && held.cwd === cwd ? held.diff : null;
}

/** The panes that can be opened, as a list: the "+" menu, and the whole pane when no tab is open. */
function Launcher({ stats, onPick }: { stats: DiffStats | null; onPick: (kind: PaneKind) => void }) {
  return (
    <div className="launcher" role="menu">
      {PANE_KINDS.map((p) => (
        <button key={p.kind} role="menuitem" className="launch-row" onClick={() => onPick(p.kind)}>
          <Icon name={p.icon} size={16} />
          <span className="launch-label">{p.label}</span>
          {p.kind === "changes" && stats && stats.files > 0 && (
            <span className="launch-stats mono">
              <span className="plus">+{stats.added}</span>
              <span className="minus">−{stats.removed}</span>
            </span>
          )}
          <kbd>{paneKeys(p, isWindows)}</kbd>
        </button>
      ))}
    </div>
  );
}

function tabIcon(tab: PaneTab) {
  if (tab.kind === "file") return <FileIcon name={tab.path} size={14} />;
  const icon = PANE_KINDS.find((p) => p.kind === tab.kind)!.icon;
  return <Icon name={icon} size={14} />;
}

/**
 * Right column. In a Code session: one strip of tabs over the workspace (its uncommitted
 * changes, its files, shells, web pages, the session's tasks and agents, and every open file as
 * a tab of its own). A chat session has no workspace and only shows the agents.
 */
export function RightPane(props: Props) {
  const { kind, cwd, panes, setPanes, turnDiff, files, setFiles } = props;
  const scheme = useColorScheme();
  const code = kind === "code";
  const version = useWorkspaceVersion(cwd, code);
  const workspace = useWorkspaceDiff(cwd, code, props.refreshKey, version);
  useReloadOnChange(files, setFiles);
  // Kept here, where they outlive their tabs.
  const tree = useTreeMemory(cwd);
  const notes = useAgentNotes();
  const openDirs = tree[0].open;
  useWatches(DIR_WATCH, code && cwd ? openDirs.filter((dir) => dir !== cwd) : []);

  const fromGit = workspace?.kind === "diff";
  const diffText = fromGit ? workspace.text : turnDiff;
  const diffFiles = useMemo(() => (diffText ? parseDiff(diffText) : []), [diffText]);
  const stats = useMemo(() => (diffText ? diffStats(diffFiles) : null), [diffText, diffFiles]);
  // A turn's patch may name its files by absolute path, and on Windows that is `C:\…`.
  const absolute = (path: string) => resolveIn(cwd, path);
  const changes = useMemo<TreeChanges>(() => {
    const byPath = new Map(diffFiles.map((f) => [resolveIn(cwd, f.path), f.status] as const));
    const dirs = new Set<string>();
    for (const path of byPath.keys()) {
      // Only the workspace's own folders are in the tree.
      if (!path.startsWith(cwd)) continue;
      for (let dir = dirname(path); dir.length >= cwd.length && !dirs.has(dir); dir = dirname(dir)) dirs.add(dir);
    }
    return { files: byPath, dirs };
  }, [diffFiles, cwd]);

  const active = panes.tabs.find((t) => t.id === panes.active) ?? null;
  const activeFile = active?.kind === "file" ? files.find((f) => samePath(f.path, active.path)) : undefined;

  // A shell starts the first time its tab is shown, then stays alive while other tabs are in front.
  const [started, setStarted] = useState<string[]>([]);
  if (active?.kind === "terminal" && !started.includes(active.id)) setStarted([...started, active.id]);

  // The shell left in front last time must not take the keyboard from the composer at launch.
  const launched = useRef(false);
  useEffect(() => {
    launched.current = true;
  }, []);

  const [menu, setMenu] = useState<"left" | "right" | null>(null);
  const addRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => !addRef.current?.contains(e.target as Node) && setMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(null);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  // Keep the tab in front visible when the strip scrolls. The dot of an unsaved file makes its
  // tab longer, and what the strip then cuts off is the close button.
  const stripRef = useRef<HTMLDivElement>(null);
  const front = panes.tabs.find((t) => t.id === panes.active);
  const frontUnsaved = front?.kind === "file" && files.some((f) => samePath(f.path, front.path) && isDirty(f));
  useEffect(() => {
    stripRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [panes.active, panes.tabs.length, frontUnsaved]);

  const pick = (k: PaneKind) => {
    setMenu(null);
    props.onOpenPane(k);
  };

  const agents = <AgentsPane rootId={props.rootId} agentId={props.agentId} onSelect={props.onSelectAgent} onOpenFile={props.onOpenFile} links={code} notes={notes} />;

  return (
    <aside className="right">
      <div className={code ? "right-code" : "hidden"}>
        <div className="pane-strip">
          <div
            className="pane-tabs"
            role="tablist"
            ref={stripRef}
            onWheel={(e) => {
              // A mouse wheel scrolls the strip sideways.
              if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
            }}
          >
            {panes.tabs.map((t) => {
              const on = t.id === panes.active;
              const file = t.kind === "file" ? files.find((f) => samePath(f.path, t.path)) : undefined;
              const label = paneLabel(t);
              return (
                <div
                  key={t.id}
                  role="tab"
                  tabIndex={0}
                  aria-selected={on}
                  className={`pane-tab ${on ? "on" : ""}`}
                  title={t.kind === "file" ? t.path : t.kind === "browser" && t.url ? t.url : label}
                  onClick={() => setPanes((p) => ({ ...p, active: t.id }))}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setPanes((p) => ({ ...p, active: t.id }))}
                  onAuxClick={(e) => e.button === 1 && props.onClosePane(t.id)}
                >
                  {tabIcon(t)}
                  <span className="pane-tab-label">{label}</span>
                  {t.kind === "changes" && stats && stats.files > 0 && <span className="count">{stats.files}</span>}
                  {file && isDirty(file) && <span className={`dirty ${file.stale ? "stale" : ""}`} title={file.stale ? "Unsaved changes, and changed on disk" : "Unsaved changes"} />}
                  <button
                    className="pane-tab-close"
                    title="Close"
                    aria-label={`Close ${label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onClosePane(t.id);
                    }}
                  >
                    <Icon name="x" size={11} />
                  </button>
                </div>
              );
            })}
          </div>
          <div className="pane-add" ref={addRef}>
            <button
              className={`icon-btn ${menu ? "on" : ""}`}
              title="Open a pane"
              aria-label="Open a pane"
              aria-haspopup="menu"
              aria-expanded={!!menu}
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setMenu(menu ? null : box.left + 270 > window.innerWidth ? "right" : "left");
              }}
            >
              <Icon name="plus" size={16} />
            </button>
            {menu && (
              <div className={`pane-menu ${menu}`}>
                <Launcher stats={stats} onPick={pick} />
              </div>
            )}
          </div>
        </div>
        <div className="right-body">
          {!active && (
            <div className="pane-empty">
              <Launcher stats={stats} onPick={pick} />
            </div>
          )}
          {code &&
            active?.kind === "changes" &&
            (diffText ? (
              <DiffView diff={diffText} onOpen={(path) => props.onOpenFile(absolute(path))} />
            ) : (
              <div className="empty small">
                <Icon name="diff" size={22} />
                {fromGit
                  ? "No uncommitted changes in this workspace."
                  : workspace?.kind === "failed"
                    ? "Could not read this workspace's changes. Patches the agent applies in a turn still show here."
                    : "Not a git repository. Patches the agent applies in a turn show here."}
                {workspace?.kind === "failed" && <span className="muted mono git-failure">{failureDetail(workspace.reason)}</span>}
              </div>
            ))}
          {code && active?.kind === "files" && <FileTree root={cwd} memory={tree} onOpen={props.onOpenFile} version={version} changes={changes} />}
          {code && active?.kind === "tasks" && <TasksPane rootId={props.rootId} onSelectAgent={props.onSelectAgent} />}
          {code && active?.kind === "agents" && agents}
          {panes.tabs.map((t) =>
            t.kind === "terminal" && started.includes(t.id) ? (
              <div key={t.id} className={`terminal-host ${t.id === panes.active ? "" : "hidden"}`}>
                <Terminal cwd={cwd} scheme={scheme} active={code && t.id === panes.active} focusOnStart={launched.current} />
              </div>
            ) : t.kind === "browser" ? (
              <div key={t.id} className={`browser-host ${t.id === panes.active ? "" : "hidden"}`}>
                <Browser url={t.url} onUrl={(url) => setPanes((p) => setBrowserUrl(p, t.id, url))} />
              </div>
            ) : null,
          )}
          {activeFile && <Editor root={cwd} file={activeFile} setFiles={setFiles} />}
        </div>
      </div>
      {/* A chat has no tabs: its side pane is the agents of the session and nothing else. */}
      {kind === "chat" && <div className="right-body">{agents}</div>}
    </aside>
  );
}
