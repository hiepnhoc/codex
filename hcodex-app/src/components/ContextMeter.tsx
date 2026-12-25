import { useEffect, useRef, useState } from "react";
import { compactThread, type Usage } from "../lib/store";
import { compact } from "../lib/tokens";

type Props = {
  usage: Usage | null;
  /** The thread the numbers belong to; compacting acts on it. */
  threadId: string | null;
  running: boolean;
};

const count = (n: number) => n.toLocaleString("en-US");

/** The context in use, in the status line; a click opens what the server reports about it. */
export function ContextMeter({ usage, threadId, running }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!usage) return null;
  const { used, window, last, total } = usage;
  const percent = window ? Math.min(100, Math.round((used / window) * 100)) : null;

  const compactNow = async () => {
    if (!threadId || busy) return;
    setBusy(true);
    setError("");
    try {
      await compactThread(threadId);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="context" ref={rootRef}>
      <button
        type="button"
        className={`context-btn ${open ? "open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="What the context window holds"
        onClick={() => {
          setError("");
          setOpen((o) => !o);
        }}
      >
        <span>{compact(used)} tokens</span>
        {percent != null && (
          <>
            <span className={`meter ${percent >= 80 ? "high" : ""}`} title={`${percent}% of the context window used`}>
              <i style={{ width: `${percent}%` }} />
            </span>
            <span>{percent}%</span>
          </>
        )}
      </button>
      {open && (
        <div className="context-menu" role="dialog" aria-label="Context window">
          <div className="context-head">
            {window ? (
              <>
                <b>{count(used)}</b> of {count(window)} tokens
              </>
            ) : (
              <>
                <b>{count(used)}</b> tokens · this model's window is not known
              </>
            )}
          </div>
          {percent != null && window != null && (
            <>
              <span className={`meter wide ${percent >= 80 ? "high" : ""}`}>
                <i style={{ width: `${percent}%` }} />
              </span>
              <div className="context-free">
                {percent}% used · {count(Math.max(0, window - used))} free
              </div>
            </>
          )}
          <table className="context-table">
            <tbody>
              <tr>
                <th colSpan={2}>Last request</th>
              </tr>
              <Row label="Input" value={last.inputTokens} />
              <Row label="from cache" value={last.cachedInputTokens} sub />
              {last.cacheWriteInputTokens > 0 && <Row label="written to cache" value={last.cacheWriteInputTokens} sub />}
              <Row label="Output" value={last.outputTokens} />
              {last.reasoningOutputTokens > 0 && <Row label="reasoning" value={last.reasoningOutputTokens} sub />}
              <tr>
                <th colSpan={2}>Whole session</th>
              </tr>
              <Row label="Input" value={total.inputTokens} />
              <Row label="from cache" value={total.cachedInputTokens} sub />
              <Row label="Output" value={total.outputTokens} />
            </tbody>
          </table>
          <div className="context-note">The provider reports these totals only: there is no split by tool, file or prompt.</div>
          {error && (
            <div className="error small" role="alert">
              {error}
            </div>
          )}
          <button type="button" className="ghost small" disabled={!threadId || running || busy} onClick={compactNow} title={running ? "Wait for the turn to finish" : "Summarise the conversation so far to free context"}>
            {busy ? "Compacting…" : "Compact now"}
          </button>
        </div>
      )}
    </span>
  );
}

function Row({ label, value, sub }: { label: string; value: number; sub?: boolean }) {
  return (
    <tr className={sub ? "sub" : ""}>
      <td>{label}</td>
      <td className="num">{count(value)}</td>
    </tr>
  );
}
