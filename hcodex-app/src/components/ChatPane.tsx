import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addToTurn,
  agentLabel,
  dismissNotice,
  displayCommand,
  interrupt,
  itemKey,
  sendTurn,
  sessionTitle,
  startThread,
  switchProvider,
  takeReturned,
  useAgentRows,
  useApprovals,
  useError,
  useItems,
  useNotices,
  usePending,
  usePlan,
  useRetry,
  useReturned,
  useThread,
  useThreads,
  useUsage,
  type ModelChoice,
  type Pending,
  type Plan,
  type SessionKind,
  type UiItem,
} from "../lib/store";
import { basename } from "../lib/fs";
import { changeAsDiff, parseDiff, type FileDiff } from "../lib/diff";
import { elapsed, useNow } from "../lib/time";
import { ApprovalView } from "./Approvals";
import { FileSection } from "./DiffView";
import type { Catalog } from "../lib/models";
import { FileIcon, Icon, Logo } from "./Icon";
import { Markdown } from "./Markdown";
import { ModelPicker } from "./ModelPicker";
import { ContextMeter } from "./ContextMeter";

type Props = {
  kind: SessionKind;
  /** Folder the session runs in: the workspace, or the chat folder. */
  cwd: string;
  catalog: Catalog;
  choice: ModelChoice;
  onChoice: (c: ModelChoice) => void;
  /** Main thread of the open session; null before the first message. */
  rootId: string | null;
  /**
   * The message went to this thread, which was made for it. `false` when the user has gone
   * somewhere else meanwhile, and the thread is not opened.
   */
  onRootChange: (threadId: string | null) => void | boolean;
  /** Opens a file, at a line when one is given. */
  onOpenFile: OpenFile;
  /** A sub-agent named in the transcript was clicked. */
  onOpenAgent: (threadId: string) => void;
  rightOpen: boolean;
  onToggleRight: () => void;
  onShowAgents: () => void;
};

type OpenFile = (path: string, line?: number) => void;

/** How far from its end, in pixels, the list still counts as being read at the end. */
const FOLLOW_WITHIN = 48;

