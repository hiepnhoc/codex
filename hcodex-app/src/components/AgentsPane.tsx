import { useEffect, useRef, useState } from "react";
import { useAgentNotes, type AgentNotes, type Mail, type Memory } from "../lib/paneMemory";
import {
  agentLabel,
  interrupt,
  loadHistory,
  messageAgent,
  takesDirectInput,
  useAgentRows,
  useError,
  useItems,
  usePlan,
  useRetry,
  type AgentRow,
  type AgentState,
} from "../lib/store";
import { elapsed, useNow } from "../lib/time";
import { Transcript } from "./ChatPane";
import { Icon } from "./Icon";

type Props = {
  rootId: string | null;
  /** The sub-agent to show; null, or one that is gone, shows the first that is working. */
  agentId: string | null;
  onSelect: (threadId: string) => void;
  onOpenFile: (path: string, line?: number) => void;
  /** Whether a file an answer names opens; see `Transcript`. */
  links?: boolean;
  /** Kept by the pane around this one; without it the notes last as long as the pane is shown. */
  notes?: Memory<AgentNotes>;
};

const STATE_WORD: Record<AgentState, string> = {
  running: "running",
  waiting: "needs approval",
  idle: "idle",
  done: "done",
  error: "error",
  closed: "closed",
  notLoaded: "done",
};

export function detail(row: AgentRow, now: number): string {
  const parts = [STATE_WORD[row.state]];
  if (row.model) parts.push(row.model);
  if (row.turnStartedAt) parts.push(elapsed(now - row.turnStartedAt));
  else if (row.lastTurnMs != null) parts.push(elapsed(row.lastTurnMs));
  return parts.join(" · ");
}

const isActive = (r: AgentRow) => r.state === "running" || r.state === "waiting";

/** The sub-agents of the session: who they are and how they are doing, and one of them in full. */
export function AgentsPane({ rootId, agentId, onSelect, onOpenFile, links, notes }: Props) {
  const rows = useAgentRows(rootId).filter((r) => r.depth > 0);
  const now = useNow(rows.some(isActive));
  // By agent: looking at another agent and coming back loses neither.
  const own = useAgentNotes();
  const [{ drafts, mail }, setNotes] = notes ?? own;
  // Without a choice the pane picks an agent once and stays on it; following whichever agent
  // is working would swap the transcript under the reader.
  const picked = useRef<string | null>(null);

  if (rows.length === 0) {
    return (
      <div className="empty small">
        <Icon name="agent" size={22} />
        No sub-agents in this session. When the agent starts one, it shows here.
      </div>
    );
  }

  const byId = (id: string | null) => rows.find((r) => r.id === id);
  const shown = byId(agentId) ?? byId(picked.current) ?? rows.find(isActive) ?? rows[0];
  picked.current = shown.id;
  const running = rows.filter(isActive).length;
  const failed = rows.filter((r) => r.state === "error").length;
  const finished = rows.length - running - failed;
  const summary = [running ? `${running} running` : null, finished ? `${finished} done` : null, failed ? `${failed} failed` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="agents-pane">
      {/* The pane is the container the stylesheet measures, and a container
          cannot restyle itself, so the row-or-column choice sits one level in. */}
      <div className="agents-split">
      <div className="agents-list">
        <div className="agents-title">
          Agents <span className="muted">({rows.length})</span>
          <span className="muted tiny agents-summary">{summary}</span>
        </div>
        <div role="listbox" aria-label="Sub-agents">
          {rows.map((row) => (
            <div
              key={row.id}
              role="option"
              aria-selected={row.id === shown.id}
              tabIndex={0}
              className={`agent-row ${row.id === shown.id ? "selected" : ""}`}
              style={{ paddingLeft: 8 + (row.depth - 1) * 14 }}
              onClick={() => onSelect(row.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(row.id);
                }
              }}
              title={row.activity}
            >
              <div className="agent-row-head">
                <span className={`dot agent-${row.state}`} />
                <span className="agent-name">{agentLabel(row)}</span>
                <span className="muted tiny agent-detail">{detail(row, now)}</span>
              </div>
              {row.activity && <div className="agent-activity mono tiny muted">{row.activity}</div>}
            </div>
          ))}
        </div>
      </div>
      <AgentView
        key={shown.id}
        agent={shown}
        now={now}
        draft={drafts[shown.id] ?? ""}
        setDraft={(text) => setNotes((n) => ({ ...n, drafts: { ...n.drafts, [shown.id]: text } }))}
        mail={mail[shown.id] ?? NO_MAIL}
        addMail={(m) => setNotes((n) => ({ ...n, mail: { ...n.mail, [shown.id]: [...(n.mail[shown.id] ?? []), m] } }))}
        onSelect={onSelect}
        onOpenFile={onOpenFile}
        links={links}
      />
      </div>
    </div>
  );
}

