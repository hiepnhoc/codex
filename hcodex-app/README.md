# hcodex-app

Desktop app for the hcodex harness, for Windows and macOS. It lives in the same repository as
the harness (`codex-rs/`, see `../HCODEX.md`) but in its own top-level directory, which upstream
openai/codex does not have, so syncing the harness with upstream never conflicts with it.

The app does not link any harness code. It spawns `hcodex app-server` and talks JSON-RPC
to it, so everything the harness does (providers, plugins, skills, MCP servers, sub-agents,
sandbox, approvals) is the harness's own behaviour, seen through a window. Tauri 2 (Rust) +
React/TypeScript.

```
hcodex-app/
├── src-tauri/src/lib.rs     finds and spawns `hcodex app-server`, bridges JSONL <-> webview events
├── src-tauri/src/tests.rs   unit tests of lib.rs
├── scripts/gen-protocol.mjs generates src/protocol from the installed hcodex (not committed)
├── src/lib/rpc.ts           JSON-RPC 2.0 client (requests, notifications, server->client requests)
├── src/lib/transport.ts     Tauri bridge in the app, WebSocket in a plain browser (UI dev)
├── src/lib/store.ts         per-thread state: main thread + sub-agents, items, status, questions, notices, token usage
├── src/lib/questions.ts     reads what the server asks: forms, MCP tool approvals, permissions
├── src/lib/notify.ts        the words of the system's notifications
├── src/lib/models.ts        model catalog across every configured provider
├── src/lib/providers.ts     add, edit and remove a provider, set the default (config writes)
├── src/lib/fs.ts            files through app-server, their encoding and size; two paths compared the way the host compares them
├── src/lib/openFiles.ts     the files in the editor: read, kept in step with the disk, saved without losing anybody's edit
├── src/lib/links.ts         which file, and which line, a link in an answer names
├── src/lib/dialog.ts        questions of the app itself ("Save a.ts?"), drawn by components/Dialog
├── src/lib/platform.ts      what differs between Windows and macOS: the shell, the null device
├── src/lib/git.ts           workspace diff and file list (`command/exec` running git)
├── src/lib/panes.ts         the tabs of the workspace pane and their shortcuts
└── src/components/
    ├── Sidebar, Sessions    Chat/Code switch, new session, extensions, workspaces or chat history
    ├── ChatPane, Approvals  the conversation: messages, one-line activity rows, the server's questions, composer
    ├── ModelPicker, ContextMeter   the model of the next turn; how full the context window is
    ├── RightPane            tabs: Changes, Browser, Files, Tasks, Agents, Terminal, and each open file
    ├── AgentsPane, TasksPane       the session's agents with their transcripts; everything it ran
    └── Pages                Plugins, Skills, MCP servers; ProvidersPage; HiboxPage; ProxiesPage (macOS)
```

## Layout

Three columns: sidebar, conversation, workspace pane.

- **Chat / Code** (top of the sidebar). A Code session runs in a workspace folder with
  `workspace-write` and `on-request` approvals. A Chat session runs in `<hcodex home>/chat`
  with a read-only sandbox and approvals off, so it can answer but not change anything; its
  history is listed by day, and it has no workspace pane. Each mode keeps its own open session,
  and goes back to the model and provider of that session; a mode without one starts on the
  model chosen last. A session that waits for an answer has a ringed
  dot in the list, one that works a plain one; one that finished or failed while another was
  open has a green or a red one until it is opened.
- **Conversation**. Everything the agent does between two messages sits in one "Thinking ·
  2m 14s" block (the clock runs while it works): one line per step (the thought's first line,
  the command, a tool, a sub-agent) with its own duration, opening to show the detail. Files
  changed in one go are grouped ("Created 3 files +72"); a file opens its coloured diff in
  place, with a button to the editor. The agent's task list (`turn/plan/updated`) shows at the
  top of the turn's block with pending / running / done marks (the model only gets the tool
  when `config.toml` has `[tools.update_plan] enabled = true`). The composer holds the model
  picker and the context meter; a click on the meter opens what fills the window. Enter sends,
  Shift+Enter adds a line. While a request is tried again the reason shows under "Working";
  warnings of the server stand in the transcript where they came. A link to a file
  (`src/a.ts:12`, `<path with spaces:12>`) opens it in the editor at that line; a link that is
  neither a web address nor a file, or that leads out of the workspace, is plain text.