/** Centre column: one conversation, with the agent's work shown as compact activity lines. */
export function ChatPane(props: Props) {
  const { kind, cwd, choice, rootId, onRootChange, onOpenFile } = props;
  const root = useThread(rootId);
  const items = useItems(rootId);
  const rootError = useError(rootId);
  const approvals = useApprovals(rootId);
  const usage = useUsage(rootId);
  const retry = useRetry(rootId);
  const notices = useNotices();
  const planRaw = usePlan(rootId);
  // A plan belongs to one turn: show it for the running or last turn only.
  const plan = planRaw && root?.turnId && planRaw.turnId === root.turnId ? planRaw : null;
  const agents = useAgentRows(rootId).filter((r) => r.depth > 0);
  // What is typed and why a send failed belong to one session; this component outlives them all.
  // A session that has no thread yet is keyed by its mode alone.
  const sessionKey = `${kind}:${rootId ?? ""}`;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sendErrors, setSendErrors] = useState<Record<string, string>>({});
  const input = drafts[sessionKey] ?? "";
  const localError = sendErrors[sessionKey] ?? "";
  const setInput = (text: string) => setDrafts((d) => ({ ...d, [sessionKey]: text }));
  // Being sent, by session as well: a new one opened meanwhile is free to send.
  const [sending, setSending] = useState<Record<string, boolean>>({});
  const listRef = useRef<HTMLDivElement>(null);

  // Without a thread, the folder tells one session of a mode from the next.
  const seat = rootId ? sessionKey : `${sessionKey}${cwd}`;
  const inTurn = root?.state === "running" || root?.state === "waiting";
  const running = inTurn || !!sending[seat];
  const pending = usePending(rootId);
  const returned = useReturned(rootId);
  const switching = !!(root && choice.provider && root.provider && choice.provider !== root.provider);

  // The list follows its end while the reader is there, and stops once they scroll up to
  // read: a turn that streams would otherwise pull them back down with every word.
  const following = useRef(true);
  const onListScroll = () => {
    const el = listRef.current;
    if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_WITHIN;
  };
  // A session opens at its end.
  useEffect(() => {
    following.current = true;
  }, [rootId]);
  // A question takes its room from the list, so the step it asks about would slip out of view.
  useEffect(() => {
    if (following.current) listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [items, rootId, approvals.length, pending.length]);

  // Messages the agent did not get to read come back in front of what is being typed. Those of
  // another session wait until it is opened.
  useEffect(() => {
    const text = rootId && returned ? takeReturned(rootId) : "";
    if (text) setDrafts((d) => ({ ...d, [sessionKey]: d[sessionKey] ? `${text}\n${d[sessionKey]}` : text }));
  }, [rootId, returned, sessionKey]);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || (running && !(inTurn && rootId))) return;
    // Whoever sends a message wants to see what comes of it.
    following.current = true;
    if (inTurn && rootId) {
      setDrafts(({ [sessionKey]: _sent, ...rest }) => rest);
      addToTurn(rootId, text, choice.model);
      return;
    }
    // The session the message ends up in: the thread it creates or forks gets a key of its own.
    // (State updaters run later, so each one is given the key as it is now.)
    let key = sessionKey;
    const without = <T,>(all: Record<string, T>, k: string) => {
      const { [k]: _gone, ...rest } = all;
      return rest;
    };
    const started = key;
    // The message did not go: put it back, unless something else was typed meanwhile.
    const giveBack = () => {
      const at = key;
      setDrafts((d) => (d[at] ? d : { ...d, [at]: text }));
    };
    setDrafts((d) => without(d, started));
    setSendErrors((e) => without(e, started));
    // Every key the message is under way in; it is under way in none once this is over.
    const seats = [seat];
    setSending((b) => ({ ...b, [seat]: true }));
    try {
      const opts = { kind, defaultProvider: props.catalog.providers[0]?.id ?? "" };
      let id = rootId;
      const moveTo = (next: string) => {
        const from = key;
        const to = `${kind}:${next}`;
        key = to;
        seats.push(to);
        setSending((b) => ({ ...b, [to]: true }));
        // Whatever was typed while the thread was being made goes with the conversation, unless
        // the user has left it: then it was typed for the session they went to.
        if (onRootChange(next) !== false) setDrafts((d) => (d[from] ? { ...without(d, from), [to]: d[from] } : d));
      };
      if (!id) {
        id = await startThread(cwd, choice, opts);
        moveTo(id);
      } else if (switching) {
        // Same conversation, different provider: fork it there and continue.
        id = await switchProvider(id, cwd, choice, opts);
        moveTo(id);
      }
      // Of a turn the server refuses the store keeps the reason, and the message to take back.
      await sendTurn(id, text, choice.model);
    } catch (e) {
      const at = key;
      setSendErrors((all) => ({ ...all, [at]: String(e) }));
      giveBack();
    } finally {
      setSending((b) => seats.reduce(without, b));
    }
  }, [input, sessionKey, seat, running, inTurn, rootId, switching, cwd, choice, kind, props.catalog, onRootChange]);

  const error = localError || rootError;
  const title = sessionTitle(root, items) || (kind === "chat" ? "New chat" : "New session");
  const active = agents.filter((a) => a.state === "running" || a.state === "waiting").length;
  const finished = agents.length - active;

  return (
    <section className="chat">
      <header className="chat-header">
        <span className="chat-title ellipsis">{title}</span>
        {agents.length > 0 && (
          <button className={`pill ${active ? "live" : ""}`} onClick={props.onShowAgents} title="Show the agents of this session">
            <Icon name="agent" size={14} />
            {active ? `${active} subagent${active > 1 ? "s" : ""} running` : `${agents.length} subagent${agents.length > 1 ? "s" : ""}`}
            {active > 0 && finished > 0 && <span className="muted"> · {finished} done</span>}
          </button>
        )}
        <span className="grow" />
        {kind === "code" && (
          <button className="icon-btn" onClick={props.onToggleRight} title={props.rightOpen ? "Hide the side pane" : "Show files, changes and terminal"} aria-label="Toggle side pane">
            <Icon name="panel" />
          </button>
        )}
      </header>

      <div className="items" ref={listRef} onScroll={onListScroll}>
        <div className="items-inner">
          {items.length === 0 && (
            <div className="welcome">
              <Logo size={40} />
              <div className="welcome-title">{kind === "chat" ? "Ask anything" : "What should we work on?"}</div>
              <div className="welcome-sub">
                {kind === "chat" ? (
                  "Chat is read-only: nothing here changes your files."
                ) : (
                  <>
                    <Icon name="folder" size={14} /> {basename(cwd) || cwd}
                  </>
                )}
              </div>
            </div>
          )}
          {notices.map((n) => (
            <div key={n.id} className="notice small" role="status">
              <span>{n.text}</span>
              <button className="icon-btn" onClick={() => dismissNotice(n.id)} title="Dismiss" aria-label="Dismiss the warning">
                <Icon name="x" size={13} />
              </button>
            </div>
          ))}
          <Transcript items={items} running={running} plan={plan} retry={retry} links={kind === "code"} onOpenFile={onOpenFile} onOpenAgent={props.onOpenAgent} />
          {pending.length > 0 && <PendingMessages list={pending} asked={approvals.length > 0} />}
          {error && <div className="error small">{error}</div>}
        </div>
      </div>

      <div className="composer-wrap">
        {approvals.map((a) => (
          <ApprovalView key={a.key} approval={a} />
        ))}
        <div className="composer">
          <textarea
            value={input}
            rows={2}
            placeholder={inTurn ? "Add to the running task" : kind === "chat" ? "Message hcodex" : "Message or give a task"}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends; Shift+Enter adds a line. Ignore Enter while an IME is composing.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="composer-bar">
            <ModelPicker catalog={props.catalog} value={choice} onChange={props.onChoice} />
            {switching && (
              <span className="tiny warn" title="The next message continues this conversation on the new provider">
                switches provider
              </span>
            )}
            <span className="grow" />
            {running && rootId && (
              <button className="send stop" onClick={() => interrupt(rootId)} title="Stop" aria-label="Stop">
                <Icon name="stop" size={14} />
              </button>
            )}
            {(!(running && rootId) || (inTurn && input.trim())) && (
              <button className="send" onClick={send} disabled={!input.trim()} title={inTurn ? "Add to the running task (Enter)" : "Send (Enter)"} aria-label="Send">
                <Icon name="up" size={14} />
              </button>
            )}
          </div>
        </div>
        <div className="composer-status">
          <span className="ellipsis">
            {kind === "chat" ? "Read-only: answers without touching your files" : "Edits stay inside the workspace; anything else asks first"}
          </span>
          <span className="grow" />
          <ContextMeter usage={usage} threadId={rootId} running={running} />
        </div>
      </div>
    </section>
  );
}

