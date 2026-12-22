---
name: model-bench
description: Use when the user invokes $model-bench or asks to benchmark, compare or rank the models of a provider (or a list of model ids) for use with hcodex - probes which models answer and call tools, runs the harness bench in rounds (basic tasks, then hard coding and research tasks, then repeats), and writes a ranked report with a verdict per model.
---

# model-bench: which models of a provider work well with hcodex

Measures *this harness with that model* on real tasks scored by real tests, never by opinion.
Everything runs from the hcodex repository: `scripts/harness-bench/probe.py` (which models
answer), `scripts/harness-bench/run.py` (the tasks), `scripts/harness-bench/compare.py` (two
runs side by side). Read `scripts/harness-bench/README.md` once before the first run.

Answer the user in their language. Keep model ids exactly as the endpoint lists them.

## 0. What you need from the user

- The endpoint's base URL and a provider name (letters, digits, `-`, `_`).
- The API key **in a file**, never in the chat. Ask for a path (for example
  `~/.hcodex/provider-credentials/<name>.token`, mode 600). If the user pastes a key anyway,
  write it to such a file yourself, do not repeat it, and tell them to rotate it afterwards.
- Which models: all the endpoint lists, a regex, or a file with one id per line. A list in a
  screenshot is transcribed into a file and checked against the endpoint's own list.
- A budget: a number of attempts, or "until the quota runs out". Say what a round costs
  before starting it (models x tasks x repeats attempts).

Do not edit the real `~/.hcodex/config.toml`. The bench runs in its own home (step 1).

## 1. Probe

```bash
scripts/harness-bench/probe.py --base-url <url> --key-file <file> --provider <name> \
  [--only ids.txt | --match <regex>] --out <work>/models.txt --json <work>/probe.json --home <work>/bench-home
```

`<work>` is a folder outside the repository. The probe sends each model one small request
that asks for a tool call, twice when the first fails, and prints `tool`, `no-tool`,
`http-<code>` or `error` per model. Only `tool` models go into `models.txt`. Report the others
with their reason (404 = not deployed, 400 = refuses the request shape, error = timeout) and
leave them out: a model that cannot call a tool cannot do agent work.

Ids that are the same model behind another serving tier (routers such as `-spot`, `-flex`,
`-ultrafast`, a region suffix) are not benched in full. Tell the user so, bench the base
models, and at the end run the basic tier once on the routers of the top models only if the
user wants latency numbers for them.

## 2. Rounds

Always `CODEX_HOME=<work>/bench-home`, `</dev/null`, `--jobs 2 --pause 3` (more jobs hit 429
on most providers), and one `--label` per round. Run rounds in the background; they take long.

| Round | Tasks | Who | Why |
|---|---|---|---|
| 1 basic | `fix-off-by-one,add-feature-parse-duration,rename-config-key,find-the-caller` | every usable model, `--repeat 1` | does the tool protocol work at all; speed and tokens |
| 2 hard | `fix-cross-module-bug,implement-from-spec,root-cause-from-logs,trace-config-flow,docs-synthesis` | every model that passed at least 3 of 4 in round 1, `--repeat 2`, `--timeout 600` | the ranking: hidden test cases, answers that need several files |
| 3 repeat | the hard tier again | the models within one task of the top | one attempt per task is noise; a difference of one task is not a ranking |

`fix-cross-module-bug`, `implement-from-spec` and `root-cause-from-logs` are the coding
tier; `trace-config-flow` (code reading) and `docs-synthesis` (documents that disagree) are
the research tier. Report the two tiers separately: a model can be good at one only.

When the provider starts refusing (`unavailable`, reason `quota`), stop the round, keep the
folder, and continue later with `--resume <run folder>`. The order above is chosen so that an
interrupted benchmark still has a usable result.

## 3. Read the numbers

Per model, from `summary.md` and `results.jsonl` of each run folder:

- **Pass rate** per tier, over all repeats. This is the headline.
- **Tool errors per attempt**: how well the harness's tool protocol fits the model. Look at
  what the errors are before blaming the model: the same error on every model is the harness
  or the task, not the model.
- **Seconds and tokens per attempt**: cost. A timeout is a scored failure.
- **Patches**: a coding task passed with zero patches means the model edited through the
  shell; say so, it is slower and riskier in real work.
- Spot-check two or three failed attempts in their recorded session before calling a model
  weak: a turn that ended early or a refused command is a harness finding, and it goes into
  `HCODEX.md` with a test, not into the model's score.

Do not rank models that differ by one attempt. Group them.

## 4. Report

Write `scripts/harness-bench/REPORT-<YYYY-MM-DD>-<provider>.md`:

1. What was measured: endpoint (no key), hcodex version, date, rounds, attempts, what was
   left out and why.
2. One table: model, basic pass, coding pass, research pass, seconds, tokens, tool errors.
3. A verdict per model in one line each, in these groups: **daily driver** (passes the hard
   tier reliably), **cheap worker** (passes basic and most coding, fails research or is
   noisy; fine for a `dev` subagent with a reviewer), **not for agent work** (tool errors,
   timeouts, fails basic), **not usable** (probe failed).
4. Harness findings, if any, with the session ids that show them.
5. What was not measured (long sessions, compaction, images, web search, real repositories).

Tell the user the three or four lines that matter and where the report is. Do not paste the
whole table into the chat unless they ask.

## Rules

- The key never appears in the chat, a report, a commit or a config file outside the bench
  home.
- Never bench by sending prompts yourself and judging the answers; only `check.py` scores.
- Never weaken a task or its checker to make a model pass. A new task needs its checker tests
  in `scripts/harness-tests/test_bench_unit.py` (untouched repo fails, a correct solution
  passes, the tempting wrong solution fails).
- Bench results are data about the provider's service on that day. Say the date.
