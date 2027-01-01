# hcodex harness bench

How well does *this harness + that model* do real small coding tasks? The harness tests
(`scripts/harness-tests`) prove the harness behaves; this bench measures the outcome per
model, so a cheap model can be judged on evidence and every harness change can be compared
before/after.

```bash
scripts/harness-bench/run.py --models hibox:gpt-6.1-sol,hibox:deepseek-3.2           # all tasks, once
scripts/harness-bench/run.py --models hibox:gemini-3.8-flash --tasks fix-off-by-one --repeat 3
scripts/harness-bench/run.py --list                                                   # the tasks
scripts/harness-bench/run.py --report bench-results/2026-12-05T10-00-00                # re-print a run
scripts/harness-bench/run.py --models @models.txt --resume bench-results/2026-12-05T10-00-00  # continue an interrupted run
```

Each model is `<provider>:<model>` from the real `~/.hcodex/config.toml` (so the bench uses
the providers and credentials you already have; nothing is copied or committed), or `@file`
with one per line. Add `--effort low|medium|high` to pin reasoning effort. `--jobs N` runs N
models at the same time (a model's own attempts stay sequential), `--pause S` waits between
attempts: the first full run with `--jobs 4` hit the provider's 429 limits on most models,
`--jobs 2 --pause 3` did not. Set `TMP`/`TEMP` to a roomy drive on Windows: every attempt
copies its task repo into a scratch folder there.

To compare a harness setting on and off, run the bench once per variant and give each run a
`--label`. `--config KEY=VALUE` passes a `-c` override to every attempt, but `-c` only takes
the keys upstream froze in `codex-rs/utils/cli/src/legacy_fields.rs` (`features.token_budget.enabled=true`
works, a newer feature such as `features.hcodex_turn_meter` is refused). For those, point
`CODEX_HOME` at a second home whose `config.toml` has the setting; sessions are then read
from that home too.

## A provider you have not used yet

```bash
scripts/harness-bench/probe.py --base-url https://proxy.example --key-file ~/keys/proxy.token --provider nexus \
  --match '/models/' --out /tmp/work/models.txt --home /tmp/work/bench-home
CODEX_HOME=/tmp/work/bench-home scripts/harness-bench/run.py --models @/tmp/work/models.txt --jobs 2 --pause 3
```

`probe.py` lists the endpoint's models, sends each one a small request that asks for a tool
call, and writes the ones that answered to `--out`. `--home` builds a separate hcodex home
with a provider entry for the endpoint and the key in its own `provider-credentials/`; your
real `~/.hcodex` is only read. The whole procedure, with rounds and the report, is the
`model-bench` skill (`docs/hcodex-skills/model-bench`).

## What a run does

For every (model, task, repetition): copy `tasks/<task>/repo` to a scratch workspace, run
`hcodex exec` there with `tasks/<task>/task.md` as the prompt, then run `tasks/<task>/check.py`
in the workspace (real tests, no LLM judging). From the recorded session it reads how many
tool calls the model made, how many came back as errors (bad JSON, unknown tool, rejected
command), how many patches it applied, tokens in/out and wall time.

Results go to `bench-results/<timestamp>/`: `results.jsonl` (one row per attempt) and
`summary.md` (per model: pass rate, mean tokens, mean seconds, tool errors). Keep the folder
in git only if you want history; it is git-ignored by default.

## Tasks

| Task | Measures | Scored by |
|---|---|---|
| `fix-off-by-one` | read a failing test, fix a one-line bug | `python3 -m unittest` passes |
| `add-feature-parse-duration` | implement a function from a spec with edge cases | tests pass |
| `rename-config-key` | a consistent change across three files | tests + grep for leftovers |
| `find-the-caller` | code search; answer `file:function` | exact answer in the final message |

The harder tier (one to three minutes of model time; the checkers hold cases the model never sees):

| Task | Tier | Measures | Scored by |
|---|---|---|---|
| `fix-cross-module-bug` | coding | a failing test whose cause is in another module, plus a second rule of the README the tests do not show | visible tests + hidden cases per README rule |
| `implement-from-spec` | coding | two functions from a written spec with listed edge cases | visible tests + hidden cases per spec rule |
| `root-cause-from-logs` | coding | read an incident log, find the unit mix-up, fix it without changing the documented behaviour | hidden cases on the module |
| `trace-config-flow` | research | follow a value through an alias, defaults and environment overrides, past look-alike names | exact answer in the final message |
| `docs-synthesis` | research | documents that disagree (baseline, changelog, accepted and proposed decisions, a stale FAQ) | four facts in `answers.json` |

Add a task: a folder with `task.md` (the prompt), `repo/` (starting state), `check.py`
(exit 0 = pass; may read `LAST_MESSAGE` env for answer tasks), and its checker tests in
`scripts/harness-tests/test_bench_unit.py`. Keep tasks to a few minutes of model time; the
bench is for comparing models and harness versions, not for stress.

## Reading the numbers

- Pass rate across repetitions is the headline. One run of one task says little.
- `unavailable` (`?` in the task grid) means the provider refused the model; it is left out
  of the pass rate rather than counted as a failure. The `reason` column says which kind:
  `quota` (429, overload: try again later) or `incompatible` (a 400 on the request shape, an
  unknown model id: the harness or the provider has to change). After two refusals in a row
  the run stops asking that model. A `timeout` reason marks a scored failure that hit
  `--timeout`.
- Tool errors per task show how well the harness's tool protocol fits the model; a cheap
  model with many `argument` errors needs the harness, not a bigger model.
- Tokens and seconds give cost; combine with your provider's price yourself.

## Comparing harnesses instead of models

`cross.py` holds the model still and varies the harness: hcodex, upstream codex, opencode and
Claude Code run the same tasks with the same model, each from an empty home, and every request
goes through `wire.py`, a local pass-through that counts requests, tokens, cache hits and the
size of the first request itself.

    python cross.py --models gpt-6.1-terra,claude-haiku-5-5 --repeat 2 --jobs 4
    python cross.py --report bench-results/cross-<run>

`--max-requests 100` is a budget per harness and model: once it has made that many requests no
further attempt starts (the one in flight finishes, so the total can end above the number), and
every task gets its first run before any gets a second. A model the provider does not answer
twice in a row is not asked again.

`--dump` keeps each attempt's first request, `--dump-all` every request and response (to read
why one attempt went the way it did). `gen_stress_tasks.py --verify` rewrites the three tasks
that lean on the harness (`edit-in-large-file`, `noisy-test-output`, `thread-a-parameter`) and
proves each check red on the task and green on a solution. Results of the first run:
[REPORT-2026-12-20-cross.md](REPORT-2026-12-20-cross.md).