/** Messages for the running turn that the agent has not read yet; `asked`: it waits for an answer first. */
function PendingMessages({ list, asked }: { list: Pending[]; asked: boolean }) {
  return (
    <>
      {list.map((p) => (
        <div key={p.id} className="msg user pending">
          {p.text}
        </div>
      ))}
      <div className="pending-note tiny muted" role="status">
        {`The agent reads ${list.length === 1 ? "it" : "them"} ${asked ? "after you answer the question below" : "at its next step"}`}
      </div>
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="icon-btn"
      title="Copy"
      aria-label="Copy the answer"
      onClick={() =>
        navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          },
          () => {},
        )
      }
    >
      <Icon name={copied ? "check" : "copy"} size={14} />
    </button>
  );
}

const Caret = () => (
  <span className="caret">
    <Icon name="chevronRight" size={11} />
  </span>
);

type ItemProps = { ui: UiItem; time?: string; onOpenFile?: OpenFile; onOpenAgent: (threadId: string) => void };

/** `retry`: why the last request is being sent again, while it is. */
const Working = ({ retry }: { retry: string }) => (
  <>
    <div className="working" aria-live="polite">
      <i />
      <i />
      <i />
      Working
    </div>
    {retry && (
      <div className="retry muted small" role="status">
        {retry}
      </div>
    )}
  </>
);

export type Block = { kind: "msg"; ui: UiItem } | { kind: "act"; items: UiItem[] };

/** Messages and notices stay on their own; everything the agent did between two is one activity block. */
export function toBlocks(items: UiItem[]): Block[] {
  const blocks: Block[] = [];
  for (const ui of items) {
    const t = ui.item.type;
    if (t === "userMessage" || t === "agentMessage" || t === "notice") {
      blocks.push({ kind: "msg", ui });
    } else {
      const last = blocks[blocks.length - 1];
      if (last?.kind === "act") last.items.push(ui);
      else blocks.push({ kind: "act", items: [ui] });
    }
  }
  return blocks;
}

type TranscriptProps = {
  items: UiItem[];
  running: boolean;
  plan: Plan | null;
  /** Why the last request is being sent again, while it is. */
  retry?: string;
  /** Whether a file an answer names opens. A chat has no workspace, and nowhere to show a file. */
  links?: boolean;
  onOpenFile: OpenFile;
  onOpenAgent: (threadId: string) => void;
};

