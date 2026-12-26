import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { forwardLogs } from "./lib/log";
import { transport } from "./lib/transport";

// Visible in `pnpm tauri dev` output.
forwardLogs(window, console, (level, message) => transport.log(level, message));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
