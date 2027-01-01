import { useCallback, useEffect, useRef, useState } from "react";
import { rpc } from "./lib/rpc";
import { transport } from "./lib/transport";
import { askUser, dialogOpen } from "./lib/dialog";
import { basename, dirname, join, rememberWorkspace, resolveIn, samePath, startFolder } from "./lib/fs";
import { locateGitBash } from "./lib/git";
import { loadCatalog, type Catalog } from "./lib/models";
import { addPane, closeFilePanes, closePane, loadPanes, openFilePane, openPane, paneForKey, savePanes, type PaneKind } from "./lib/panes";
import { fileNames, isDirty, patchFile, readOpenFile, saveFile, type OpenFile } from "./lib/openFiles";
import { wording } from "./lib/notify";
import { isWindows } from "./lib/platform";
import { markRead, markUnread, onSessionEvent, resumeThread, useAgentRows, useDiff, useHasItems, useThread, wireStore, type ModelChoice, type SessionKind } from "./lib/store";
import type { Thread } from "./protocol/v2/Thread";
import type { ThreadReadResponse } from "./protocol/v2/ThreadReadResponse";
import { ChatPane } from "./components/ChatPane";
import { DialogHost } from "./components/Dialog";
import { Logo } from "./components/Icon";
import { Pages } from "./components/Pages";
import { Resizer, clamp, useStoredWidth } from "./components/Resizer";
import { RightPane } from "./components/RightPane";
import { Sidebar, type Page } from "./components/Sidebar";
import "./app.css";

type Boot = "booting" | "ready" | "error";

const EMPTY_CATALOG: Catalog = { defaultChoice: { provider: "", model: "" }, providers: [] };
/** The open thread of a mode. `seat` goes up whenever the user puts another session there. */
type Root = { id: string | null; seat: number };
const NO_ROOTS: Record<SessionKind, Root> = { chat: { id: null, seat: 0 }, code: { id: null, seat: 0 } };

/** The server answers `initialize` at once; after this long it is not going to. */
const START_PATIENCE_MS = 30_000;
/** Numbers the lines asked for by links, so the same line can be gone to twice. */
let reveals = 0;

const SIDE_DEFAULT = 252;
const SIDE_MIN = 200;
const SIDE_MAX = 440;
/** The conversation and the workspace pane never get narrower than this. */
const PANE_MIN = 320;
const rightDefault = () => Math.round(window.innerWidth * 0.42);