/** A thread as it is read: messages, and between them the work done, folded into blocks. */
export function Transcript({ items, running, plan, retry = "", links = true, onOpenFile, onOpenAgent }: TranscriptProps) {
  const blocks = useMemo(() => toBlocks(items), [items]);
  let lastUser = -1;
  blocks.forEach((b, i) => {
    if (b.kind === "msg" && b.ui.item.type === "userMessage") lastUser = i;
  });
  // The plan goes at the top of the current turn's first activity block.
  const planAt = plan ? blocks.findIndex((b, i) => i > lastUser && b.kind === "act") : -1;
  const last = blocks.length - 1;
  return (
    <>
      {blocks.map((b, i) =>
        b.kind === "msg" ? (
          <ItemView key={itemKey(b.ui)} ui={b.ui} onOpenFile={links ? onOpenFile : undefined} onOpenAgent={onOpenAgent} />
        ) : (
          <ActivityBlock
            key={itemKey(b.items[0])}
            items={b.items}
            live={running && i === last}
            plan={i === planAt ? plan : null}
            retry={retry}
            onOpenFile={onOpenFile}
            onOpenAgent={onOpenAgent}
          />
        ),
      )}
      {plan && planAt < 0 && <PlanCard plan={plan} />}
      {running && (blocks.length === 0 || blocks[last].kind !== "act") && <Working retry={retry} />}
    </>
  );
}

type ActivityProps = { items: UiItem[]; live: boolean; plan: Plan | null; retry: string; onOpenFile: OpenFile; onOpenAgent: (threadId: string) => void };

type Row = { kind: "files"; items: UiItem[] } | { kind: "item"; ui: UiItem };

/** How long one step took, or has been running; nothing when its start is unknown (history). */
export function rowTime(ui: UiItem, now: number): string | undefined {
  if (!ui.startedAt) return undefined;
  const end = ui.completedAt ?? (ui.done ? null : now);
  return end == null ? undefined : elapsed(end - ui.startedAt);
}

/** "Thinking · 2m 14s": the steps of one stretch of work, each a line that opens on click. */
function ActivityBlock({ items, live, plan, retry, onOpenFile, onOpenAgent }: ActivityProps) {
  const settled = items.every((x) => x.done);
  const now = useNow(live || !settled);
  const started = items.reduce((m, x) => (x.startedAt && (!m || x.startedAt < m) ? x.startedAt : m), 0);
  const ended = items.reduce((m, x) => (x.completedAt && x.completedAt > m ? x.completedAt : m), 0);
  const ms = started ? (live || !settled ? now : ended || now) - started : null;
  const rows: Row[] = [];
  for (const ui of items) {
    const prev = rows[rows.length - 1];
    if (ui.item.type === "fileChange") {
      if (prev?.kind === "files") prev.items.push(ui);
      else rows.push({ kind: "files", items: [ui] });
    } else {
      rows.push({ kind: "item", ui });
    }
  }
  return (
    <details className="turn-block" open>
      <summary>
        <span className={`think ${live ? "live" : ""}`}>
          <Icon name="spark" size={14} />
        </span>
        Thinking
        {ms != null && <span className="muted">{elapsed(ms)}</span>}
        <Caret />
      </summary>
      <div className="turn-rows">
        {plan && <PlanCard plan={plan} />}
        {rows.map((r) =>
          r.kind === "files" ? (
            <FileGroup key={itemKey(r.items[0])} items={r.items} onOpenFile={onOpenFile} />
          ) : (
            <ItemView key={itemKey(r.ui)} ui={r.ui} time={rowTime(r.ui, now)} onOpenAgent={onOpenAgent} />
          ),
        )}
        {live && (settled || retry) && <Working retry={retry} />}
      </div>
    </details>
  );
}

/** The agent's task list, as it updates it (`update_plan`). */
function PlanCard({ plan }: { plan: Plan }) {
  if (!plan.steps.length) return null;
  return (
    <div className="plan-card" title={plan.explanation ?? undefined}>
      {plan.steps.map((s, i) => (
        <div key={i} className={`plan-step ${s.status}`}>
          <span className="plan-icon">
            {s.status === "completed" ? (
              <span className="ok">
                <Icon name="check" size={13} />
              </span>
            ) : s.status === "inProgress" ? (
              <i className="spin" />
            ) : (
              <i className="dot" />
            )}
          </span>
          <span>{s.step}</span>
        </div>
      ))}
    </div>
  );
}

/** `path` is where the file is now; `from` is where it was, when the change moved it. */
type Change = { path: string; from: string | null; kind: "add" | "delete" | "update"; diff: string };