const NO_MAIL: Mail[] = [];

type ViewProps = {
  agent: AgentRow;
  now: number;
  draft: string;
  setDraft: (text: string) => void;
  mail: Mail[];
  addMail: (m: Mail) => void;
  onSelect: (threadId: string) => void;
  onOpenFile: (path: string, line?: number) => void;
  links?: boolean;
};

function AgentView({ agent, now, draft, setDraft, mail, addMail, onSelect, onOpenFile, links }: ViewProps) {
  const items = useItems(agent.id);
  const error = useError(agent.id);
  const retry = useRetry(agent.id);
  const planRaw = usePlan(agent.id);
  const plan = planRaw && agent.turnId && planRaw.turnId === agent.turnId ? planRaw : null;
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  // An agent's task prompt and its earlier turns are only in its saved history.
  useEffect(() => {
    if (!agent.historyLoaded) loadHistory(agent.id);
  }, [agent.id, agent.historyLoaded]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [items, mail]);

  const direct = takesDirectInput(agent);
  const working = agent.state === "running" || agent.state === "waiting";
  const gone = agent.state === "closed" || agent.state === "notLoaded";
  const hint = gone
    ? "This agent has finished and was unloaded, so nothing can reach it."
    : direct
      ? ""
      : working
        ? "Its parent runs this agent, so this goes as mail: it reads it at its next step."
        : "Its parent runs this agent, so this goes as mail: it reads it when Main next wakes it.";

  const send = async () => {
    const text = draft.trim();
    if (!text || busy || gone) return;
    setBusy(true);
    setSendError("");
    setDraft("");
    try {
      if ((await messageAgent(agent.id, text)) === "mail") addMail({ text, at: Date.now(), working });
    } catch (e) {
      setSendError(e instanceof Error ? e.message : String(e));
      setDraft(text);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="agent-view">
      <div className="agent-view-head">
        <span className={`dot agent-${agent.state}`} />
        <span className="agent-name">{agentLabel(agent)}</span>
        <span className="muted tiny">{detail(agent, now)}</span>
        <span className="grow" />
        {working && (
          <button className="ghost small" onClick={() => interrupt(agent.id)} title="Stop this agent's turn">
            <Icon name="stop" size={12} /> Stop
          </button>
        )}
      </div>
      <div className="items" ref={listRef}>
        <div className="items-inner">
          {items.length === 0 && mail.length === 0 && <div className="muted small">Nothing from this agent yet.</div>}
          <Transcript items={items} running={agent.state === "running"} plan={plan} retry={retry} links={links} onOpenFile={onOpenFile} onOpenAgent={onSelect} />
          {mail.map((m) => (
            <div key={m.at} className="agent-mail">
              <div className="agent-mail-text">{m.text}</div>
              <div className="muted tiny">Sent as mail · {m.working ? "it reads it at its next step" : "it reads it when Main next wakes it"}</div>
            </div>
          ))}
          {error && <div className="error small">{error}</div>}
        </div>
      </div>
      <div className="agent-composer">
        {sendError && (
          <div className="error small" role="alert">
            {sendError}
          </div>
        )}
        <div className={`composer ${gone ? "disabled" : ""}`}>
          <textarea
            value={draft}
            disabled={gone}
            rows={2}
            aria-label={`Message ${agentLabel(agent)}`}
            placeholder={gone ? "This agent is gone" : `Message ${agentLabel(agent)}`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="composer-bar">
            <span className="muted tiny agent-hint">{hint}</span>
            <span className="grow" />
            <button className="send" onClick={send} disabled={gone || busy || !draft.trim()} title="Send (Enter)" aria-label="Send">
              <Icon name="up" size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
