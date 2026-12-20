# hcodex-app

Desktop app for the hcodex harness. It lives in the same repository as the harness
(`codex-rs/`, see `../HCODEX.md`) but in its own top-level directory, which upstream
openai/codex does not have, so syncing the harness with upstream never conflicts with it.

The app does not link any harness code. It spawns `hcodex app-server` and talks JSON-RPC
to it. Tauri 2 (Rust) + React/TypeScript.

```
hcodex-app/
├── src-tauri/src/lib.rs     spawns `hcodex app-server`, bridges JSONL <-> webview events
├── scripts/gen-protocol.mjs generates src/protocol from the installed hcodex (not committed)
├── src/lib/rpc.ts           JSON-RPC 2.0 client (requests, notifications, server->client requests)
├── src/lib/transport.ts     Tauri bridge in the app, WebSocket in a plain browser (UI dev)
├── src/lib/store.ts         per-thread state: main thread + sub-agents, items, status, approvals, token usage
├── src/lib/models.ts        model catalog across every configured provider
├── src/lib/git.ts           workspace diff for the Changes tab (`command/exec` running git)
└── src/components/
    ├── Sidebar, Sessions    Chat/Code switch, new session, extensions, workspaces or chat history
    ├── ChatPane             the conversation: messages, one-line activity rows, approvals, composer
    ├── RightPane            Changes | Files (FileTree + Editor) | Terminal, and the AgentTree
    └── Pages                read-only Plugins, Skills, MCP servers, Providers
```

## Layout

Three columns: sidebar, conversation, workspace pane.

- **Chat / Code** (top of the sidebar). A Code session runs in a workspace folder with
  `workspace-write` and `on-request` approvals. A Chat session runs in `<hcodex home>/chat`
  with a read-only sandbox and approvals off, so it can answer but not change anything; its
  history is listed by day, and it has no workspace pane. Each mode keeps its own open session.
- **Conversation**. Everything the agent does between two messages sits in one "Thinking ·
  2m 14s" block (the clock runs while it works): one line per step (the thought's first line,
  the command, a tool, a sub-agent) with its own duration, opening to show the detail. Files
  changed in one go are grouped ("Created 3 files +72"); a file opens its coloured diff in
  place, with a button to the editor. The agent's task list (`turn/plan/updated`) shows at the
  top of the turn's block with pending / running / done marks (the model only gets the tool
  when `config.toml` has `[tools.update_plan] enabled = true`). The composer holds the model picker and the
  share of the context window in use. Enter sends, Shift+Enter adds a line.
- **Workspace pane** (Code only, toggled from the conversation header). Tasks lists every
  command, tool call and sub-agent of the session, running first, with durations and failures
  (like a background-task monitor). Changes shows the
  workspace's uncommitted git diff, re-read when a turn ends and when watched files change;
  outside a git repository it falls back to the turn's own patch. Files is the explorer plus
  editor. Terminal starts a shell on first use and keeps it while hidden. The session's agents
  are listed underneath; clicking one shows its transcript in the conversation.
- **Extensions** (sidebar): Plugins, Skills, MCP servers and Providers open a read-only list in
  place of the conversation.
- **Resizing**: drag the edge of the sidebar, of the workspace pane or of the file tree;
  double-click an edge to reset it. Widths are kept in `localStorage`.

## Prerequisites

