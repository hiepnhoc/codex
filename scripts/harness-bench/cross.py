#!/usr/bin/env python3
"""Cross-harness bench: the same model and the same tasks, run by different harnesses.

  cross.py --harnesses hcodex,codex,opencode,claude --models gpt-6.1-terra,claude-haiku-5-5
           [--tasks a,b] [--repeat 2] [--timeout 300] [--jobs 2] [--label name] [--resume DIR]
           [--max-requests 100] [--suite features] [--home-config FILE]
  cross.py --report bench-results/cross-<run>

`run.py` holds the harness still and varies the model. This holds the model still and varies
the harness, so a difference in the numbers is the harness's. Three things keep it fair:

- every harness starts from an empty home made for the attempt: no skills, plugins,
  instructions or settings of the machine's owner;
- every harness reaches the provider through `wire.py`, which counts requests, tokens,
  cache hits and request size itself, the same way for all of them;
- the tasks and their `check.py` are the ones `run.py` uses.

The provider (`--provider`, default `hibox`) and its key are read from `~/.hcodex`; the key
stays in this process (see `wire.py`). A harness that is not installed is skipped, and so is
a harness that cannot run a model (Claude Code only runs `claude-*`).

`--suite features` runs `feature-tasks/` instead of `tasks/`: tasks that can only be solved with
something the harness brings (a skill, an MCP server, a plugin, sub-agents, AGENTS.md). Such a
task says what its home holds in `task.json`; see `task_spec`. `--home-config FILE` appends the
file's tables to the config of every attempt, to run the same tasks with a setting on and off.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time

try:
    import tomllib
except ModuleNotFoundError:  # Python < 3.11
    tomllib = None

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import wire  # noqa: E402

SUITES = {"coding": os.path.join(HERE, "tasks"), "features": os.path.join(HERE, "feature-tasks")}
TASKS_DIR = SUITES["coding"]
HOME_CONFIG = ""  # tables appended to the config of every codex-family home (`--home-config`)
RESULTS_DIR = os.path.join(HERE, "bench-results")
WINDOWS = sys.platform == "win32"
HCODEX_HOME = os.path.expanduser("~/.hcodex")
PLACEHOLDER_KEY = "bench-placeholder"
# The tasks tell the agent to run `python3`; the check has to judge with that same interpreter.
# (Where `python3` is newer than the one running this script, code the agent saw pass, such as
# nested quotes in an f-string, would be failed here for a syntax error.)
CHECK_PYTHON = shutil.which("python3") or sys.executable
# How long a task's `check.py`, and one `setup` step, may take.
CHECK_SECONDS = 180
# Settings of the session that starts the bench must not reach the harness under test.
SCRUB = ("CLAUDE", "ANTHROPIC_", "OPENAI_", "CODEX_", "OPENCODE", "GEMINI_", "GOOGLE_", "HCODEX_", "XDG_")
KEEP = ("CLAUDE_CODE_GIT_BASH_PATH",)


def read(path: str) -> str:
    with open(path, encoding="utf-8") as f:
        return f.read()


def write(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def clean_env(extra: dict[str, str], workspace: str, user_home: str) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k in KEEP or not k.upper().startswith(SCRUB)}
    # An empty user home: what the owner keeps in theirs (`~/.agents/skills`, `~/.claude`,
    # global instructions) is read by every harness and would be measured as the harness's.
    drive, tail = os.path.splitdrive(user_home)
    env.update(HOME=user_home, USERPROFILE=user_home, HOMEDRIVE=drive, HOMEPATH=tail or os.sep)
    # A shell leaves the folder the bench was started from in PWD, and some harnesses
    # (opencode) believe it over the process's own folder: they then work in this repository.
    for name in ("OLDPWD", "INIT_CWD"):
        env.pop(name, None)
    env["PWD"] = workspace
    env.update(NO_PROXY="127.0.0.1,localhost", no_proxy="127.0.0.1,localhost")
    env.update(extra)
    return env


def provider_endpoint(provider: str) -> tuple[str, str]:
    """(origin the provider's `/v1` hangs under, key) from the owner's hcodex home."""
    if tomllib is None:
        sys.exit("cross.py reads the provider from config.toml, which needs Python 3.11 or newer")
    config = tomllib.loads(read(os.path.join(HCODEX_HOME, "config.toml")))
    base = config["model_providers"][provider]["base_url"].rstrip("/")
    if base.endswith("/v1"):
        base = base[:-3]
    token = read(os.path.join(HCODEX_HOME, "provider-credentials", f"{provider}.token")).strip()
    return base, token


# ---------------------------------------------------------------- harnesses
# Each returns (argv, env, stdin text or None, how to read the final message).


def find(*candidates: str) -> str | None:
    for candidate in candidates:
        path = os.path.expandvars(os.path.expanduser(candidate))
        if os.path.isfile(path):
            return path
        found = shutil.which(candidate)
        if found and not found.lower().endswith((".cmd", ".ps1", ".bat")):
            return found
    return None


def owner_skills_off() -> str:
    """Config that switches off each skill in the owner's `~/.agents/skills`.

    On Windows these binaries ask the system for the profile folder, so an empty `USERPROFILE`
    does not hide the owner's skills; each is disabled by path, and the bundled ones stay.
    """
    root = os.path.join(os.path.expanduser("~"), ".agents", "skills")
    rules = []
    for folder, _dirs, files in os.walk(root, followlinks=True):
        if "SKILL.md" in files:
            path = os.path.join(folder, "SKILL.md").replace("\\", "/")
            rules.append(f"[[skills.config]]\npath = {json.dumps(path)}\nenabled = false\n")
    return "\n".join(rules) + "\n" if rules else ""


def codex_home(home: str, base: str, model: str, tables: str = "") -> dict[str, str]:
    """`tables` is TOML that only holds tables (`[mcp_servers.x]`, `[verify_gate]`): it follows a table."""
    write(
        os.path.join(home, "config.toml"),
        f'model = "{model}"\nmodel_provider = "bench"\ncheck_for_update_on_startup = false\n\n'
        + owner_skills_off()
        +
        f'[model_providers.bench]\nname = "bench"\nbase_url = "{base}/v1"\nwire_api = "responses"\nenv_key = "BENCH_KEY"\n'
        + (f"\n{tables.strip()}\n" if tables.strip() else ""),
    )
    return {"CODEX_HOME": home, "BENCH_KEY": PLACEHOLDER_KEY}


def codex_argv(prefix: list[str], last: str) -> list[str]:
    # No sandbox helper on a bare Windows machine, so every harness runs unsandboxed in its
    # scratch folder; `run.py` does the same.
    return prefix + ["exec", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-o", last, "-"]


def hcodex(ctx: dict):
    binary = os.environ.get("HCODEX_BIN") or find("hcodex", "~/.hcodex/bin/hcodex.exe", "~/.hcodex/bin/hcodex")
    if not binary:
        return None
    env = codex_home(ctx["home"], ctx["base"], ctx["model"], ctx.get("tables", ""))
    return codex_argv([binary], ctx["last"]), env, ctx["prompt"], "file"


def codex(ctx: dict):
    script = find("%APPDATA%/crawbot/nodejs/node_modules/@openai/codex/bin/codex.js", "%APPDATA%/npm/node_modules/@openai/codex/bin/codex.js")
    binary = None if script else find("codex")
    node = shutil.which("node")
    if not (script and node) and not binary:
        return None
    env = codex_home(ctx["home"], ctx["base"], ctx["model"], ctx.get("tables", ""))
    return codex_argv([node, script] if script else [binary], ctx["last"]), env, ctx["prompt"], "file"


def opencode(ctx: dict):
    binary = find("%APPDATA%/npm/node_modules/opencode-ai/bin/opencode.exe", "opencode")
    if not binary:
        return None
    model = ctx["model"]
    config = {
        "$schema": "https://opencode.ai/config.json",
        "autoupdate": False,
        "share": "disabled",
        "model": f"bench/{model}",
        "small_model": f"bench/{model}",
        "enabled_providers": ["bench"],
        "permission": {"edit": "allow", "bash": "allow", "webfetch": "allow"},
        "provider": {
            "bench": {
                "npm": "@ai-sdk/openai-compatible",
                "name": "bench",
                "options": {"baseURL": f"{ctx['base']}/v1", "apiKey": PLACEHOLDER_KEY},
                "models": {model: {"name": model}},
            }
        },
    }
    path = os.path.join(ctx["home"], "opencode.json")
    write(path, json.dumps(config, indent=2))
    env = {
        "OPENCODE_CONFIG": path,
        "OPENCODE_DISABLE_AUTOUPDATE": "1",
        "XDG_CONFIG_HOME": os.path.join(ctx["home"], "config"),
        "XDG_DATA_HOME": os.path.join(ctx["home"], "data"),
        "XDG_CACHE_HOME": os.path.join(ctx["home"], "cache"),
        "XDG_STATE_HOME": os.path.join(ctx["home"], "state"),
        # Bun asks Windows for the profile folder; this is opencode's own override of it.
        "OPENCODE_TEST_HOME": ctx["user_home"],
        "OPENCODE_DISABLE_EXTERNAL_SKILLS": "1",
        "OPENCODE_DISABLE_CLAUDE_CODE": "1",
    }
    return [binary, "run", "--pure", "--dir", ctx["workspace"], "-m", f"bench/{model}", "--format", "json"], env, ctx["prompt"], "opencode-json"


def claude(ctx: dict):
    binary = find("~/.local/bin/claude.exe", "claude")
    if not binary or not ctx["model"].startswith("claude"):
        return None
    model = ctx["model"]
    env = {
        "CLAUDE_CONFIG_DIR": ctx["home"],
        "ANTHROPIC_BASE_URL": ctx["base"],
        "ANTHROPIC_AUTH_TOKEN": PLACEHOLDER_KEY,
        # Background calls (titles, summaries) stay on the model under test.
        "ANTHROPIC_DEFAULT_HAIKU_MODEL": model,
        "ANTHROPIC_DEFAULT_SONNET_MODEL": model,
        "ANTHROPIC_DEFAULT_OPUS_MODEL": model,
        "DISABLE_AUTOUPDATER": "1",
        "DISABLE_TELEMETRY": "1",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
    }
    argv = [binary, "-p", "--model", model, "--output-format", "json", "--permission-mode", "acceptEdits", "--allowedTools", "Bash,Read,Edit,Write,Glob,Grep", "--disable-slash-commands"]
    return argv, env, ctx["prompt"], "claude-json"


HARNESSES = {"hcodex": hcodex, "codex": codex, "opencode": opencode, "claude": claude}


def final_message(kind: str, output: str, last: str) -> str:
    if kind == "file":
        return read(last) if os.path.exists(last) else ""
    if kind == "claude-json":
        for line in reversed(output.strip().splitlines()):
            try:
                data = json.loads(line)
            except ValueError:
                continue
            if isinstance(data, dict) and "result" in data:
                return str(data.get("result") or "")
        return ""
    texts = []  # opencode-json: the text parts of the stream, the last one is the answer
    for line in output.splitlines():
        try:
            data = json.loads(line)
        except ValueError:
            continue
        part = data.get("part") if isinstance(data, dict) else None
        if isinstance(part, dict) and part.get("type") == "text" and part.get("text"):
            texts.append(part["text"])
    return texts[-1] if texts else ""


# ---------------------------------------------------------------- one attempt


def task_spec(task_dir: str) -> dict:
    """`task.json` of a task that needs more than a repo and a prompt. All keys are optional:

    - `harnesses`: the only harnesses the task makes sense for (it is skipped for the others);
    - `config`: tables for the home's config.toml, e.g. an `[mcp_servers.x]`;
    - `setup`: commands of the harness itself, run in the fresh home before the attempt
      (`["plugin", "add", "x@market"]`);
    - `need_tools`: the attempt only passes when the model called a tool whose name contains each.

    Next to it, `home/` is copied into the harness's home (skills) and `extra/` next to the
    workspace (an MCP server, a marketplace). In `config`, `setup` and the text files of both
    folders `@EXTRA@` is the copied `extra/` and `@PYTHON@` the interpreter running the bench.
    """
    path = os.path.join(task_dir, "task.json")
    return json.loads(read(path)) if os.path.exists(path) else {}


def task_runs(harness: str, task: str) -> bool:
    only = task_spec(os.path.join(TASKS_DIR, task)).get("harnesses")
    return not only or harness in only


def forward(path: str) -> str:
    return path.replace("\\", "/")


def fill(text: str, extra: str) -> str:
    return text.replace("@EXTRA@", forward(extra)).replace("@PYTHON@", forward(sys.executable))


def copy_filled(source: str, target: str, extra: str) -> None:
    """Copy a folder of the task, with the placeholders of its text files filled in."""
    for root, _dirs, files in os.walk(source):
        for name in files:
            path = os.path.join(root, name)
            with open(path, "rb") as f:
                data = f.read()
            if b"@EXTRA@" in data or b"@PYTHON@" in data:
                data = fill(data.decode("utf-8"), extra).encode("utf-8")
            out = os.path.join(target, os.path.relpath(path, source))
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with open(out, "wb") as f:
                f.write(data)


def missed_tools(needed: list[str], called: dict[str, int]) -> list[str]:
    return [need for need in needed if not any(need in name for name in called)]


def remove_tree(folder: str) -> None:
    """Delete an attempt's scratch folder. On Windows the pack files of a git clone are read-only
    and `rmtree` leaves them: a fresh home clones the plugin catalogue, some 30 MB an attempt."""

    def writable(function, path, _error) -> None:
        try:
            os.chmod(path, stat.S_IWRITE)
            function(path)
        except OSError:
            pass  # still in use: what is left is a temp folder

    shutil.rmtree(folder, onerror=writable)


def kill_tree(process: subprocess.Popen) -> None:
    if WINDOWS:
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        process.kill()


def run_limited(argv: list[str], cwd: str, env: dict, timeout: float, stdin: str | None = None) -> tuple[int, str]:
    """Run a program for at most `timeout` seconds. Out of time it is 124 with what it had printed:
    the program and what it started are ended, and a survivor holding the pipe is not waited for."""
    process = subprocess.Popen(argv, cwd=cwd, env=env, stdin=subprocess.PIPE if stdin else subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        raw, _ = process.communicate(stdin.encode("utf-8") if stdin else None, timeout=timeout)
        return process.returncode, (raw or b"").decode("utf-8", "replace")
    except subprocess.TimeoutExpired:
        kill_tree(process)
    try:
        raw, _ = process.communicate(timeout=10)
    except subprocess.TimeoutExpired as late:
        raw = late.stdout
    return 124, (raw or b"").decode("utf-8", "replace") + f"\n[timed out after {timeout:g}s]"


def tree_digest(folder: str) -> str:
    digest = hashlib.sha256()
    for root, dirs, files in os.walk(folder):
        dirs.sort()
        for name in sorted(files):
            path = os.path.join(root, name)
            digest.update(os.path.relpath(path, folder).encode())
            with open(path, "rb") as f:
                digest.update(f.read())
    return digest.hexdigest()


def run_attempt(recorder: wire.Recorder, harness: str, model: str, task: str, rep: int, timeout: float, keep: bool) -> dict | None:
    task_dir = os.path.join(TASKS_DIR, task)
    scratch = tempfile.mkdtemp(prefix=f"hbx-{harness}-{task[:12]}-")
    workspace = os.path.join(scratch, "repo")
    shutil.copytree(os.path.join(task_dir, "repo"), workspace)
    attempt = os.path.basename(scratch)
    before = tree_digest(task_dir)
    ctx = {
        "workspace": workspace,
        "home": os.path.join(scratch, "home"),
        "base": recorder.base(attempt),
        "model": model,
        "last": os.path.join(scratch, "last-message.txt"),
        "prompt": read(os.path.join(task_dir, "task.md")).strip(),
    }
    os.makedirs(ctx["home"], exist_ok=True)
    user_home = ctx["user_home"] = os.path.join(scratch, "user")
    os.makedirs(user_home, exist_ok=True)
    spec, extra = task_spec(task_dir), os.path.join(scratch, "extra")
    if os.path.isdir(os.path.join(task_dir, "extra")):
        copy_filled(os.path.join(task_dir, "extra"), extra, extra)
    if os.path.isdir(os.path.join(task_dir, "home")):
        copy_filled(os.path.join(task_dir, "home"), ctx["home"], extra)
    ctx["tables"] = fill(spec.get("config", ""), extra) + "\n" + HOME_CONFIG
    plan = HARNESSES[harness](ctx)
    if plan is None:
        remove_tree(scratch)
        return None
    argv, env, stdin, kind = plan
    for step in spec.get("setup", []):
        # The harness's own subcommand comes before `exec` and what follows it.
        command = argv[: argv.index("exec")] + [fill(part, extra) for part in step]
        step_code, step_output = run_limited(command, workspace, clean_env(env, workspace, user_home), CHECK_SECONDS)
        if step_code != 0:
            raise SystemExit(f"{task}: setup step {step} failed for {harness}:\n{step_output[-1500:]}")

    started = time.time()
    code, output = run_limited(argv, workspace, clean_env(env, workspace, user_home), timeout, stdin)
    seconds = time.time() - started

    message = final_message(kind, output, ctx["last"])
    rows = recorder.take(attempt)
    # opencode on Windows can end without printing its last step; the answer is on the wire then.
    answer_from = "harness"
    if not message.strip() and kind == "opencode-json" and wire.last_reply(rows).strip():
        message, answer_from = wire.last_reply(rows), "wire"
    # `-I` makes Python ignore PYTHONIOENCODING, so UTF-8 is asked for with `-X utf8`: a checker
    # that prints an answer holding an arrow must not die on a Windows console code page.
    # A checker that runs out of time is a failed check: it runs the code the model wrote, and code
    # that never returns is wrong code, not a provider that did not answer.
    check_code, check_output = run_limited([CHECK_PYTHON, "-I", "-X", "utf8", os.path.join(task_dir, "check.py")], workspace, dict(os.environ, LAST_MESSAGE=message), CHECK_SECONDS)
    numbers = wire.summarize(rows)
    if tree_digest(task_dir) != before:
        raise SystemExit(f"{harness} changed the task's own files in {task_dir} instead of its scratch copy; restore them (git checkout) before another run")
    served = numbers["requests"] - numbers["http_errors"]
    missed = missed_tools(spec.get("need_tools", []), numbers["tools_called"])
    passed = check_code == 0 and not missed
    row = {
        "harness": harness,
        "model": model,
        "task": task,
        "rep": rep,
        "attempt": attempt,  # the name its dumped requests start with
        "passed": passed,
        "check_passed": check_code == 0,
        "missed_tools": missed,
        # The provider answering nothing is not the harness failing the task.
        "status": "pass" if passed else ("unavailable" if served == 0 else "fail"),
        "timed_out": code == 124,
        "exit_code": code,
        "seconds": round(seconds, 1),
        "last_message": message[-500:],
        "answer_from": answer_from,  # "wire": the harness printed no answer, the last reply on the wire was scored
        "check_output": check_output[-800:],
        "output_tail": output[-1200:] if not passed else "",
        **numbers,
    }
    if keep:
        row["scratch"] = scratch
    else:
        remove_tree(scratch)
    return row


def attempt_order(tasks: list[str], repeat: int, capped: bool) -> list[tuple[str, int]]:
    """(task, rep) in the order they run. Under a request cap every task has its first run before
    any has a second, so a model that is stopped early has still seen all of them."""
    if capped:
        return [(task, rep) for rep in range(repeat) for task in tasks]
    return [(task, rep) for task in tasks for rep in range(repeat)]


# ---------------------------------------------------------------- report


def mean(values: list[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def k(value: float) -> str:
    return f"{value / 1000:.1f}k" if value >= 1000 else f"{value:.0f}"


def summary(rows: list[dict]) -> str:
    lines = ["# Cross-harness bench", ""]
    models = sorted({r["model"] for r in rows})
    tasks = sorted({r["task"] for r in rows})
    for model in models:
        lines += [f"## {model}", "", "| Harness | Pass | Requests | Input tok | Cached | Output tok | Peak ctx | First request | Tools | Tool calls | Seconds | HTTP errors |", "|---|---|---|---|---|---|---|---|---|---|---|---|"]
        for harness in HARNESSES:
            mine = [r for r in rows if r["model"] == model and r["harness"] == harness]
            scored = [r for r in mine if r["status"] != "unavailable"]
            if not mine:
                continue
            if not scored:
                lines.append(f"| {harness} | provider never answered ({len(mine)} attempts) | | | | | | | | | | |")
                continue
            total_in = sum(r["input_tokens"] for r in scored)
            cached = sum(r["cached_tokens"] for r in scored)
            reported = sum(r["usage_reported"] for r in scored)
            lines.append(
                "| {h} | {p}/{n} | {req:.1f} | {i} | {c} | {o} | {peak} | {first} | {tools} | {calls:.1f} | {s:.0f} | {e} |".format(
                    h=harness,
                    p=sum(r["passed"] for r in scored),
                    n=len(scored),
                    req=mean([r["requests"] for r in scored]),
                    i=k(mean([r["input_tokens"] for r in scored])) if reported else "not reported",
                    c=f"{100 * cached / total_in:.0f}%" if total_in else "-",
                    o=k(mean([r["output_tokens"] for r in scored])) if reported else "-",
                    peak=k(mean([r["peak_input_tokens"] for r in scored])) if reported else "-",
                    first=k(mean([r["first_request_bytes"] for r in scored])) + "B",
                    tools=f"{mean([r['first_tools'] for r in scored]):.0f}",
                    calls=mean([r["wire_tool_calls"] for r in scored]),
                    s=mean([r["seconds"] for r in scored]),
                    e=sum(r["http_errors"] for r in scored),
                )
            )
        lines += ["", "| Harness | " + " | ".join(tasks) + " |", "|---|" + "---|" * len(tasks)]
        for harness in HARNESSES:
            cells = []
            for task in tasks:
                mine = sorted((r for r in rows if r["model"] == model and r["harness"] == harness and r["task"] == task), key=lambda r: r["rep"])
                cells.append("".join({"pass": "✓", "fail": "✗", "unavailable": "?"}[r["status"]] for r in mine) or "-")
            if any(cell != "-" for cell in cells):
                lines.append(f"| {harness} | " + " | ".join(cells) + " |")
        lines.append("")
    lines += [
        "Per attempt, means over attempts the provider answered. Input tok includes the cached part; Cached is its share.",
        "First request is the size of the first model request on the wire: system prompt, tool schemas and the task, the cost every later request repeats.",
        "Tool calls are the calls the model asked for, counted on the wire. `?` = the provider never answered that attempt.",
    ]
    return "\n".join(lines) + "\n"


def load(run_dir: str) -> list[dict]:
    path = os.path.join(run_dir, "results.jsonl")
    if not os.path.exists(path):
        return []
    return [json.loads(line) for line in read(path).splitlines() if line.strip()]


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--harnesses", default=",".join(HARNESSES))
    parser.add_argument("--models", default="")
    parser.add_argument("--tasks", default="")
    parser.add_argument("--provider", default="hibox")
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--timeout", type=float, default=300)
    parser.add_argument("--jobs", type=int, default=1)
    parser.add_argument("--pause", type=float, default=2)
    parser.add_argument("--label", default="")
    parser.add_argument("--resume", default="")
    parser.add_argument("--max-requests", type=int, default=0, help="per harness and model: start no further attempt once it has made this many requests (the attempt in flight still finishes)")
    parser.add_argument("--report", default="")
    parser.add_argument("--suite", default="coding", choices=sorted(SUITES), help="`features`: the tasks of feature-tasks/, which need a skill, an MCP server, a plugin, sub-agents or AGENTS.md")
    parser.add_argument("--home-config", default="", help="a file of TOML tables appended to the config of every attempt's home (codex-family harnesses)")
    parser.add_argument("--keep", action="store_true", help="keep each attempt's scratch folder")
    parser.add_argument("--dump", action="store_true", help="keep each attempt's first agent request under <run>/requests")
    parser.add_argument("--dump-all", action="store_true", help="keep every request and response of every attempt (for reading one attempt)")
    args = parser.parse_args()

    if args.report:
        print(summary(load(args.report)))
        return 0
    if not args.models:
        parser.error("--models is required")
    global TASKS_DIR, HOME_CONFIG
    TASKS_DIR = SUITES[args.suite]
    HOME_CONFIG = read(args.home_config) if args.home_config else ""
    all_tasks = sorted(n for n in os.listdir(TASKS_DIR) if os.path.isfile(os.path.join(TASKS_DIR, n, "task.md")))
    tasks = [t for t in args.tasks.split(",") if t] or all_tasks
    harnesses = [h for h in args.harnesses.split(",") if h]
    unknown = [t for t in tasks if t not in all_tasks] + [h for h in harnesses if h not in HARNESSES]
    if unknown:
        parser.error(f"unknown: {', '.join(unknown)}")

    stamp = dt.datetime.now().strftime("%Y-%m-%dT%H-%M-%S")
    run_dir = args.resume or os.path.join(RESULTS_DIR, f"cross-{stamp}" + (f"-{args.label}" if args.label else ""))
    os.makedirs(run_dir, exist_ok=True)
    rows = load(run_dir)
    done = {(r["harness"], r["model"], r["task"], r["rep"]) for r in rows}
    base, token = provider_endpoint(args.provider)
    recorder = wire.Recorder(base, token)
    if args.dump or args.dump_all:
        recorder.dump_dir = os.path.join(run_dir, "requests")
        recorder.dump_all = args.dump_all
    lock = threading.Lock()
    # What ended the run early. The attempts run on several threads, and an exit raised on one of
    # them ends only that thread: the others would go on, on task files the message says are
    # no longer the task's. So the reason is kept here and every thread looks before its next attempt.
    stopped: list[str] = []
    # A harness and model whose attempt the runner itself could not carry out; `--resume` runs the rest.
    broken: list[str] = []

    def combo(harness: str, model: str) -> None:
        """One harness on one model: its attempts run one after another."""
        with lock:
            used = sum(r.get("requests", 0) for r in rows if (r["harness"], r["model"]) == (harness, model))
        unanswered = 0
        for task, rep in attempt_order(tasks, args.repeat, bool(args.max_requests)):
            if (harness, model, task, rep) in done or not task_runs(harness, task):
                continue
            if args.max_requests and used >= args.max_requests:
                print(f"cap   {harness:9} {model}: {used} requests, --max-requests is {args.max_requests}; no further attempts", flush=True)
                return
            if stopped:
                return
            try:
                row = run_attempt(recorder, harness, model, task, rep, args.timeout, args.keep)
            except SystemExit as reason:
                with lock:
                    stopped.append(str(reason))
                return
            except Exception as error:  # the other harnesses and models still have their run, and the summary is still written
                with lock:
                    broken.append(f"{harness} {model} {task}: {type(error).__name__}: {error}")
                return
            if row is None:
                print(f"skip  {harness:9} {model}: not installed, or cannot run this model", flush=True)
                return
            used += row["requests"]
            with lock:
                rows.append(row)
                with open(os.path.join(run_dir, "results.jsonl"), "a", encoding="utf-8") as f:
                    f.write(json.dumps(row, ensure_ascii=False) + "\n")
            print(
                f"{row['status']:5} {harness:9} {model:20} {task:28} {row['seconds']:5.0f}s req={row['requests']:<3} in={k(row['input_tokens']):>7} cached={k(row['cached_tokens']):>7} out={k(row['output_tokens']):>6} err={row['http_errors']}",
                flush=True,
            )
            unanswered = unanswered + 1 if row["status"] == "unavailable" else 0
            if unanswered == 2:
                print(f"stop  {harness:9} {model}: the provider did not answer two attempts in a row; not asking again", flush=True)
                return
            time.sleep(args.pause)

    combos = [(h, m) for m in args.models.split(",") if m for h in harnesses]
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        for future in [pool.submit(combo, h, m) for h, m in combos]:
            future.result()
    recorder.close()
    text = summary(rows)
    write(os.path.join(run_dir, "summary.md"), text)
    print("\n" + text)
    print(f"results: {run_dir}")
    for line in broken:
        print(f"error {line}", file=sys.stderr)
    for line in stopped[:1]:
        print(f"stopped: {line}", file=sys.stderr)
    if stopped or broken:
        print(f"the run is not complete; when the cause is gone, go on with --resume {run_dir}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
