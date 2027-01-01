# hcodex harness tests

What hcodex adds on top of upstream codex, checked from the outside: the suite runs the
built `hcodex` binary against a scripted OpenAI-compatible provider (`MockProvider` in
`harness_lib.py`) and asserts both what hcodex sends and what it does with the answer. No
network, no real provider, no build step, never touches `~/.hcodex` or `~/.codex`.
Five areas need no binary at all and test the Python and shell around it: BN (the bench),
HL (this suite's own library), IN (the installers), SS (scripts shipped inside skills) and
SY (`scripts/sync-upstream.sh`, in throwaway git repositories).

```bash
scripts/harness-test.sh                   # every offline test against hcodex on PATH
scripts/harness-test.sh path/to/hcodex    # a specific binary (fresh build, backup, CI artifact)
scripts/harness-test.sh --live            # plus the checks of this machine's ~/.hcodex
scripts/harness-test.sh --list            # every case: id, area, what it asserts
scripts/harness-test.sh -k RT -k AS21     # a subset
```

## Where it runs

| When | Where | Gate |
|---|---|---|
| Every push to `my-harness` touching the harness | `.github/workflows/hcodex-harness-ci.yml` (Linux build + this suite + the Rust unit tests of the patches) | red CI |
| Every release (`hcodex-v*` tag) | `.github/workflows/hcodex-release.yml`, job `verify`, on the macOS and Windows binaries just built | no release until green |
| Every upstream sync on the Mac | `scripts/sync-upstream.sh`, after the smoke test, before install | the old binary stays installed |

## What each area guards (the harness invariants)

The rows of "Khác gì so với codex gốc" in `HCODEX.md` each map to test ids here. When a
harness feature changes, its tests change in the same commit; when a feature is added, it
gets an id in the right area before it ships. A rebase that silently drops a patch turns
one of these red.

| Area | Invariant | Ids |
|---|---|---|
| ID | binary `hcodex`, home `~/.hcodex` (never `~/.codex`), default provider `local-proxy` and its model, bearer from `HCODEX_PROXY_API_KEY`, branding; `--help` and argument errors name `hcodex` at every depth; the shared background server is off unless asked for | ID01–ID12 |
| RQ | neutral system prompt for every model family; no `namespace` tools reach the provider; multi-agent and MCP tools flattened and routed back; model id sent unchanged; streamed Responses call; `apply_patch` offered to proxy models as a function with one `input` string and its call routed back to the patch handler; a tool-call opener leaked into the answer text is cut (non-OpenAI providers); malformed tool arguments come back as an error the model can act on; a unified diff given to `apply_patch` is repaired and applied; an invented MCP server name gets the real server names back; a turn that stops mid-work or empty after tool use is nudged (up to five times) to continue, a real answer or a tool-less reply is not; reasoning tags a gateway left in the text are removed; a patch written as text is sent back to `apply_patch`; the turn meter line (off by default); a patch that changes no line is an error; the base system prompt arrives whole, with LF line endings, on every platform; a patch whose context lines lost their leading space is repaired, and changes the function that context names; new lines with only a line number for a place, or alone under a `@@` header, are refused instead of landing at the end of the file; the nudge can be turned off; a tool of another harness is pointed at the one here that does the job; a `justification` without a permission request is told to drop it; a move onto the file itself edits it in place, and a rename to the same letters in another case is refused where both names are one file; hunks in the wrong order are not applied to a look-alike further down; a new file is not written with a line missing; a file named only by its `diff --git` line is the one that changes; a code block in a new file does not end the patch; lines added to a file that is not there are told to be an `*** Add File` | RQ01–RQ39 |
| TN | answer, shell round trip, sandbox read-only / workspace-write, resume, ephemeral, token usage | TN01–TN09 |
| RT | 429 retried with `Retry-After`; endless 429 ends in an error; stream overload / rate limit retried; 400 and 401 not retried; 500 and cut streams retried; dead provider reported, bounded; a message the provider blocked stays out of the next request after a resume too | RT01–RT12 |
| MD | model list is the provider's (no bundled OpenAI catalog), effort ids folded, overrides (context window, effort, instructions, per provider), dead or missing list does not hang | MD01–MD16 |
| PV | turn goes to the configured provider only; `-c`, profiles, `provider-credential`, `auth.command`, env key, inline bearer; keys never leak across providers; unknown provider reported; `provider-credential` prints nothing for an id that is a path, an empty or missing token, or (on Unix) a file others can read | PV01–PV13 |
| AG | sub-agent task as a plain `user` message; no `agent_message` items reach the provider; answer returns to the parent; default sub-agent model; a role on its own provider (flag on/off); role instructions; neutral opening | AG01–AG08 |
| AS | the app-server contract `hcodex-app` is built on: sessions, permissions on start/resume/fork, items, usage, approvals, interrupt, thread list/read, provider switch by fork, per-turn model, sub-agents, `fs/*`, `fs/watch`, `command/exec`, pty, extension pages; plan events and item timestamps the transcript UI reads; the Windows conventions of the app; a watch sees one folder, not what is below it | AS01–AS41 |
| MM | memories (`features.memories`): off by default; a `memory_summary.md` in the memory root reaches the model; the consolidation agent runs on the session's model unless the provider lists `gpt-6.1-terra` or `[memories] consolidation_model` is set; a full-access session's summary is written and the job ends `done`; a summary written with a byte-order mark is accepted; Windows without the sandbox backend starts no agent for a sandboxed session | MM01–MM08 |
| SK | skills: a skill's name and description reach the model in a developer message, its body does not; a Vietnamese description arrives intact and a CRLF `SKILL.md` is read; a workspace skill is listed; a trigger phrase named in a description changes neither instructions nor tools (it only routes) and stays tool output when a tool returns it; the user-home `~/.agents/skills` follows the process's home (`USERPROFILE` on Windows), so the developer's real folder stays out of test homes; a `SKILL.md` without front matter is skipped, one without a name takes its folder's, a very long description is cut for the model, the same name in home and workspace lists both, a nested skill is found; a skill switched off in the config is not listed and `skills/list` reports it disabled, with scope and the uncut description | SK01–SK18 |
| PL | plugins, from a marketplace folder on disk (no git, no network): adding a local marketplace and installing from it write only inside the home; an installed, enabled plugin's skill is listed for the model from the copy in the home and its MCP server's tools are offered; a disabled or removed plugin adds neither; a plugin's hook does not run until it is approved, runs once approved, loses the approval when a file of the plugin changes, and stays silent while the plugin is disabled; `scripts/hc-approve-hooks.sh` reports only on a dry run and otherwise makes the waiting hook run; `plugin/list` reports what the app's Plugins page shows | PL01–PL20 |
| VG | the verify gate (`[verify_gate]`): a failing check goes back to the model with the command, its exit code and the end of its output, and the turn goes on; a passing check adds no request; rounds are capped and the user is told when the check still fails; a turn that changed no file (git) or called no tool is not checked; a timeout or a command that cannot start ends the turn with a warning; a string command runs in the shell; nothing runs without the setting |
| RL | `scripts/release-local.sh` against a pretend GitHub, nothing built: a wrong version or command is refused; `build --from-dir` packs the platform's programs with a `<hash>  <name>` .sha256 and refuses a binary of another version; `upload` takes only an archive that passed the suite here and only into a draft of the same commit; the script and `hcodex-release.yml` pack the same programs; `publish` wants both platforms tested as uploaded, `--dry-run` changes nothing, a real one adds the installers, publishes, removes the test records and cancels the run the new tag starts |
| SC | scripts parse and are executable; `hc-find-session.sh`; shipped skills well formed; app type-checks against the binary; bundled proxy complete and no account data tracked; the update checks ask the fork's releases; every harness Rust test file is declared as a module and its crate is in a unit group; the session search takes its keyword literally and lists every match; the hook approval fails when its server does; the live agents view finds the session of the folder and says how each agent ended; the harness CI runs for every file this suite checks; installers, release and app agree on the names of the binaries; no message about updates links to upstream's releases or installer; every filter of a Rust unit group names a test | SC01–SC22 |
| BN | the bench (`scripts/harness-bench`) without a model: importing `run.py` and `compare.py` has no side effects; token count, `--models` parsing, the rows a resumed run keeps, tool-call counts from a rollout; the summary scores only attempts the provider served and ranks a never-served model last; a provider refusal is read as `quota` (429, usage limit, 5xx) or `incompatible` (unknown model, rejected request, other 4xx), the same in both scripts; the `compare.py` report; each task's `check.py` fails the untouched repo, passes a correct fix and refuses edited tests; the three generated stress tasks equal what `gen_stress_tasks.py` writes, fail as given and pass the generator's solution; `wire.py` (the recorder between a harness and its provider) puts the real key in only on the way out, records no key and no header, reads the three protocols alike, waits for a request still being answered and lists them as they were sent; `probe.py` and `cross.py` print no key, keep a bench home to its owner and give a compared harness a placeholder key and an empty user home | BN01–BN74 |
| HL | the test library does what the other areas assume: throwaway homes go to `HCODEX_TEST_ROOT` or the cache dir, never the system temp dir; `say`, `call`, `stream_failed`, `http_error` and the request readers; `Sandbox.env` drops inherited keys and proxy settings and keeps `USERPROFILE` in step with `HOME`; `MockProvider` over real HTTP (replies in order, default, callable replies, 404, unparsable bodies, headers, `/models`); importing it needs no binary; a `-k` that matches no test is an error, not a green run | HL01–HL33 |
| IN | the installers against a fake release on 127.0.0.1 (`HCODEX_BASE_URL`) in a throwaway home: both parse and document their settings; fresh install; a wrong checksum, an incomplete archive, a program that does not run or a missing release installs nothing; the old binaries are backed up unless `HCODEX_NO_BACKUP=1`; `HCODEX_RELEASE` maps to the right GitHub URL (`HCODEX_DRY_RUN=1`); default locations; the `.sh` refuses other platforms; the `.ps1` leaves the user PATH alone with `HCODEX_NO_PATH_UPDATE=1`; after every test the real `~/.hcodex/bin` and PATH are as they were; an update works while older sessions hold the binaries open, and a replacement that fails half way is undone | IN01–IN30 |
| SS | scripts shipped inside skills (`docs/hcodex-skills/*/scripts`), run as programs: `reverse-api/scripts/har_outline.py` lists the endpoints of a browser capture with ids as placeholders, names how the site authenticates and pages, turns bodies into field names and types, tells GraphQL operations apart, leaves pages and other origins out, and prints **no value** of the capture (tokens, cookies, a password, a name, a search); refuses a file that is no capture; stops with nothing written when a credential would come through; `review-code/scripts/score.py` takes the lowest criterion, reports evaluators far apart and ranks candidates; every shipped script is explained in its `SKILL.md` | SS01–SS20 |
| SY | `scripts/sync-upstream.sh` in a fake origin, upstream and clone: a clean sync puts the harness on top; a conflict undone is met again next time; a rebase that never starts, a dirty tree or a `main` with commits of its own is an error and changes nothing; `--check` changes nothing; every snapshot the harness changes has a test that writes it again | SY01–SY09 |
| LV | this machine's `~/.hcodex` is coherent (`--live` only) | LV01–LV22 |

## Writing a test

- One behaviour per test, named `test_<AREA><NN>_<what_it_guards>`, first docstring line =
  the row shown by `--list`. Ids are never reused.
- Script the provider with `say()`, `call()`, `http_error()`, `stream_failed()`; read what
  hcodex sent with `provider.turns()`, `system_texts()`, `tool_names()`, `output_for()`; drive the binary with
  `sandbox.exec()` or `sandbox.app_server()`.
- A behaviour that is wrong today but should hold: write the test, mark it
  `@unittest.expectedFailure`, and note it in `HCODEX.md`. The runner reports it as a known
  gap and tells you when it starts passing.
- Platform-specific behaviour (Windows has no `/bin/sh` and no sandbox without the helper
  service): guard with `unittest.skipUnless`/`skipIf` and say why in the reason string, so
  the Windows run stays green and the skips stay visible in the summary.
- The test files run side by side in one process: never change `os.environ` or a module
  global of `harness_lib` in a test. What depends on the environment runs in a child process
  (see `test_harness_lib_unit.py`), and scratch files go under `test_root_dir()`.