/** Files changed in one go: one group with the total; each file opens its diff in place. */
function FileGroup({ items, onOpenFile }: { items: UiItem[]; onOpenFile: OpenFile }) {
  const files = useMemo(() => {
    const out: Array<{ key: string; c: Change; file: FileDiff | null }> = [];
    for (const ui of items) {
      if (ui.item.type !== "fileChange") continue;
      ui.item.changes.forEach((ch, n) => {
        const moved = ch.kind.type === "update" ? ch.kind.move_path : null;
        const c: Change = { path: moved || ch.path, from: moved ? ch.path : null, kind: ch.kind.type, diff: ch.diff };
        // Not the path: one file is often changed twice in a row.
        out.push({ key: `${itemKey(ui)}:${n}`, c, file: parseDiff(changeAsDiff(c.path, c.kind, c.diff))[0] ?? null });
      });
    }
    return out;
  }, [items]);
  const status = items.some((ui) => ui.item.type === "fileChange" && ui.item.status === "inProgress" && !ui.done)
    ? "applying…"
    : items.some((ui) => ui.item.type === "fileChange" && (ui.item.status === "failed" || ui.item.status === "declined"))
      ? "failed"
      : "";
  if (files.length === 0) return null;
  if (files.length === 1) return <FileRow c={files[0].c} file={files[0].file} status={status} onOpenFile={onOpenFile} />;
  const words = new Set(files.map((f) => changeWord(f.c, f.file)));
  const word = words.size === 1 ? changeWord(files[0].c, files[0].file) : "Changed";
  // Two changes to one file are one file: the count is of files, and says so when it differs.
  const paths = new Set(files.map((f) => f.c.path)).size;
  const count = paths === files.length ? `${paths} files` : `${paths} ${paths === 1 ? "file" : "files"} in ${files.length} changes`;
  const added = files.reduce((n, f) => n + (f.file?.added ?? diffStat(f.c.diff).added), 0);
  const removed = files.reduce((n, f) => n + (f.file?.removed ?? diffStat(f.c.diff).removed), 0);
  return (
    <details className="act file-group" open>
      <summary>
        <Icon name="diff" size={14} />
        <span className="name">
          {word} {count}
        </span>
        {added > 0 && <span className="plus">+{added}</span>}
        {removed > 0 && <span className="minus">-{removed}</span>}
        {status && <span className="muted">{status}</span>}
        <Caret />
      </summary>
      {files.map((f) => (
        <FileRow key={f.key} c={f.c} file={f.file} status="" onOpenFile={onOpenFile} />
      ))}
    </details>
  );
}

