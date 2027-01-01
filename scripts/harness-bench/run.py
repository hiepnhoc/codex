#!/usr/bin/env python3
"""Run the hcodex harness bench: real tasks, real providers, scored by real tests.

  run.py --models hibox:gpt-6.1-sol[,hibox:deepseek-3.2] [--tasks a,b] [--repeat N] [--effort low] [--jobs 4]
  run.py --models @models.txt          (one provider:model per line, or comma-separated)
  run.py --list
  run.py --report bench-results/<run>

See README.md next to this file.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
TASKS_DIR = os.path.join(HERE, "tasks")
RESULTS_DIR = os.path.join(HERE, "bench-results")
WINDOWS = sys.platform == "win32"
BIN = os.environ.get("HCODEX_BIN") or shutil.which("hcodex") or os.path.expanduser("~/.hcodex/bin/hcodex" + (".exe" if WINDOWS else ""))
HOME = os.environ.get("CODEX_HOME") or os.path.expanduser("~/.hcodex")

# Why a provider refused a model, read from the output of an attempt that produced no tokens.
# quota: try again later (rate limit, overload, a 5xx). incompatible: the harness or the
# provider has to change (a 4xx on the request shape, an unknown model id). A bare "HTTP 429"
# is a rate limit, so it is listed under quota, which is looked at first.
# compare.py carries the same two patterns for rows recorded before the `reason` field.
QUOTA = re.compile(r"429 Too Many Requests|exceeded retry limit|usage_limit|no available account|HTTP 429|HTTP 5\d\d", re.I)
INCOMPATIBLE = re.compile(
    r"Invalid model ID|not supported when using|model not found|unknown model|Validation failed|invalid_request_error|HTTP 4\d\d",
    re.I,
)


def classify(output: str) -> str:
    """"quota" or "incompatible" when `output` shows the provider refusing the model, else ""."""
    if QUOTA.search(output):
        return "quota"
    if INCOMPATIBLE.search(output):
        return "incompatible"
    return ""


def utf8_console() -> None:
    """The summary prints check marks; the Windows console is cp1252 by default."""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def list_tasks() -> list[str]:
    return sorted(name for name in os.listdir(TASKS_DIR) if os.path.isfile(os.path.join(TASKS_DIR, name, "task.md")))


def read(path: str) -> str:
    with open(path, encoding="utf-8") as f:
        return f.read()


# ---------------------------------------------------------------- one attempt


def kill_tree(process: subprocess.Popen) -> None:
    """End a program and what it started. On Windows a kill reaches only the program itself, and
    a command it left running keeps the output pipe open."""
    if WINDOWS:
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        process.kill()


# How long a task's `check.py` may take.
CHECK_SECONDS = 120


def run_limited(args: list[str], cwd: str, env: dict, timeout: float) -> tuple[int, str]:
    """Run a program to its end or to the time limit; (exit code, output). 124 is the limit."""
    process = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        output, _ = process.communicate(timeout=timeout)
        return process.returncode, output.decode("utf-8", "replace")
    except subprocess.TimeoutExpired:
        kill_tree(process)
    try:
        output, _ = process.communicate(timeout=10)
    except subprocess.TimeoutExpired as e:  # something it started survived and holds the pipe
        output = e.stdout or b""
    return 124, output.decode("utf-8", "replace") + "\n[timed out]"


def run_attempt(provider: str, model: str, task: str, effort: str | None, timeout: float, config: tuple[str, ...] = ()) -> dict:
    task_dir = os.path.join(TASKS_DIR, task)
    scratch = tempfile.mkdtemp(prefix=f"hcodex-bench-{task}-")
    workspace = os.path.join(scratch, "repo")
    shutil.copytree(os.path.join(task_dir, "repo"), workspace)
    last = os.path.join(scratch, "last-message.txt")
    prompt = read(os.path.join(task_dir, "task.md")).strip()

    args = [BIN, "exec", "--skip-git-repo-check", "-o", last, "-c", f'model_provider="{provider}"', "-m", model]
    if effort:
        args += ["-c", f'model_reasoning_effort="{effort}"']
    for override in config:
        args += ["-c", override]
    if WINDOWS:
        args += ["--dangerously-bypass-approvals-and-sandbox"]
    else:
        # `exec` has no `-a`; the approval policy goes in as a config override.
        args += ["--sandbox", "workspace-write", "-c", 'approval_policy="never"']
    args.append(prompt)

    env = dict(os.environ, NO_PROXY="127.0.0.1,localhost")
    started = time.time()
    code, output = run_limited(args, workspace, env, timeout)
    seconds = time.time() - started

    message = read(last) if os.path.exists(last) else ""
    check_env = dict(os.environ, LAST_MESSAGE=message)
    # A checker that runs out of time is a failed check: it runs the code the model wrote, and code
    # that never returns is wrong code. Raised as an error it would be a "runner error", left out of
    # the model's pass rate and run again by --resume.
    check_code, check_output = run_limited([sys.executable, "-I", "-X", "utf8", os.path.join(task_dir, "check.py")], workspace, check_env, CHECK_SECONDS)
    passed = check_code == 0

    # The provider refusing the model is not the model failing a task. Two kinds are kept apart:
    # quota/overload (try again later) and protocol mismatch (the harness or the provider has
    # to change: a 400 on the request shape, an unknown model id).
    reason = classify(output) if tokens_from_output(output) is None else ""
    unavailable = bool(reason)
    timed_out = code == 124
    row = {
        "provider": provider,
        "model": model,
        "task": task,
        "passed": passed,
        "status": "pass" if passed else ("unavailable" if unavailable else "fail"),
        "reason": reason or ("timeout" if timed_out and not passed else ""),
        "exit_code": code,
        "seconds": round(seconds, 1),
        "tokens": tokens_from_output(output),
        "check_output": check_output[-1500:],
        "last_message": message[-600:],
        "error_tail": "" if code == 0 else output[-800:],
        "workspace": workspace,
    }
    row.update(session_stats(output))
    return row


def tokens_from_output(output: str) -> int | None:
    m = re.search(r"tokens used\s*\n\s*([\d,]+)", output)
    return int(m.group(1).replace(",", "")) if m else None


def session_stats(output: str) -> dict:
    """Tool-call counts from the recorded session (rollout) of this exec run."""
    stats = {"session_id": None, "tool_calls": None, "tool_errors": None, "patches": None, "commands": None}
    m = re.search(r"session id:\s*([0-9a-f-]{36})", output)
    if not m:
        return stats
    session_id = m.group(1)
    stats["session_id"] = session_id
    matches = glob.glob(os.path.join(HOME, "sessions", "**", f"rollout-*{session_id}.jsonl"), recursive=True)
    if not matches:
        return stats
    calls = errors = patches = commands = 0
    with open(matches[0], encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                o = json.loads(line)
            except ValueError:
                continue
            if o.get("type") != "response_item":
                continue
            p = o.get("payload", {})
            kind = p.get("type")
            if kind in ("function_call", "custom_tool_call"):
                calls += 1
                name = p.get("name", "")
                if name == "apply_patch":
                    patches += 1
                elif name in ("exec_command", "shell", "shell_command", "local_shell"):
                    commands += 1
            elif kind in ("function_call_output", "custom_tool_call_output"):
                out = p.get("output")
                text = out if isinstance(out, str) else json.dumps(out)
                if re.search(r"failed to parse|invalid|unknown tool|rejected|is not a valid|exited 1|error", text[:400], re.I):
                    errors += 1
    stats.update({"tool_calls": calls, "tool_errors": errors, "patches": patches, "commands": commands})
    return stats


# ---------------------------------------------------------------- summary


def summarize(rows: list[dict]) -> str:
    by_model: dict[str, list[dict]] = {}
    for r in rows:
        by_model.setdefault(f"{r['provider']}:{r['model']}", []).append(r)

    def mean(rs, key):
        values = [r[key] for r in rs if r.get(key) is not None]
        return sum(values) / len(values) if values else 0.0

    def scored(rs):
        return [r for r in rs if r.get("status", "fail" if not r["passed"] else "pass") != "unavailable"]

    def rate(rs):
        s = scored(rs)
        return sum(1 for r in s if r["passed"]) / len(s) if s else -1.0

    ranked = sorted(by_model.items(), key=lambda kv: (-rate(kv[1]), mean(scored(kv[1]), "tokens")))
    lines = ["| model | scored | pass | unavailable | tokens/attempt | seconds | tool calls | tool errors | patches |", "|---|---|---|---|---|---|---|---|---|"]
    for name, rs in ranked:
        s_rows = scored(rs)
        n = len(s_rows)
        passed = sum(1 for r in s_rows if r["passed"])
        unavailable = len(rs) - n
        reasons = sorted({r.get("reason") for r in rs if r.get("status") == "unavailable" and r.get("reason")})
        unavailable_cell = f"{unavailable} ({', '.join(reasons)})" if reasons else str(unavailable)
        pct = f"{100 * passed // n}%" if n else "-"
        lines.append(f"| {name} | {n} | {passed}/{n} ({pct}) | {unavailable_cell} | {mean(s_rows, 'tokens'):.0f} | {mean(s_rows, 'seconds'):.0f} | {mean(s_rows, 'tool_calls'):.1f} | {mean(s_rows, 'tool_errors'):.1f} | {mean(s_rows, 'patches'):.1f} |")
    lines.append("")
    tasks = sorted({r["task"] for r in rows})
    lines.append("| model | " + " | ".join(tasks) + " |")
    lines.append("|---|" + "---|" * len(tasks))
    for name, rs in ranked:
        cells = []
        for task in tasks:
            marks = "".join("✓" if r["passed"] else ("?" if r.get("status") == "unavailable" else "✗") for r in rs if r["task"] == task)
            cells.append(marks or "·")
        lines.append(f"| {name} | " + " | ".join(cells) + " |")
    return "\n".join(lines) + "\n"


# Windows reports these when the machine shut down or the user logged off under a running
# process: the attempt never ran, so a resumed run does it again.
CRASH_EXIT_CODES = {-1, 0xC0000142, 0x40010004, 0xC000013A, 0x40010005}


def resumable_rows(results_path: str) -> list[dict]:
    """Rows of an interrupted run worth keeping: everything but attempts the host killed."""
    if not os.path.exists(results_path):
        return []
    rows = [json.loads(l) for l in read(results_path).splitlines() if l.strip()]
    crashed_models = {r["model"] for r in rows if r.get("exit_code") in CRASH_EXIT_CODES}
    # `status` is no part of the test: a row of the runner's own error had none before 26/12/2026.
    kept = [r for r in rows if not (not r["passed"] and r.get("tokens") is None and r.get("exit_code") in CRASH_EXIT_CODES)]
    # A "refused twice, skipped" row of a model that also crashed was decided on bad evidence: redo it.
    return [r for r in kept if not (r.get("exit_code") == -2 and r["model"] in crashed_models)]


def parse_models(value: str) -> list[str]:
    if value.startswith("@"):
        value = read(value[1:])
    return [m.strip() for m in re.split(r"[,\n]", value) if m.strip() and not m.strip().startswith("#")]


def main() -> int:
    utf8_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--models", help="comma-separated provider:model pairs, or @file")
    ap.add_argument("--tasks", default="all", help="comma-separated task names, or all")
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("--effort", help="reasoning effort to pin (low, medium, high, xhigh)")
    ap.add_argument("--timeout", type=float, default=600, help="seconds per attempt")
    ap.add_argument("--config", action="append", default=[], metavar="KEY=VALUE",
                    help="extra `-c` override for every attempt, e.g. features.hcodex_turn_meter=true (repeatable): compare a harness setting on and off")
    ap.add_argument("--label", help="suffix for the run folder name, to tell variants apart")
    ap.add_argument("--jobs", type=int, default=1, help="models run at the same time (each model's attempts stay sequential)")
    ap.add_argument("--pause", type=float, default=0, help="seconds to wait between attempts (be gentle with provider quotas)")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--report", help="print the summary of an earlier run folder")
    ap.add_argument("--resume", help="continue an interrupted run folder: attempts already recorded are kept, the rest run")
    opts = ap.parse_args()

    if opts.list:
        for task in list_tasks():
            first = read(os.path.join(TASKS_DIR, task, "task.md")).strip().splitlines()[0]
            print(f"{task:30} {first[:90]}")
        return 0
    if opts.report:
        rows = [json.loads(l) for l in read(os.path.join(opts.report, "results.jsonl")).splitlines() if l.strip()]
        print(summarize(rows))
        return 0
    if not opts.models:
        ap.error("--models is required (e.g. hibox:gpt-6.1-sol)")
    if not os.path.exists(BIN):
        print(f"hcodex binary not found: {BIN} (set HCODEX_BIN)", file=sys.stderr)
        return 2

    models = parse_models(opts.models)
    tasks = list_tasks() if opts.tasks == "all" else [t.strip() for t in opts.tasks.split(",")]
    label = "-" + re.sub(r"[^A-Za-z0-9_.-]+", "-", opts.label) if opts.label else ""
    run_dir = opts.resume or os.path.join(RESULTS_DIR, dt.datetime.now().strftime("%Y-%m-%dT%H-%M-%S") + label)
    os.makedirs(run_dir, exist_ok=True)
    results_path = os.path.join(run_dir, "results.jsonl")
    version = subprocess.run([BIN, "--version"], capture_output=True, text=True).stdout.strip()
    done_rows = resumable_rows(results_path) if opts.resume else []
    if opts.resume:
        with open(results_path, "w", encoding="utf-8") as f:
            f.writelines(json.dumps(r, ensure_ascii=False) + "\n" for r in done_rows)
    else:
        with open(os.path.join(run_dir, "run.json"), "w", encoding="utf-8") as f:
            json.dump({"binary": BIN, "version": version, "models": models, "tasks": tasks, "repeat": opts.repeat, "effort": opts.effort, "config": opts.config, "platform": sys.platform}, f, indent=1)
    done_keys = {(r["provider"], r["model"], r["task"], r.get("rep", 1)) for r in done_rows}
    print(f"binary: {BIN} ({version})\nrun: {run_dir}\nmodels: {len(models)}\ntasks: {tasks}  x{opts.repeat}  jobs {opts.jobs}"
          + (f"\nconfig: {' '.join(opts.config)}" if opts.config else "")
          + (f"\nresumed: {len(done_rows)} attempts kept" if opts.resume else "") + "\n")

    attempts = []
    for spec in models:
        provider, _, model = spec.partition(":")
        if not model:
            print(f"skip {spec}: use provider:model", file=sys.stderr)
            continue
        for task in tasks:
            for rep in range(opts.repeat):
                if (provider, model, task, rep + 1) not in done_keys:
                    attempts.append((spec, provider, model, task, rep + 1))
    rows: list[dict] = list(done_rows)
    lock = threading.Lock()

    def one(attempt) -> dict:
        spec, provider, model, task, rep = attempt
        try:
            row = run_attempt(provider, model, task, opts.effort, opts.timeout, tuple(opts.config))
        except Exception as e:  # one broken attempt must not end the run
            # Not the model's failure: kept out of its pass rate, and run again by --resume.
            row = {"provider": provider, "model": model, "task": task, "passed": False, "status": "unavailable", "reason": "runner error",
                   "exit_code": -1, "seconds": 0, "tokens": None, "tool_calls": None, "tool_errors": None, "patches": None, "commands": None,
                   "session_id": None, "check_output": f"runner error: {e}", "last_message": "", "error_tail": "", "workspace": ""}
        row["rep"] = rep
        with lock:
            rows.append(row)
            with open(results_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
            mark = "PASS" if row["passed"] else ("UNAV" if row.get("status") == "unavailable" else "FAIL")
            print(f"{mark}  {spec:34} {task:28} rep {rep}  {row['seconds']:>6}s  tokens {row['tokens']}  calls {row['tool_calls']}  errors {row['tool_errors']}  [{len(rows)}/{len(attempts) + len(done_rows)}]", flush=True)
        return row

    # One worker per model keeps a model's attempts sequential; different models overlap.
    by_model: dict[str, list] = {}
    for a in attempts:
        by_model.setdefault(a[0], []).append(a)

    def run_model(model_attempts):
        strikes = 0
        for a in model_attempts:
            if strikes >= 2:
                # The provider refused this model twice in a row: do not burn the remaining
                # attempts (or the quota) on it; they are recorded as unavailable.
                spec, provider, model, task, rep = a
                with lock:
                    row = {"provider": provider, "model": model, "task": task, "passed": False, "status": "unavailable", "exit_code": -2,
                           "seconds": 0, "tokens": None, "tool_calls": None, "tool_errors": None, "patches": None, "commands": None,
                           "session_id": None, "check_output": "skipped: provider refused this model twice", "last_message": "", "error_tail": "", "workspace": "", "rep": rep}
                    rows.append(row)
                    with open(results_path, "a", encoding="utf-8") as f:
                        f.write(json.dumps(row, ensure_ascii=False) + "\n")
                    print(f"UNAV  {spec:34} {task:28} rep {rep}  skipped  [{len(rows)}/{len(attempts) + len(done_rows)}]", flush=True)
                continue
            row = one(a)
            if row["exit_code"] != -1:  # an error of the runner says nothing about the provider
                strikes = strikes + 1 if row.get("status") == "unavailable" else 0
            if opts.pause:
                time.sleep(opts.pause)

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, opts.jobs)) as pool:
        list(pool.map(run_model, by_model.values()))

    summary = summarize(rows)
    with open(os.path.join(run_dir, "summary.md"), "w", encoding="utf-8") as f:
        f.write(summary)
    print("\n" + summary)
    return 0


if __name__ == "__main__":
    sys.exit(main())