## Does the model use what the harness brings?

The tasks above need a shell and a patch tool. `feature-tasks/` holds six that cannot be solved
without a piece of the harness, so a pass means the piece reached the model and the model used it:

    python cross.py --suite features --harnesses hcodex --models deepseek-3.2,claude-haiku-5-5 --repeat 3

| Task | The piece | Passes when |
|---|---|---|
| `skill-changelog-entry` | a skill of the home, found by its description (the prompt does not name it) | the entry has the area code, risk level and counter only the skill describes |
| `skill-release-tag` | a skill whose script has to be run | `RELEASE_TAG` holds what the script prints |
| `mcp-inventory` | the tools of an MCP server of the home, twelve calls with two arguments | `restock.json` is right and `stock_level` was called |
| `plugin-release-signoff` | a plugin installed from a marketplace: its skill says to call its MCP tool | the tool's signature is in `RELEASE_SIGNED` and the tool was called |
| `subagents-fanout` | sub-agents, one per service | `slowest.json` is right and `spawn_agent` was called |
| `follow-agents-md` | the repository's `AGENTS.md`, whose rules the prompt does not repeat | the function works, the licence line and the API list are as the rules say |

A task's `task.json` says what its home holds (`config` tables, `setup` commands, `need_tools`),
`home/` is copied into the harness's home and `extra/` next to the workspace; `cross.task_spec`
has the details. `gen_feature_tasks.py --verify` rewrites the six and proves each check red on the
task and green on a solution. They only run for hcodex: the other harnesses have other homes.
Each row records `tools_called` (how often the model asked for each tool, by name), so a failure
can be told apart: the model never opened the skill, called the tool but did not finish, or asked
for a tool that does not exist. `--home-config FILE` appends tables to every attempt's config, to
run a suite with a harness setting on and off (`[verify_gate]`, for one).

## What the app shows while the model works

`ux.py` runs one turn per model through `hcodex app-server`, the way the desktop app does, and
keeps every notification with the time it arrived:

    python ux.py --models gpt-6.1-terra,claude-haiku-5-5,deepseek-3.2 --repeat 2 --jobs 2

Per model: seconds until the turn starts, until anything of the model is drawn, until thinking
arrives on the wire and until the app can draw a Thinking block (it draws one from a finished
reasoning item with a summary), until the first text of the answer, how many pieces the answer
came in, the longest stretch with nothing new on the screen, and the provider's own time to first
byte. `notes/<model>.<n>.jsonl` under the run folder has the notifications themselves.

## Caveats

- On Windows without the sandbox service the bench runs `hcodex` with
  `--dangerously-bypass-approvals-and-sandbox` inside the scratch workspace (otherwise every
  command would wait for an approval nobody answers). macOS/Linux use `workspace-write`.
- Sessions are recorded in your real `~/.hcodex/sessions` like any other `hcodex exec`.