- `hcodex` installed in `~/.hcodex/bin` (release installer or `scripts/sync-upstream.sh`).
- A provider that answers, e.g. the Responses API proxy at `http://127.0.0.1:8181/v1`
  (hcodex's default `local-proxy`).
- Node 22 + pnpm, Rust stable.
- Windows: Visual Studio Build Tools 2022 with the C++ workload (Tauri needs the MSVC
  toolchain; `rustup toolchain install stable-x86_64-pc-windows-msvc` and pin it for
  `src-tauri` with `rustup override set`), WebView2 (built into Windows 11), and Git for
  Windows at `C:\Program Files\Git`: the Changes tab and the file search run their POSIX
  scripts through its `bin/bash.exe` (`src/lib/platform.ts`). The Terminal pane opens
  PowerShell there instead of zsh. The Proxies page drives launchd jobs, so it is left out
  of the sidebar on Windows.

The **Hibox** page shows the dashboard that the proxy behind the `hibox` provider serves at
the root of its address (accounts, a key per tool with its limits, models, usage, config):
the provider's base URL without its `/v1`. It is a sandboxed frame; the dashboard asks for
its management key itself and keeps it in its own storage, the app stores no key
(`src/lib/hibox.ts`, `src/components/HiboxPage.tsx`).

## Run

```bash
cd hcodex-app
pnpm install
pnpm tauri dev      # or: pnpm tauri build
```

On Windows `pnpm tauri build` leaves the installer in `<cargo target>/release/bundle/nsis/hcodex_<version>_x64-setup.exe`.

Env overrides read by the Rust side:

| var              | default                                                                    |
|------------------|----------------------------------------------------------------------------|
| `CODEX_BIN`      | `~/.hcodex/bin/hcodex`, `~/.cargo/bin/hcodex`, this checkout's release build, then `PATH` |
| `CODEX_HOME`     | `~/.hcodex` if it exists, else the binary's default                         |
| `HCODEX_APP_CWD` | current dir                                                                |

## Protocol types

`src/protocol/` is generated by `scripts/gen-protocol.mjs` (`hcodex app-server generate-ts`)
at the start of `pnpm dev` and `pnpm build`, and is git-ignored. It is regenerated only when
the hcodex binary changes; `pnpm gen:protocol --force` regenerates it anyway. After a harness
sync, `pnpm build` both refreshes the types and reports any API drift through `tsc`.

## Roadmap

1. [x] Agent chat: streaming, command/file-change items, approvals, model picker
2. [x] File tree + Monaco editor, agent diff in a "Changes" tab (`fs/*`, `turn/diff/updated`)
3. [x] Terminal pane (xterm.js over `process/spawn` / `process/outputDelta`)
4. [x] Session list grouped by project, resume (`thread/list`, `thread/resume`)
4a. [x] Model picker across providers (`modelProvider/list`, `model/list { modelProvider }`);
       switching provider mid-conversation forks the thread (`thread/fork`)
4b. [x] Main thread + sub-agents with live status; click a sub-agent to watch it
       (`subAgentActivity` items, `thread/status/changed`, `thread/read`)
4c. [x] Chat/Code modes, three-column layout, compact activity rows, workspace git diff,
       read-only pages for plugins, skills, MCP servers and providers
5. [ ] Fuzzy file search (`fuzzyFileSearch/*`), @-mentions in the composer
6. [ ] Provider/model settings UI (`config/read`, `config/batchWrite`)
7. [ ] Side-by-side diff per file change, accept/revert

## UI development in a browser

The desktop shell is not needed to work on the UI. app-server refuses WebSocket handshakes
that carry an `Origin` header, so the dev server proxies `/codex-ws` for its own page only:

```bash
hcodex app-server --listen ws://127.0.0.1:4599
HCODEX_APP_WS=ws://127.0.0.1:4599 pnpm dev
# open http://localhost:1420/?cwd=/path/to/workspace
```

Without `HCODEX_APP_WS` the proxy is off, which is the case for `pnpm tauri dev` and builds.

## Notes from the hcodex side

- `thread/list` hides sessions recorded on other providers unless `modelProviders: []` is sent.
- `modelProvider/list` omits hcodex's built-in `local-proxy` and reports `openai` as the
  default; the picker therefore asks `model/list` without a provider for the default group.
- `[agents] default_subagent_model` names a model of the default provider. A session on
  another provider cannot spawn with it ("Unknown model"), so the app starts such sessions
  with `config: { "agents.default_subagent_model": <the session's model> }`.
- Sub-agents are not announced by `thread/started`; they arrive as `subAgentActivity` items
  of the parent and as events tagged with their own `threadId`.

## Unit tests

```bash
pnpm test                        # vitest: libraries in node, components in jsdom (under a minute)
pnpm exec tsc --noEmit -p tests  # type check of the tests (needs src/protocol: pnpm gen:protocol)
cd src-tauri && cargo test       # the Rust side: which binary and home, the app-server pipes
```

`scripts/harness-unit.sh app` (and `desktop` for the Rust side) runs the same from the repo root.

| Files | What they test |
|---|---|
| `tests/*.test.ts` | Pure functions of `src/lib` and of components, on both platforms by replacing `navigator` |
| `tests/rpc.test.ts`, `transport.test.ts`, `git.test.ts` | The JSON-RPC client, the WebSocket and Tauri transports, the git helpers, against a fake transport |
| `tests/store-wiring.test.tsx` | The real store, driven by the notifications an app-server sends |
| `tests/<Component>.ui.test.tsx` | One file per component, rendered in jsdom: what is shown in each state, what a click or a key sends |
| `src-tauri/src/tests.rs` | `lib.rs` split into functions that take their inputs: binary and home lookup, line forwarding, the working directory |

A component test starts with `// @vitest-environment jsdom` and imports `render`, `screen`,
`fireEvent` from `./dom`, which unmounts after each test. Requests are checked on a mocked
`rpc`, never on a running app-server. The file is named `<Component>.ui.test.tsx` because
Windows and macOS would take `Sessions.test.tsx` and `sessions.test.ts` for one file in the
type check.

## Smoke tests (no GUI needed)

```bash
node scripts/smoke.mjs /tmp "Reply with exactly: pong"   # agent turn end-to-end
node scripts/smoke-fs-process.mjs                         # fs/* + process/* (PTY)
```