- **A message while a turn runs** goes into that turn (`turn/steer`): Enter sends, Stop stays
  beside the send button. The agent reads it at its next step, or after a question it waits on
  is answered; until then the message stands in a dashed bubble at the end of the transcript.
  When the turn is over before the message arrives, the message starts the next one. When the
  turn is stopped or fails before the agent has read it, it is put back in the composer of its
  session, in front of what is being typed: the server forgets such a message. A compaction or
  a review takes no messages, so the message waits for its end. A model picked meanwhile counts
  from the next turn on.
- **Notifications** of the system say that a session finished, failed or needs an answer, while
  the window is not in front, or another session or a page is. A click opens that session. A turn
  the user stopped and a sub-agent that is done are not told of; a sub-agent's question is, under
  its session's name. The body is the first line of the answer, so it can show on a lock screen.
  They can be turned off in the system's own settings.
- **Questions** wait above the composer: a command or file change, an MCP tool that asks to run
  (with only the lasting grants its request lists), a form or an address of an MCP server (the
  address opens in the browser on a click, never by itself), questions of the agent, more
  permissions. What the app cannot show, such as a form with a list in it, is refused, and the
  transcript says so and why: a request left unanswered would hold the turn up for good.
- **Workspace pane** (Code only). One strip of tabs, each with a shortcut (Ctrl in place of ⌘
  on Windows): **Changes** ⇧⌘D is the workspace's uncommitted git diff, re-read when a turn ends,
  after each file change or command of an agent, and when watched files change; outside a git
  repository it falls back to the turn's own patch, and when git cannot be asked it says why. **Browser** ⇧⌘B opens a page (a bare port
  number is a local dev server). **Files** ⇧⌘F is the explorer with search; a file opens as a
  tab of its own with the editor. **Tasks** ⇧⌘T lists every command, tool call and sub-agent
  of the session, running first, with durations and failures. **Agents** ⇧⌘A lists the main
  agent and its sub-agents with their live state; choosing one shows its transcript beside the
  list, with a box to write to it (the message is mail: the agent reads it at its next turn,
  it is not woken). **Terminal** ⌘J starts a shell on first use and keeps it while hidden;
  on Windows Ctrl+C copies when text is selected and interrupts when none is.
  A chat session shows the Agents view alone.
- **Editor**. An open file follows the disk (the server is asked to watch it, and it is read
  again after each step of an agent) until it has edits; then the edits stay, and the tab says
  that the file changed on disk. Saving compares with what was read and asks before it
  overwrites somebody else's change. Unsaved edits are never dropped without a question: closing
  the tab or the window, another folder, a session of another folder, Restart. Files that are
  not plain UTF-8 (UTF-16, other encodings, zero bytes) open read-only with the reason; a UTF-8
  byte order mark survives a save; files over 5 MB are not opened.
- **Extensions** (sidebar). Plugins, Skills and MCP servers are read-only lists of what the
  harness has installed. **Providers** is where a provider is added, edited, removed or made
  the default: a pasted key is stored by the harness in `<hcodex home>/provider-credentials`,
  never in `config.toml`; making a provider the default also moves `model` to one that
  provider lists, as `/provider` does in the terminal app. **Hibox** shows the proxy's own
  dashboard. **Proxies** drives launchd jobs and is left out of the sidebar on Windows.
- **Resizing**: drag the edge of the sidebar, of the workspace pane or of the file tree;
  double-click an edge to reset it. Widths are kept in `localStorage`.

## Which folder it opens

