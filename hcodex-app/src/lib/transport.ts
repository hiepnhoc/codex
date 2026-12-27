/**
 * How JSON-RPC lines reach `hcodex app-server`.
 *
 * - In the desktop app: the Tauri backend spawns app-server and bridges its stdio.
 * - In a plain browser, for developing and testing the UI without the native shell:
 *     hcodex app-server --listen ws://127.0.0.1:4599
 *     HCODEX_APP_WS=ws://127.0.0.1:4599 pnpm dev
 *   then open http://localhost:1420/?cwd=<workspace>. The page talks to `/codex-ws`, which
 *   the dev server forwards (see vite.config.ts); `?ws=<url>` overrides the endpoint.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Notification } from "./notify";

export type ServerInfo = { codex_bin: string; codex_home: string | null; pid: number };

export type TransportHandlers = {
  onLine: (line: string) => void;
  onLog: (line: string) => void;
  onExit: () => void;
};

export interface Transport {
  /** Starts the server. Which program and which home is the backend's own decision, never the page's. */
  start(handlers: TransportHandlers): Promise<ServerInfo>;
  send(line: string): Promise<void>;
  stop(): Promise<void>;
  /** The folder the app was started in, when that names a project; `""` when it does not. */
  defaultCwd(): Promise<string>;
  log(level: string, message: string): void;
  /** Tells the window whether closing it would lose something, so that it asks first. */
  setUnsaved(unsaved: boolean): void;
  /** `cb` runs when the user closed the window and it stayed open for the page to ask. */
  onCloseRequest(cb: () => void): () => void;
  /** Closes the window, whatever is unsaved. */
  closeWindow(): void;
  /** Whether the user has the window in front of them. */
  inFront(): Promise<boolean>;
  /** Shows a notification of the system. One it does not take is only logged. */
  notify(n: Notification): void;
  /** `cb` runs when a notification was clicked, with its session; the window is in front by then. */
  onNotificationClick(cb: (threadId: string | null) => void): () => void;
}

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

class TauriTransport implements Transport {
  private unlisten: Array<() => void> = [];

  async start(handlers: TransportHandlers) {
    this.unlisten.push(
      await listen<string>("codex-rpc", (e) => handlers.onLine(e.payload)),
      await listen<string>("codex-log", (e) => handlers.onLog(e.payload)),
      await listen("codex-exit", () => handlers.onExit()),
    );
    return invoke<ServerInfo>("start_server");
  }

  async send(line: string) {
    await invoke("rpc_send", { line });
  }

  async stop() {
    this.unlisten.forEach((u) => u());
    this.unlisten = [];
    await invoke("stop_server");
  }

  defaultCwd() {
    return invoke<string>("default_cwd");
  }

  log(level: string, message: string) {
    invoke("frontend_log", { level, message }).catch(() => {});
  }

  setUnsaved(unsaved: boolean) {
    invoke("set_unsaved", { unsaved }).catch(() => {});
  }

  onCloseRequest(cb: () => void) {
    const stop = listen("close-requested", () => {
      // The window closes at the second try when nobody answers the first: this page is alive,
      // and will ask.
      invoke("close_heard").catch(() => {});
      cb();
    });
    return () => void stop.then((off) => off());
  }

  closeWindow() {
    invoke("close_window").catch(() => {});
  }

  inFront() {
    return invoke<boolean>("in_front").catch(() => false);
  }

  notify({ threadId, title, body }: Notification) {
    invoke("notify", { threadId, title, body }).catch((e) => console.warn("notification:", e));
  }

  onNotificationClick(cb: (threadId: string | null) => void) {
    const stop = listen<string | null>("notification-clicked", (e) => cb(e.payload));
    return () => void stop.then((off) => off());
  }
}

const defaultWs = () => `ws://${location.host}/codex-ws`;

class WebSocketTransport implements Transport {
  private ws: WebSocket | null = null;
  private params = new URLSearchParams(typeof location !== "undefined" ? location.search : "");

  start(handlers: TransportHandlers) {
    const url = this.params.get("ws") ?? defaultWs();
    return new Promise<ServerInfo>((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.onopen = () => resolve({ codex_bin: url, codex_home: null, pid: 0 });
      ws.onerror = () => reject(new Error(`cannot reach app-server at ${url} (see src/lib/transport.ts for the browser setup)`));
      ws.onmessage = (e) => handlers.onLine(String(e.data));
      ws.onclose = () => handlers.onExit();
    });
  }

  async send(line: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error("app-server not connected");
    this.ws.send(line);
  }

  async stop() {
    this.ws?.close();
    this.ws = null;
  }

  async defaultCwd() {
    // None named: the app then opens the workspace of last time. `/` is no folder to start in,
    // and on a Windows host it is the root of whichever drive the server runs on.
    return this.params.get("cwd") ?? "";
  }

  log() {}

  // A browser asks by itself, when the page says that something would be lost (`beforeunload`).
  setUnsaved() {}
  onCloseRequest() {
    return () => {};
  }
  closeWindow() {}

  // The page of UI development asks for no permission to show notifications.
  async inFront() {
    return document.hasFocus();
  }
  notify() {}
  onNotificationClick() {
    return () => {};
  }
}

export const transport: Transport = inTauri ? new TauriTransport() : new WebSocketTransport();