export default function App() {
  const [boot, setBoot] = useState<Boot>("booting");
  const [bootMsg, setBootMsg] = useState("starting app-server…");
  /** The server has started and says nothing. */
  const [silent, setSilent] = useState(false);
  /** Why the last thing asked for (a session, a file) failed. Shown at the foot of the sidebar until the next thing is asked. */
  const [notice, setNotice] = useState("");
  const [kind, setKind] = useState<SessionKind>("code");
  /** Workspace of Code sessions. */
  const [cwd, setCwd] = useState("");
  /** Folder every Chat session runs in (`<hcodex home>/chat`). */
  const [chatDir, setChatDir] = useState("");
  /** hcodex home (`~/.hcodex`), where per-user app files live. */
  const [home, setHome] = useState("");
  const [catalog, setCatalog] = useState<Catalog>(EMPTY_CATALOG);
  const [choice, setChoice] = useState<ModelChoice>(EMPTY_CATALOG.defaultChoice);
  /** The open session of each mode, so switching Chat/Code keeps both. */
  const [roots, setRoots] = useState(NO_ROOTS);
  /** The sub-agent the Agents pane shows; null until one is picked. */
  const [agentId, setAgentId] = useState<string | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [rightOpen, setRightOpen] = useState(true);
  /** Tabs of the workspace pane. An open file is a tab too; its text lives in `files`. */
  const [panes, setPanes] = useState(loadPanes);
  const [files, setFiles] = useState<OpenFile[]>([]);
  const [sessionsKey, setSessionsKey] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);
  const [sideWidth, setSideWidth] = useStoredWidth("hcodex.sideWidth", SIDE_DEFAULT);
  const [rightWidth, setRightWidth] = useStoredWidth("hcodex.rightWidth", rightDefault());

  const { id: rootId, seat } = roots[kind];
  const root = useThread(rootId);
  const turnDiff = useDiff(roots.code.id);
  /** A chat session has no workspace; its side pane only exists to list sub-agents. */
  const hasAgents = useAgentRows(rootId).length > 1;
  const sessionCwd = kind === "chat" ? chatDir : cwd;

  useEffect(() => {
    let cancelled = false;
    let patience: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        const info = await rpc.start();
        setBootMsg(`pid ${info.pid} · ${info.codex_bin}`);
        if (!cancelled) patience = setTimeout(() => setSilent(true), START_PATIENCE_MS);
        const init = await rpc.initialize({ name: "hcodex-app", title: "hcodex", version: "0.1.0" });
        clearTimeout(patience);
        setSilent(false);
        wireStore();
        // Windows: the Changes tab and the file search run git through Git for Windows' bash.
        await locateGitBash(dirname(String(init.codexHome)));
        const wd = await startFolder(await transport.defaultCwd(), String(init.codexHome));
        const chat = join(String(init.codexHome), "chat");
        await rpc.request("fs/createDirectory", { path: chat, recursive: true }).catch((e) => console.warn("chat folder:", e));
        const cat = await loadCatalog(wd);
        if (cancelled) return;
        setCwd(wd);
        setChatDir(chat);
        setHome(String(init.codexHome));
        setCatalog(cat);
        setChoice(cat.defaultChoice);
        setBoot("ready");
      } catch (e) {
        clearTimeout(patience);
        console.error("boot failed:", e);
        setBoot("error");
        setBootMsg(String(e));
      }
    })();
    const offLog = rpc.onLog((l) => setLogs((p) => [...p.slice(-200), l]));
    const offExit = rpc.onExit(() => {
      setBoot("error");
      setBootMsg("app-server exited");
    });
    return () => {
      cancelled = true;
      clearTimeout(patience);
      offLog();
      offExit();
    };
  }, []);

  // For answers that come late: what is open by then, not what was when they were asked for.
  const filesRef = useRef(files);
  filesRef.current = files;
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;

  const openFile = useCallback(
    async (asked: string, line?: number) => {
      // As the tree writes it: a patch and a link name the same file in other ways, and one
      // file open twice would be saved twice, the second time over the first.
      const path = resolveIn(cwd, asked);
      if (!filesRef.current.some((f) => samePath(f.path, path))) {
        try {
          const file = await readOpenFile(path);
          // It was a file of the workspace that is not open any more.
          if (!samePath(cwdRef.current, cwd)) return;
          setFiles((prev) => (prev.some((f) => samePath(f.path, path)) ? prev : [...prev, file]));
        } catch (e) {
          console.warn("open failed:", e);
          setNotice(`could not open ${basename(path)}: ${e instanceof Error ? e.message : e}`);
          return;
        }
      }
      setNotice("");
      if (line != null) setFiles((prev) => patchFile(prev, path, (f) => ({ ...f, reveal: { line, seq: ++reveals } })));
      setPanes((p) => openFilePane(p, path));
      setRightOpen(true);
    },
    [cwd],
  );

  /**
   * Asks what to do with unsaved files before `losing` closes them. True when nothing is left
   * to lose: there was nothing, it was saved, or the user gave it up.
   */
  const letGo = useCallback(async (list: OpenFile[], losing: string): Promise<boolean> => {
    const unsaved = list.filter(isDirty);
    if (!unsaved.length) return true;
    const one = unsaved.length === 1;
    const answer = await askUser({
      title: one ? `Save ${basename(unsaved[0].path)}?` : `Save ${unsaved.length} files?`,
      text: `${one ? "It has" : `${fileNames(unsaved)} have`} edits that are not saved. ${losing} drops them.`,
      choices: [
        { id: "drop", label: "Don't save", tone: "danger" },
        { id: "save", label: one ? "Save" : "Save all", tone: "primary" },
      ],
    });
    if (answer === "drop") return true;
    if (answer !== "save") return false;
    for (const file of unsaved) {
      try {
        const patch = await saveFile(file);
        // Called off at a conflict.
        if (!patch) return false;
        setFiles((now) => patchFile(now, file.path, patch));
      } catch (e) {
        setNotice(`could not save ${basename(file.path)}: ${e instanceof Error ? e.message : e}`);
        return false;
      }
    }
    return true;
  }, []);

  /** The user has agreed to lose what is unsaved: the page must not ask again while it is left. */
  const leaving = useRef(false);
  const unsaved = files.some(isDirty);
  useEffect(() => {
    transport.setUnsaved(unsaved);
    if (!unsaved) return;
    // The page being loaded again or, in a browser, its tab being closed.
    const onLeave = (e: BeforeUnloadEvent) => {
      if (!leaving.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [unsaved]);

  // The window was closed and stayed open, because something is unsaved.
  const closing = useRef(false);
  useEffect(
    () =>
      transport.onCloseRequest(async () => {
        if (closing.current) return;
        closing.current = true;
        try {
          if (!(await letGo(filesRef.current, "Closing the window"))) return;
          leaving.current = true;
          transport.closeWindow();
        } finally {
          closing.current = false;
        }
      }),
    [letGo],
  );

  /** Loads the page again, which starts the server again; in the app that also stops the old one. */
  const restart = useCallback(async () => {
    const lost = filesRef.current.filter(isDirty);
    // Without a server nothing can be saved, but the text can still be taken elsewhere.
    let copied = false;
    while (lost.length) {
      const answer = await askUser({
        title: "Restart with unsaved edits?",
        text: `${fileNames(lost)} ${lost.length === 1 ? "has" : "have"} edits that are not saved, and hcodex is not there to save them. Restarting drops them.`,
        choices: [
          { id: "copy", label: copied ? "Copied" : "Copy the text" },
          { id: "restart", label: "Restart", tone: "danger" },
        ],
      });
      if (answer == null) return;
      if (answer === "restart") break;
      const text = lost.length === 1 ? lost[0].content : lost.map((f) => `===== ${f.path} =====\n${f.content}`).join("\n");
      copied = await navigator.clipboard.writeText(text).then(
        () => true,
        () => false,
      );
    }
    leaving.current = true;
    window.location.reload();
  }, []);

  useEffect(() => savePanes(panes), [panes]);

  // A start from the Dock or a shortcut names no folder: it opens this one again.
  useEffect(() => {
    if (cwd) rememberWorkspace(cwd);
  }, [cwd]);

  const showPane = useCallback((k: PaneKind, fresh: boolean) => {
    setPanes((p) => openPane(p, k, fresh));
    setRightOpen(true);
  }, []);

  // Sub-agents get their tab as soon as there are any; what is in front stays in front.
  useEffect(() => {
    if (kind === "code" && hasAgents) setPanes((p) => addPane(p, "agents"));
  }, [kind, hasAgents]);

  const showAgents = useCallback(() => {
    setRightOpen(true);
    if (kind === "code") setPanes((p) => openPane(p, "agents"));
  }, [kind]);

  const openAgent = useCallback(
    (id: string) => {
      // The main thread is the conversation in the centre already.
      if (id === rootId) return;
      setAgentId(id);
      showAgents();
    },
    [rootId, showAgents],
  );

  const panesRef = useRef(panes);
  panesRef.current = panes;
  const closeTab = useCallback(
    (id: string) => {
      const tab = panesRef.current.tabs.find((t) => t.id === id);
      const close = () => {
        if (tab?.kind === "file") setFiles((f) => f.filter((x) => !samePath(x.path, tab.path)));
        setPanes((p) => closePane(p, id));
      };
      const losing = tab?.kind === "file" ? filesRef.current.filter((f) => samePath(f.path, tab.path) && isDirty(f)) : [];
      if (!losing.length) close();
      else void letGo(losing, "Closing the tab").then((ok) => ok && close());
    },
    [letGo],
  );

  // The shortcut of a pane (`PANE_KINDS`: ⇧⌘D, ⇧⌘B, ⇧⌘F, ⇧⌘T, ⇧⌘A, ⌘J; Ctrl in place of ⌘ on
  // Windows) brings it forward; a shortcut reuses the terminal or page already open.
  useEffect(() => {
    if (kind !== "code") return;
    const onKey = (e: KeyboardEvent) => {
      // This listener hears a key before the question does (it captures, on the window), so the
      // question cannot keep the key to itself: a pane must not open behind it.
      if (dialogOpen()) return;
      const hit = paneForKey(e, isWindows);
      if (!hit) return;
      e.preventDefault();
      showPane(hit.kind, false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [kind, showPane]);

  // Bring the diff forward as soon as a turn produces one, unless a shell or a page is in
  // front: that is something the user is in the middle of.
  const hadDiff = useRef(false);
  useEffect(() => {
    if (turnDiff && !hadDiff.current) {
      setPanes((p) => {
        const front = p.tabs.find((t) => t.id === p.active)?.kind;
        return front === "terminal" || front === "browser" ? p : openPane(p, "changes");
      });
    }
    hadDiff.current = !!turnDiff;
  }, [turnDiff]);

  // The session list changes when the main thread finishes a turn (new title, new order).
  const rootState = root?.state;
  const wasRunning = useRef(false);
  useEffect(() => {
    const running = rootState === "running" || rootState === "waiting";
    if (wasRunning.current && !running) setSessionsKey((k) => k + 1);
    wasRunning.current = running;
  }, [rootState]);

  // And when a new session gets its first message. The server lists a session only from then on,
  // so the list `setRoot` asked for at the start did not have it yet.
  const begun = useHasItems(rootId);
  const blank = useRef<string | null>(null);
  useEffect(() => {
    if (begun && blank.current === rootId) setSessionsKey((k) => k + 1);
    blank.current = begun ? null : rootId;
  }, [rootId, begun]);

  // The seats as of now, for a thread whose start is answered late.
  const seats = useRef<Record<SessionKind, number>>({ chat: 0, code: 0 });
  const setRoot = useCallback((k: SessionKind, id: string | null) => {
    const taken = ++seats.current[k];
    setRoots((r) => ({ ...r, [k]: { id, seat: taken } }));
    setAgentId(null);
    if (id) setSessionsKey((n) => n + 1);
  }, []);

  /**
   * The thread a message made for the session it was sent in. The user may have gone to another
   * session or workspace before the server answered: then the thread is only in the list, and
   * the answer is false.
   */
  const adoptRoot = useCallback((k: SessionKind, from: number, id: string | null): boolean => {
    setSessionsKey((n) => (id ? n + 1 : n));
    if (seats.current[k] !== from) return false;
    setRoots((r) => ({ ...r, [k]: { id, seat: from } }));
    setAgentId(null);
    return true;
  }, []);

  /** Goes up with everything that decides which session is in view: a session that is still being opened is then late. */
  const going = useRef(0);

  /** The model each mode was left on. */
  const left = useRef<Partial<Record<SessionKind, ModelChoice>>>({});
  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const goTo = useCallback((k: SessionKind) => {
    if (k !== kindRef.current) left.current[kindRef.current] = choiceRef.current;
    setKind(k);
  }, []);

  const switchKind = useCallback(
    (k: SessionKind) => {
      going.current++;
      setNotice("");
      // An open session goes on where it was; a mode without one takes the choice made last.
      const back = left.current[k];
      if (k !== kindRef.current && roots[k].id && back) setChoice(back);
      goTo(k);
      setAgentId(null);
      setPage(null);
    },
    [roots, goTo],
  );

  /** Make `dir` the workspace of the pane: the files of the one before are closed. */
  const moveTo = useCallback((dir: string) => {
    setCwd(dir);
    setFiles([]);
    setPanes(closeFilePanes);
  }, []);

  /** Make `dir` the workspace; a different folder starts with no open session or files. */
  const switchWorkspace = useCallback(
    (dir: string) => {
      going.current++;
      setNotice("");
      setPage(null);
      if (!dir || samePath(dir, cwd)) return;
      const move = () => {
        moveTo(dir);
        setRoot("code", null);
      };
      if (!filesRef.current.some(isDirty)) move();
      else void letGo(filesRef.current, "Opening another folder").then((ok) => ok && move());
    },
    [cwd, letGo, moveTo, setRoot],
  );

  const openSession = useCallback(
    async (t: Thread) => {
      const mine = ++going.current;
      const late = () => mine !== going.current;
      // The server writes a folder its own way (`C:\Users\me\.hcodex\chat`), not the app's.
      const k: SessionKind = samePath(t.cwd, chatDir) ? "chat" : "code";
      const moves = k === "code" && !samePath(t.cwd, cwd);
      setNotice("");
      if (moves && !(await letGo(filesRef.current, "Opening a session of another folder"))) return;
      if (late()) return;
      try {
        const id = await resumeThread(t.id, k);
        // Another one was clicked while this one was read: that is the one to show.
        if (late()) return;
        // Only now: a session that did not open leaves the workspace and its open files alone.
        if (moves) moveTo(t.cwd);
        goTo(k);
        setPage(null);
        setRoot(k, id);
        // Keep the thread on the provider and model it was recorded with.
        if (t.modelProvider) setChoice({ provider: t.modelProvider, model: t.model ?? "" });
      } catch (e) {
        if (!late()) setNotice(`open session failed: ${e}`);
      }
    },
    [chatDir, cwd, goTo, letGo, moveTo, setRoot],
  );

  // The session the user looks at: none while a page covers it.
  const inView = page ? null : rootId;
  const inViewRef = useRef(inView);
  inViewRef.current = inView;
  const unread = root?.unread;
  useEffect(() => {
    if (inView) markRead(inView);
  }, [inView, unread]);

  // Tell the user of what they cannot see: a session that is not in view, or any of them while
  // the window is behind another one.
  useEffect(
    () =>
      onSessionEvent(async (e) => {
        // A question of a thread the app does not know stands in whichever session is open.
        const seen = inViewRef.current !== null && (e.threadId === null || e.threadId === inViewRef.current);
        // One that asks has a mark for as long as it waits.
        if (!seen && e.threadId && e.kind !== "question") markUnread(e.threadId, e.kind);
        if (!seen || !(await transport.inFront())) transport.notify(wording(e));
      }),
    [],
  );

  const openById = useCallback(
    async (id: string | null) => {
      if (!id) return;
      const mine = ++going.current;
      if (id === rootId) return setPage(null);
      try {
        const { thread } = await rpc.request<ThreadReadResponse>("thread/read", { threadId: id });
        if (mine === going.current) await openSession(thread);
      } catch (e) {
        if (mine === going.current) setNotice(`open session failed: ${e}`);
      }
    },
    [rootId, openSession],
  );
  useEffect(() => transport.onNotificationClick(openById), [openById]);

  /** The default provider moved while a session was open: the next new session starts on it. */
  const defaultMoved = useRef(false);

  const newSession = useCallback(() => {
    going.current++;
    setNotice("");
    setPage(null);
    setRoot(kind, null);
    const moved = defaultMoved.current;
    defaultMoved.current = false;
    setChoice((c) => (c.model && !moved ? c : catalog.defaultChoice));
  }, [kind, catalog, setRoot]);

  const catalogLoad = useRef(0);
  const open = useRef(false);
  open.current = !!rootId;
  /** A provider was added, changed or removed: list the providers and their models again. */
  const reloadCatalog = useCallback(() => {
    const load = ++catalogLoad.current;
    const was = catalog.defaultChoice.provider;
    loadCatalog(cwd).then(
      (cat) => {
        // An older reload that answers last must not put back what a newer one replaced.
        if (load !== catalogLoad.current) return;
        setCatalog(cat);
        const moved = cat.defaultChoice.provider !== was;
        // An open session stays on the provider it runs on: sending on another one would move it.
        const follow = moved && !open.current;
        if (moved && open.current) defaultMoved.current = true;
        // A provider that was removed can run nothing, open session or not.
        const gone = (c: ModelChoice) => !cat.providers.some((p) => p.id === c.provider);
        setChoice((c) => (follow || gone(c) ? cat.defaultChoice : c));
        for (const k of ["chat", "code"] as const) {
          const c = left.current[k];
          if (c && gone(c)) left.current[k] = cat.defaultChoice;
        }
      },
      (e) => console.warn("catalog reload:", e),
    );
  }, [cwd, catalog]);

  if (boot !== "ready") {
    return (
      <div className={`boot status-${boot}`}>
        <div className="brand">
          <Logo size={24} /> hcodex
        </div>
        <div className="mono small muted">{bootMsg}</div>
        {/* A file that could not be saved before the window closes, as the server is gone. */}
        {notice && (
          <div className="error small" role="alert">
            {notice}
          </div>
        )}
        {boot === "booting" && silent && <div className="small">hcodex started but has not answered for {START_PATIENCE_MS / 1000} seconds.</div>}
        {(boot === "error" || silent) && (
          <>
            <pre className="mono tiny logs-pre">{logs.slice(-30).join("\n")}</pre>
            <button className="primary" onClick={restart}>
              Restart
            </button>
          </>
        )}
        <DialogHost />
      </div>
    );
  }

  const showRight = rightOpen && (kind === "code" || hasAgents);

  return (
    <div
      className="layout"
      style={{
        gridTemplateColumns: showRight
          ? `${sideWidth}px minmax(${PANE_MIN}px, 1fr) minmax(${PANE_MIN}px, ${rightWidth}px)`
          : `${sideWidth}px minmax(0, 1fr)`,
      }}
    >
      <Sidebar
        kind={kind}
        onKind={switchKind}
        cwd={cwd}
        chatDir={chatDir}
        activeRootId={rootId}
        refreshKey={sessionsKey}
        page={page}
        onPage={setPage}
        onOpen={openSession}
        onNew={newSession}
        onWorkspace={switchWorkspace}
        footer={notice || bootMsg}
        resizer={<Resizer edge="right" onDrag={(x) => setSideWidth(clamp(x, SIDE_MIN, SIDE_MAX))} onReset={() => setSideWidth(SIDE_DEFAULT)} />}
      />

      <main className="center">
        {page && <Pages page={page} cwd={sessionCwd} home={home} catalog={catalog} onCatalogChanged={reloadCatalog} onClose={() => setPage(null)} />}
        <div className={page ? "hidden" : "center-chat"}>
          <ChatPane
            kind={kind}
            cwd={sessionCwd}
            catalog={catalog}
            choice={choice}
            onChoice={setChoice}
            rootId={rootId}
            onRootChange={(id) => adoptRoot(kind, seat, id)}
            onOpenFile={openFile}
            onOpenAgent={openAgent}
            rightOpen={rightOpen}
            onToggleRight={() => setRightOpen((o) => !o)}
            onShowAgents={showAgents}
          />
        </div>
      </main>

      {/* Always mounted, so shells, pages and open files survive hiding the pane or switching mode. */}
      <div className={showRight ? "right-host" : "hidden"}>
        <Resizer
          edge="left"
          onDrag={(x) => setRightWidth(clamp(window.innerWidth - x, PANE_MIN, window.innerWidth - sideWidth - PANE_MIN))}
          onReset={() => setRightWidth(rightDefault())}
        />
        <RightPane
          kind={kind}
          cwd={cwd}
          panes={panes}
          setPanes={setPanes}
          onOpenPane={(k) => showPane(k, true)}
          onClosePane={closeTab}
          turnDiff={turnDiff}
          refreshKey={sessionsKey}
          files={files}
          setFiles={setFiles}
          onOpenFile={openFile}
          rootId={rootId}
          agentId={agentId}
          onSelectAgent={openAgent}
        />
      </div>
      <DialogHost />
    </div>
  );
}