function FileRow({ c, file, status, onOpenFile }: { c: Change; file: FileDiff | null; status: string; onOpenFile: OpenFile }) {
  const { added, removed } = file ? { added: file.added, removed: file.removed } : diffStat(c.diff);
  return (
    <details className="act file-row">
      <summary>
        <span className="tile">
          <FileIcon name={c.path} />
        </span>
        <span className="muted">{changeWord(c, file)}</span>
        <span className="name ellipsis" title={c.from ? `${c.from} → ${c.path}` : undefined}>
          {c.from ? `${basename(c.from)} → ${basename(c.path)}` : basename(c.path)}
        </span>
        {added > 0 && <span className="plus">+{added}</span>}
        {removed > 0 && <span className="minus">-{removed}</span>}
        {status && <span className="muted">{status}</span>}
        <span className="grow" />
        {c.kind !== "delete" && (
          <button
            className="icon-btn"
            title="Open the file"
            aria-label={`Open ${c.path}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onOpenFile(c.path);
            }}
          >
            <Icon name="edit" size={13} />
          </button>
        )}
        <Caret />
      </summary>
      <div className="inline-diff">{file ? <FileSection file={file} onOpen={onOpenFile} /> : <pre className="diff-raw mono">{c.diff}</pre>}</div>
    </details>
  );
}

/** Added and removed line counts of a unified diff. */
export function diffStat(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

const CHANGE_WORD = { add: "Created", delete: "Deleted", update: "Edited" } as const;

/** What happened to a file. One that was moved and also edited reads as edited. */
function changeWord(c: Change, file: FileDiff | null): string {
  const { added, removed } = file ?? diffStat(c.diff);
  return c.from && added + removed === 0 ? "Moved" : CHANGE_WORD[c.kind];
}

function ItemView({ ui, time, onOpenFile, onOpenAgent }: ItemProps) {
  const { item, stream, done } = ui;
  const threads = useThreads();
  const agentName = (id: string) => (threads[id] ? agentLabel(threads[id]) : `agent ${id.slice(-6)}`);
  const T = time ? <span className="row-time">{time}</span> : null;
  switch (item.type) {
    case "notice":
      return (
        <div className="notice small" role="status">
          {item.text}
        </div>
      );
    case "userMessage":
      return <div className="msg user">{item.content.map((c) => ("text" in c ? c.text : `[${c.type}]`)).join("")}</div>;
    case "agentMessage": {
      // The final text once there is one. An answer that was stopped never gets it: what it
      // had streamed by then is all there is, and stays.
      const text = done ? item.text || stream : stream;
      return (
        <div className="msg assistant">
          <Markdown text={text} onOpenFile={onOpenFile} />
          {done && text && (
            <div className="msg-actions">
              <CopyButton text={text} />
            </div>
          )}
        </div>
      );
    }
    case "reasoning": {
      // While the agent is thinking there is no summary yet: what has streamed of it is shown.
      if (!item.summary.length && !stream.trim()) return null;
      // The summary's first line says what the agent was thinking about; the rest opens on click.
      const text = (item.summary.length ? item.summary.join("\n") : stream).replace(/\*\*/g, "").trim();
      const first = text.split("\n").find((l) => l.trim()) ?? "";
      const title = first.length > 120 ? `${first.slice(0, 120)}…` : first || "Thought";
      return (
        <details className="act">
          <summary>
            <Icon name="spark" size={14} />
            <span className="title" title={first}>
              {title}
            </span>
            <Caret />
            {T}
          </summary>
          <div className="act-body muted">{text}</div>
        </details>
      );
    }
    case "commandExecution": {
      const output = done ? (item.aggregatedOutput ?? stream) : stream;
      return (
        <details className="act">
          <summary>
            <Icon name="terminal" size={14} />
            <span className="mono ellipsis" title={item.command}>
              {displayCommand(item.command)}
            </span>
            {item.status !== "completed" && <span className="muted"> {item.status === "inProgress" ? (done ? "stopped" : "running…") : item.status}</span>}
            <Caret />
            {T}
          </summary>
          {output && <pre className="act-body mono">{output}</pre>}
        </details>
      );
    }
    case "plan":
      return (
        <details className="act" open>
          <summary>
            <Icon name="list" size={14} /> Plan <Caret />
          </summary>
          <pre className="act-body">{item.text}</pre>
        </details>
      );
    case "subAgentActivity":
      return (
        <div className="act link" onClick={() => onOpenAgent(item.agentThreadId)} title="Watch this agent">
          <Icon name="agent" size={14} />
          Sub-agent {item.kind} <span className="mono">{item.agentPath || agentName(item.agentThreadId)}</span>
          {item.model && <span className="muted"> · {item.model}</span>}
          {T}
        </div>
      );
    case "collabAgentToolCall":
      return (
        <>
          {item.receiverThreadIds.map((id) => (
            <div key={id} className="act link" onClick={() => onOpenAgent(id)} title="Watch this agent">
              <Icon name="agent" size={14} />
              {item.tool} <span className="mono">{agentName(id)}</span>
              {item.agentsStates[id] && <span className="muted"> · {item.agentsStates[id]?.status}</span>}
            </div>
          ))}
          {item.receiverThreadIds.length === 0 && (
            <div className="act">
              <Icon name="agent" size={14} />
              {item.tool} <span className="muted">{item.status === "inProgress" ? (done ? "stopped" : "…") : item.status}</span>
            </div>
          )}
        </>
      );
    case "mcpToolCall": {
      const head = (
        <>
          <Icon name="tool" size={14} />
          Tool <span className="mono">{item.server}.{item.tool}</span>
          {item.status !== "completed" && <span className="muted"> {item.status === "inProgress" ? (done ? "stopped" : "running…") : item.status}</span>}
        </>
      );
      if (!item.error) {
        return (
          <div className="act">
            {head}
            {T}
          </div>
        );
      }
      // Open: the reason is what the reader wants of a call that failed.
      return (
        <details className="act" open>
          <summary>
            {head}
            <Caret />
            {T}
          </summary>
          <pre className="act-body mono">{item.error.message}</pre>
        </details>
      );
    }
    default:
      return (
        <details className="act">
          <summary>
            <Icon name="tool" size={14} /> {item.type} <Caret />
            {T}
          </summary>
          <pre className="act-body mono">{JSON.stringify(item, null, 1)}</pre>
        </details>
      );
  }
}
