import { useMemo } from "react";
import { agentLabel, displayCommand, itemKey, useAgentRows, useAllItems, useThreads, type UiItem } from "../lib/store";
import { elapsed, useNow } from "../lib/time";
import { Icon, type IconName } from "./Icon";

export type TaskStatus = "running" | "done" | "failed";

type Task = {
  key: string;
  icon: IconName;
  label: string;
  /** Who ran it: "Main" or the sub-agent's label; empty for the sub-agent rows themselves. */
  who: string;
  status: TaskStatus;
  startedAt: number;
  completedAt: number | null;
  /** What opens on click: the command's output, the tool's arguments, nothing for an agent. */
  body: string;
  onClick?: () => void;
};

const STATUS_WORD: Record<TaskStatus, string> = { running: "running", done: "", failed: "Failed" };

export function commandStatus(ui: UiItem): TaskStatus {
  const item = ui.item;
  if (item.type !== "commandExecution") return "done";
  // Left in progress by a turn that was stopped: over, and neither a success nor a failure.
  if (item.status === "inProgress") return ui.done ? "done" : "running";
  if (item.status === "failed" || item.status === "declined" || (item.exitCode != null && item.exitCode !== 0)) return "failed";
  return "done";
}

/**
 * Every command, tool call and sub-agent of the session, running first, then finished:
 * what the agents are doing right now and what they did, with how long each took.
 */
export function TasksPane({ rootId, onSelectAgent }: { rootId: string | null; onSelectAgent: (threadId: string) => void }) {
  const rows = useAgentRows(rootId);
  const threads = useThreads();
  const all = useAllItems();

  const tasks = useMemo(() => {
    const list: Task[] = [];
    for (const row of rows) {
      const who = row.depth === 0 ? "Main" : agentLabel(row);
      for (const ui of all[row.id] ?? []) {
        const item = ui.item;
        if (item.type === "commandExecution") {
          list.push({
            key: `${row.id}:${itemKey(ui)}`,
            icon: "terminal",
            label: displayCommand(item.command),
            who,
            status: commandStatus(ui),
            startedAt: ui.startedAt,
            completedAt: ui.completedAt,
            body: ui.done ? (item.aggregatedOutput ?? ui.stream) : ui.stream,
          });
        } else if (item.type === "mcpToolCall") {
          list.push({
            key: `${row.id}:${itemKey(ui)}`,
            icon: "tool",
            label: `${item.server}.${item.tool}`,
            who,
            status: item.status === "inProgress" && !ui.done ? "running" : item.status === "failed" ? "failed" : "done",
            startedAt: ui.startedAt,
            completedAt: ui.completedAt,
            body: `${item.error ? `${item.error.message}\n\n` : ""}${JSON.stringify(item.arguments, null, 2)}`,
          });
        } else if (item.type === "subAgentActivity" && item.kind === "started") {
          const agent = threads[item.agentThreadId];
          const state = agent?.state;
          list.push({
            key: `agent:${item.agentThreadId}`,
            icon: "agent",
            label: `Sub-agent ${item.agentPath || (agent ? agentLabel(agent) : item.agentThreadId.slice(-6))}${item.model ? ` · ${item.model}` : ""}`,
            who,
            status: state === "running" || state === "waiting" ? "running" : state === "error" ? "failed" : "done",
            startedAt: ui.startedAt,
            // The "started" item itself completes at once; the agent's time is its turn's.
            completedAt: agent?.turnStartedAt ? null : agent?.lastTurnMs && ui.startedAt ? ui.startedAt + agent.lastTurnMs : null,
            body: "",
            onClick: () => onSelectAgent(item.agentThreadId),
          });
        }
      }
    }
    const running = list.filter((t) => t.status === "running").sort((a, b) => b.startedAt - a.startedAt);
    const finished = list.filter((t) => t.status !== "running").sort((a, b) => (b.completedAt ?? b.startedAt) - (a.completedAt ?? a.startedAt));
    return { running, finished };
  }, [rows, all, threads, onSelectAgent]);

  const now = useNow(tasks.running.length > 0);

  if (!tasks.running.length && !tasks.finished.length) {
    return (
      <div className="empty small">
        <Icon name="pulse" size={22} />
        Commands, tools and sub-agents of this session show here as they run.
      </div>
    );
  }

  const row = (t: Task) => {
    // A finished task with no known end (an agent from history) shows no time, not a running clock.
    const end = t.completedAt ?? (t.status === "running" ? now : null);
    const ms = t.startedAt && end != null ? end - t.startedAt : null;
    const summary = (
      <>
        <Icon name={t.icon} size={14} />
        <span className={`label ${t.icon === "terminal" ? "mono" : ""}`} title={t.label}>
          {t.label}
        </span>
        {t.who !== "Main" && <span className="tiny muted who">{t.who}</span>}
        {t.status === "failed" ? (
          <span className="badge err">{STATUS_WORD.failed}</span>
        ) : ms != null ? (
          <span className="row-time">{elapsed(ms)}</span>
        ) : null}
      </>
    );
    if (t.onClick) {
      return (
        <div key={t.key} className="act link task" onClick={t.onClick} title="Watch this agent">
          {summary}
        </div>
      );
    }
    return (
      <details key={t.key} className="act task">
        <summary>{summary}</summary>
        {t.body ? <pre className="act-body mono">{t.body}</pre> : <div className="act-body muted">No output.</div>}
      </details>
    );
  };

  return (
    <div className="tasks">
      {tasks.running.length > 0 && (
        <>
          <div className="tasks-group">
            <i className="live-dot" /> Running {tasks.running.length}
          </div>
          {tasks.running.map(row)}
        </>
      )}
      {tasks.finished.length > 0 && (
        <>
          <div className="tasks-group">Finished {tasks.finished.length}</div>
          {tasks.finished.map(row)}
        </>
      )}
    </div>
  );
}
