import { Component, type ReactNode } from "react";

/**
 * Without this an error while drawing leaves an empty window and no way out of it. React
 * itself writes the error to the console, which goes to the app's log (`lib/log.ts`).
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    // `throw null` is an error too.
    return { error: error ?? "unknown error" };
  }

  render() {
    const { error } = this.state;
    if (error == null) return this.props.children;
    const stack = error instanceof Error ? error.stack : "";
    return (
      <div className="boot status-error" role="alert">
        <div className="brand">Something in the app broke</div>
        <div className="mono small">{String(error)}</div>
        <div className="muted small">Reload starts the app again. Your sessions are saved; edits to open files that were not saved are lost.</div>
        {stack && <pre className="mono tiny logs-pre">{stack}</pre>}
        <button className="primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