A start that names a folder opens it: `HCODEX_APP_CWD`, else the folder the app was started
in (`cd project && hcodex-app`). A start from the Dock, the Start menu or an installer's
shortcut names none (its folder is `/`, the app's own folder or a system folder): the window
then opens the workspace of last time if it still exists, else the user's home folder. Pick
another one from the sidebar; the app remembers it for the next start.

## Build it

Both platforms need hcodex itself installed first (`~/.hcodex/bin`, by the release installer
or `scripts/sync-upstream.sh`), a provider that answers, Node 22 with pnpm (`corepack enable`)
and Rust stable (<https://rustup.rs>). Then:

```bash
cd hcodex-app
pnpm install
pnpm tauri build      # the installer; `pnpm tauri dev` runs it from source instead
```

`pnpm tauri build` runs `pnpm build` first (protocol types, `tsc`, Vite), then compiles the
shell. The first build compiles Tauri and takes several minutes and a few GB under the cargo
target folder (`src-tauri/target`, or `CARGO_TARGET_DIR`).

### Windows

- Visual Studio Build Tools 2022 with the "Desktop development with C++" workload (MSVC and
  the Windows SDK). Tauri does not build with the GNU toolchain: if `rustup default` is a
  `-gnu` one, run `rustup toolchain install stable-x86_64-pc-windows-msvc` and, in
  `hcodex-app/src-tauri`, `rustup override set stable-x86_64-pc-windows-msvc`.
- WebView2: part of Windows 11; on Windows 10 install the Evergreen runtime.
- Git for Windows. The Changes tab and the file search run their scripts through its
  `bin\bash.exe`; the app looks in `C:\Program Files\Git`, `C:\Program Files (x86)\Git`,
  `%LOCALAPPDATA%\Programs\Git` and a scoop install, in that order.
- The installers land in `<target>\release\bundle\nsis\hcodex_<version>_x64-setup.exe` and
  `<target>\release\bundle\msi\hcodex_<version>_x64_en-US.msi`; the program alone is
  `<target>\release\hcodex-app.exe`.
- The Terminal tab opens PowerShell. The app-server runs without a console window.
- Notifications carry the name hcodex once the app is installed: Windows knows a program by its
  Start menu shortcut. The bare `hcodex-app.exe` borrows PowerShell's name for them.

### macOS

Written from the Tauri requirements and the code; this checkout has only been built on
Windows so far, so treat the first macOS build as a test.

- `xcode-select --install` (the command line tools are enough).
- `pnpm tauri build` leaves `src-tauri/target/release/bundle/macos/hcodex.app` and a `.dmg`
  beside it under `bundle/dmg`. The app is not signed: a copy built on the same Mac opens
  as it is; one copied from another Mac needs right-click → Open the first time.
- An app started from the Dock gets launchd's short `PATH`, without Homebrew or `~/.cargo/bin`.
  The shell asks the login shell for its environment once at start (`$SHELL -ilc env`, three
  seconds at most) and gives `PATH` and the locale to the app-server, so the agent finds the
  same tools as in a terminal.
- The Terminal tab opens a login `zsh`.
- Notifications go through `mac-notification-sys`. Neither they nor a click on one have been
  tried on a Mac yet; macOS asks once whether hcodex may show them.

## What the shell reads from the environment

| var              | default                                                                    |
|------------------|----------------------------------------------------------------------------|
| `CODEX_BIN`      | `~/.hcodex/bin/hcodex`, `~/.cargo/bin/hcodex`, then `hcodex` on `PATH` (a debug build also tries this checkout's `codex-rs/target/release`) |
| `CODEX_HOME`     | `~/.hcodex` if it exists, else the binary's default                         |
| `HCODEX_APP_CWD` | the folder the app was started in, see "Which folder it opens"              |

On Windows `~` is `%USERPROFILE%`. When the binary cannot be started the boot screen says
where it looked and offers Restart; when it starts but does not answer the handshake within
30 seconds, the screen shows its log and offers Restart as well.

The page tells the shell whether anything is unsaved. If so the shell keeps the window open and
the page asks. A page that is broken cannot ask, so a second close within a few seconds closes
the window whatever the page does. ⌘Q on macOS most likely ends the app without asking the window
(not tried yet): save first.

## Protocol types

`src/protocol/` is generated by `scripts/gen-protocol.mjs` (`hcodex app-server generate-ts`)
at the start of `pnpm dev` and `pnpm build`, and is git-ignored. The binary is the one the app
would start (`CODEX_BIN`, else `~/.hcodex/bin`, `~/.cargo/bin`, the checkout's release build),
so the types always match what the app talks to. It is regenerated only when that binary
changes; `pnpm gen:protocol --force` regenerates it anyway. When the binary cannot be run, the
types of the last run are kept with a warning; only a checkout that has none stops there.

After a harness sync, `pnpm build` both refreshes the types and reports any API drift through
`tsc`. The tests are written against the checkout's own harness: with an older installed
binary `tsc -p tests` can report fields that binary does not have yet. Point the generator at
the new build then: `CODEX_BIN=<path to the new hcodex> pnpm gen:protocol`.

The built app does not need the newest binary: hcodex 0.1.7 answers every request the app
sends, and takes the Providers page's writes in the same shape (checked on 2026-12-26 by
generating the 0.1.7 types and comparing the request list). A newer app with an older binary
only lacks what the harness itself gained since.

## UI development in a browser

The desktop shell is not needed to work on the UI. app-server refuses WebSocket handshakes
that carry an `Origin` header, so the dev server proxies `/codex-ws` for its own page only:

```bash
hcodex app-server --listen ws://127.0.0.1:4599
HCODEX_APP_WS=ws://127.0.0.1:4599 pnpm dev
# open http://localhost:1420/?cwd=/path/to/workspace
```

Without `?cwd=` the page opens the workspace of last time, as a Dock start does. Without
`HCODEX_APP_WS` the proxy is off, which is the case for `pnpm tauri dev` and builds.

## Notes from the hcodex side

- `thread/list` hides sessions recorded on other providers unless `modelProviders: []` is sent.
- `thread/list` leaves a new session out until its first message is recorded, so the app asks
  again then. A session's `updatedAt` stays at its start; `recencyAt` is when it was last used,
  and the list is ordered and dated by that.
- `modelProvider/list` omits hcodex's built-in `local-proxy` and reports `openai` as the
  default; the picker therefore asks `model/list` without a provider for the default group.
- `[agents] default_subagent_model` names a model of the default provider. A session on
  another provider cannot spawn with it ("Unknown model"), so the app starts such sessions
  with `config: { "agents.default_subagent_model": <the session's model> }`.
- Sub-agents are not announced by `thread/started`; they arrive as `subAgentActivity` items
  of the parent and as events tagged with their own `threadId`.
- The server answers with paths in the host's own form (`C:\work\app`, and a thread started
  in `C:/work/app` is recorded with backslashes), so the app never compares two paths as
  text: `samePath` / `pathKey` in `src/lib/fs.ts`.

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
| `tests/steer.test.tsx`, `notify.test.tsx` | The same store: a message for a running turn in every order of events; which sessions are told of, and in what words |
| `tests/<Component>.ui.test.tsx` | One file per component, rendered in jsdom: what is shown in each state, what a click or a key sends |
| `tests/gen-protocol.test.ts` | The type generator's decisions: fresh, regenerate, keep the old types when the binary fails |
| `src-tauri/src/tests.rs` | `lib.rs` split into functions that take their inputs: binary and home lookup, line forwarding, the start folder, what a Dock start lacks, stopping the server, when a close of the window is held back, whether Windows knows the app |

A component test starts with `// @vitest-environment jsdom` and imports `render`, `screen`,
`fireEvent` from `./dom`, which unmounts after each test. Requests are checked on a mocked
`rpc`, never on a running app-server. The file is named `<Component>.ui.test.tsx` because
Windows and macOS would take `Sessions.test.tsx` and `sessions.test.ts` for one file in the
type check. Tests that depend on the host name it (`on("windows")`, `pathKey` tables), so the
suite gives the same result on either platform.

## Smoke tests (no GUI needed)

```bash
node scripts/smoke.mjs /tmp "Reply with exactly: pong"   # agent turn end-to-end
node scripts/smoke-fs-process.mjs                         # fs/* + process/* (PTY)
```

## Not done yet

- A side-by-side diff per file change with accept / revert.
- @-mentions of files in the composer.
- The app's own icon (the bundle still carries Tauri's), code signing, an updater.
- A content security policy for the webview (`tauri.conf.json` has `csp: null`).
- One window per start: a second start opens a second app-server on the same home.
