#!/usr/bin/env python3
"""What a person sees in the desktop app while a model works: one turn per model through `hcodex app-server`.

  ux.py --models gpt-6.1-terra,claude-haiku-5-5 [--repeat 2] [--jobs 3] [--out DIR] [--timeout 240]
  ux.py --report DIR

`run.py` and `cross.py` score the result of a turn. The app shows the turn while it happens, and
how that feels differs a lot per model: how long the window stays empty, whether a Thinking block
appears, whether the answer streams or lands in one piece, how long nothing moves. This drives
the same JSON-RPC the app uses (thread/start, turn/start) on a small task that needs a command, an
edit and an answer, and keeps every notification with the time it arrived.

Like `cross.py`: an empty home per attempt, the provider (`--provider`, default `hibox`) reached
through `wire.py`, the key read from `~/.hcodex` and kept in this process. The turn runs without
approvals in a scratch copy of `tasks/fix-off-by-one`, so approval prompts are not measured here.
"""

from __future__ import annotations

import argparse
import collections
import concurrent.futures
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
sys.path.insert(0, HERE)
import cross  # noqa: E402
import wire  # noqa: E402

TASK = "fix-off-by-one"
PROMPT = (
    "Run `python3 -m unittest` in this folder: one test fails. Find the bug, fix it in the code (not in the test), "
    "and run the tests again. Then explain in two or three sentences what was wrong."
)
# Notifications that put something on the screen (the rest is bookkeeping of the thread).
VISIBLE = ("item/", "turn/plan/updated", "turn/diff/updated")
TEXT_DELTA = "item/agentMessage/delta"


class AppServer:
    """`hcodex app-server` over stdio; every notification is kept with the moment it arrived."""

    def __init__(self, binary: str, env: dict, cwd: str):
        self.proc = subprocess.Popen([binary, "app-server"], cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.notes: list[tuple[float, dict]] = []
        self.results: dict[int, dict] = {}
        self.asked = 0  # requests of the server to the client: approvals, questions
        self.changed = threading.Condition()
        self.lock = threading.Lock()
        self.next_id = 0
        threading.Thread(target=self.read, daemon=True).start()

    def read(self) -> None:
        for line in self.proc.stdout:
            now = time.time()
            try:
                message = json.loads(line)
            except ValueError:
                continue
            with self.changed:
                if "id" in message and "method" in message:
                    self.asked += 1
                    self.send({"id": message["id"], "result": {"decision": "accept"}})
                elif "id" in message:
                    self.results[message["id"]] = message
                else:
                    self.notes.append((now, message))
                self.changed.notify_all()
        with self.changed:
            self.changed.notify_all()

    def send(self, message: dict) -> None:
        with self.lock:
            self.proc.stdin.write((json.dumps(message) + "\n").encode())
            self.proc.stdin.flush()

    def request(self, method: str, params: dict, timeout: float = 60) -> dict:
        self.next_id += 1
        request_id = self.next_id
        self.send({"id": request_id, "method": method, "params": params})
        deadline = time.time() + timeout
        with self.changed:
            while request_id not in self.results:
                if time.time() >= deadline or self.proc.poll() is not None:
                    raise RuntimeError(f"{method}: no answer within {timeout:.0f}s (app-server exit: {self.proc.poll()})")
                self.changed.wait(0.5)
            message = self.results.pop(request_id)
        if "error" in message:
            raise RuntimeError(f"{method}: {json.dumps(message['error'])[:300]}")
        return message.get("result") or {}

    def wait_turn(self, thread_id: str, timeout: float) -> bool:
        deadline, seen = time.time() + timeout, 0
        with self.changed:
            while True:
                while seen < len(self.notes):
                    note = self.notes[seen][1]
                    seen += 1
                    if note.get("method") == "turn/completed" and (note.get("params") or {}).get("threadId") == thread_id:
                        return True
                if time.time() >= deadline or self.proc.poll() is not None:
                    return False
                self.changed.wait(0.5)

    def close(self) -> None:
        cross.kill_tree(self.proc)
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            pass
        for pipe in (self.proc.stdin, self.proc.stdout):
            try:
                pipe.close()
            except OSError:
                pass


def text_chars(value) -> int:
    """Characters of readable text in a reasoning item's `summary` / `content` (lists of strings or parts)."""
    if isinstance(value, str):
        return len(value)
    if isinstance(value, list):
        return sum(text_chars(part) for part in value)
    if isinstance(value, dict):
        return text_chars(value.get("text") or value.get("summary") or value.get("content") or "")
    return 0


def measure(notes: list[tuple[float, dict]], started: float) -> dict:
    """The turn as the app would draw it, from the notifications and when each arrived."""
    visible = [
        (at - started, note)
        for at, note in notes
        # The person's own message is drawn the moment they send it; it is not the model showing up.
        if at >= started and str(note.get("method", "")).startswith(VISIBLE) and ((note.get("params") or {}).get("item") or {}).get("type") != "userMessage"
    ]
    deltas = [(t, len(str((note.get("params") or {}).get("delta") or ""))) for t, note in visible if note.get("method") == TEXT_DELTA]
    items = collections.Counter()
    summary_chars = content_chars = drawn = 0
    first_thinking = first_drawn = None
    for t, note in visible:
        item = (note.get("params") or {}).get("item") or {}
        kind = str(item.get("type") or "")
        if note.get("method") == "item/completed" and kind:
            items[kind] += 1
            if kind == "reasoning":
                summary_chars += text_chars(item.get("summary"))
                content_chars += text_chars(item.get("content"))
                # The app draws a Thinking block from the finished item's `summary` and from nothing else.
                if text_chars(item.get("summary")):
                    drawn += 1
                    first_drawn = t if first_drawn is None else first_drawn
        if ("reasoning" in str(note.get("method")) or kind == "reasoning") and first_thinking is None:
            first_thinking = t
    times = [t for t, _ in visible]
    end = max((at - started for at, note in notes if note.get("method") == "turn/completed"), default=None)
    gaps = [b - a for a, b in zip([0.0] + times, times + ([end] if end is not None else []))]
    turn_started = min((at - started for at, note in notes if at >= started and note.get("method") == "turn/started"), default=None)
    turn = next(((note.get("params") or {}).get("turn") or {} for _, note in reversed(notes) if note.get("method") == "turn/completed"), {})
    usage = [(note.get("params") or {}) for _, note in notes if note.get("method") == "thread/tokenUsage/updated"]
    methods = collections.Counter(str(note.get("method")) for at, note in notes if at >= started)
    return {
        "turn_status": str(turn.get("status") or ("no turn/completed" if end is None else "")),
        "turn_error": json.dumps(turn.get("error"))[:300] if turn.get("error") else "",
        "seconds": round(end, 1) if end is not None else None,
        "turn_started_s": round(turn_started, 2) if turn_started is not None else None,
        "first_event_s": round(times[0], 2) if times else None,
        "first_thinking_s": round(first_thinking, 2) if first_thinking is not None else None,
        "thinking_drawn_s": round(first_drawn, 2) if first_drawn is not None else None,
        "first_text_s": round(deltas[0][0], 2) if deltas else None,
        "longest_silence_s": round(max(gaps), 1) if gaps else None,
        "text_deltas": len(deltas),
        "text_chars": sum(size for _, size in deltas),
        "thinking_items": items.get("reasoning", 0),
        "thinking_drawn": drawn,
        "thinking_summary_chars": summary_chars,
        "thinking_content_chars": content_chars,
        "thinking_deltas": sum(count for method, count in methods.items() if "reasoning" in method and "Delta" in method),
        "commands": items.get("commandExecution", 0),
        "command_output_deltas": methods.get("item/commandExecution/outputDelta", 0),
        "file_changes": items.get("fileChange", 0),
        "diff_updates": methods.get("turn/diff/updated", 0),
        "plan_updates": methods.get("turn/plan/updated", 0),
        "usage_updates": len(usage),
        "items": dict(sorted(items.items())),
        "methods": dict(sorted(methods.items())),
    }


def file_name(model: str) -> str:
    """A model id as part of a file name: `org/model:tag` must not name a folder, a drive or a stream."""
    return re.sub(r"[^A-Za-z0-9._-]", "_", model).lstrip(".") or "model"


def run_attempt(recorder: wire.Recorder, binary: str, model: str, rep: int, timeout: float, notes_dir: str) -> dict:
    task_dir = os.path.join(cross.SUITES["coding"], TASK)
    scratch = tempfile.mkdtemp(prefix="hbu-")
    workspace, home, user_home = (os.path.join(scratch, name) for name in ("repo", "home", "user"))
    shutil.copytree(os.path.join(task_dir, "repo"), workspace)
    os.makedirs(home)
    os.makedirs(user_home)
    attempt = os.path.basename(scratch)
    env = cross.clean_env(cross.codex_home(home, recorder.base(attempt), model), workspace, user_home)
    server = AppServer(binary, env, workspace)
    row = {"model": model, "rep": rep}
    started = time.time()
    try:
        server.request("initialize", {"clientInfo": {"name": "harness-bench", "title": "harness bench", "version": "0"}, "capabilities": {"experimentalApi": True}})
        server.send({"method": "initialized"})
        thread = server.request("thread/start", {"cwd": workspace, "approvalPolicy": "never", "sandbox": "danger-full-access"})["thread"]["id"]
        started = time.time()
        server.request("turn/start", {"threadId": thread, "input": [{"type": "text", "text": PROMPT, "text_elements": []}]})
        row["timed_out"] = not server.wait_turn(thread, timeout)
    except RuntimeError as error:
        row["error"] = str(error)[:300]
    finally:
        server.close()
    row.update(measure(server.notes, started))
    row["questions_to_the_user"] = server.asked
    check_code, _ = cross.run_limited([cross.CHECK_PYTHON, "-I", "-X", "utf8", os.path.join(task_dir, "check.py")], workspace, dict(os.environ, PYTHONIOENCODING="utf-8"), cross.CHECK_SECONDS)
    calls = recorder.take(attempt)
    numbers = wire.summarize(calls)
    waits = [r["first_byte_s"] for r in calls if "first_byte_s" in r and r.get("tools")]
    served = numbers["requests"] - numbers["http_errors"]
    row.update(
        passed=check_code == 0,
        status="pass" if check_code == 0 else ("unavailable" if served == 0 else "fail"),
        requests=numbers["requests"], http_errors=numbers["http_errors"], input_tokens=numbers["input_tokens"], output_tokens=numbers["output_tokens"],
        reasoning_tokens=numbers["reasoning_tokens"], tools_called=numbers["tools_called"],
        provider_first_byte_s=round(sum(waits) / len(waits), 2) if waits else None,
    )
    os.makedirs(notes_dir, exist_ok=True)
    with open(os.path.join(notes_dir, f"{file_name(model)}.{rep}.jsonl"), "w", encoding="utf-8") as f:
        for at, note in server.notes:
            f.write(json.dumps({"t": round(at - started, 3), **note}, ensure_ascii=False)[:4000] + "\n")
    cross.remove_tree(scratch)
    return row


def mean(values: list) -> float | None:
    values = [v for v in values if v is not None]
    return sum(values) / len(values) if values else None


def show(value, digits: int = 1) -> str:
    return "-" if value is None else f"{value:.{digits}f}"


def summary(rows: list[dict]) -> str:
    lines = [
        "# What the app shows per model",
        "",
        "| Model | Turns | Done | Turn starts (s) | First sign (s) | Thinking arrives (s) | Thinking drawn (s) | Thinking blocks | Thinking chars | First text (s) | Text pieces | Chars / piece | Longest silence (s) | Turn (s) | Commands | Edits | Provider first byte (s) |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for model in sorted({r["model"] for r in rows}):
        mine = [r for r in rows if r["model"] == model]
        scored = [r for r in mine if r["status"] != "unavailable"]
        if not scored:
            lines.append(f"| {model} | {len(mine)} | provider never answered | | | | | | | | | | | | | | |")
            continue
        pieces, chars = sum(r["text_deltas"] for r in scored), sum(r["text_chars"] for r in scored)
        lines.append(
            "| {m} | {n} | {p}/{n} | {begin} | {first} | {arrives} | {drawn} | {blocks} of {think} | {tchars} | {text} | {pieces} | {per} | {gap} | {total} | {cmd} | {edit} | {byte} |".format(
                m=model, n=len(scored), p=sum(r["passed"] for r in scored),
                begin=show(mean([r["turn_started_s"] for r in scored])),
                first=show(mean([r["first_event_s"] for r in scored])),
                arrives=show(mean([r["first_thinking_s"] for r in scored])),
                drawn=show(mean([r["thinking_drawn_s"] for r in scored])),
                blocks=show(mean([r["thinking_drawn"] for r in scored])), think=show(mean([r["thinking_items"] for r in scored])),
                tchars=show(mean([r["thinking_summary_chars"] + r["thinking_content_chars"] for r in scored]), 0),
                text=show(mean([r["first_text_s"] for r in scored])),
                pieces=show(pieces / len(scored), 0), per=show(chars / pieces if pieces else None, 0),
                gap=show(mean([r["longest_silence_s"] for r in scored])), total=show(mean([r["seconds"] for r in scored]), 0),
                cmd=show(mean([r["commands"] for r in scored])), edit=show(mean([r["file_changes"] for r in scored])),
                byte=show(mean([r["provider_first_byte_s"] for r in scored])),
            )
        )
    lines += [
        "",
        "Per turn, means over turns the provider answered. Turn starts: seconds from sending the message to `turn/started`. First sign: until",
        "anything of the model is drawn. Thinking arrives: the first reasoning event on the wire; Thinking drawn: the first finished reasoning",
        "item with a summary, which is what the app makes a Thinking block of (`x of y`: blocks drawn, of reasoning items received).",
        "Text pieces: how many deltas the answer came in (1 = it lands at once). Longest silence: the longest stretch with nothing new drawn.",
    ]
    return "\n".join(lines) + "\n"


def load(run_dir: str) -> list[dict]:
    path = os.path.join(run_dir, "ux.jsonl")
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--models", default="")
    parser.add_argument("--provider", default="hibox")
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--timeout", type=float, default=240)
    parser.add_argument("--jobs", type=int, default=1)
    parser.add_argument("--out", default="", help="run folder; a run is resumed when it already holds results")
    parser.add_argument("--report", default="")
    args = parser.parse_args()
    if args.report:
        print(summary(load(args.report)))
        return 0
    if not args.models:
        parser.error("--models is required")
    binary = os.environ.get("HCODEX_BIN") or cross.find("hcodex", "~/.hcodex/bin/hcodex.exe", "~/.hcodex/bin/hcodex")
    if not binary:
        sys.exit("hcodex is not installed; set HCODEX_BIN")
    run_dir = args.out or os.path.join(cross.RESULTS_DIR, "ux-" + time.strftime("%Y-%m-%dT%H-%M-%S"))
    os.makedirs(run_dir, exist_ok=True)
    rows = load(run_dir)
    done = {(r["model"], r["rep"]) for r in rows}
    base, token = cross.provider_endpoint(args.provider)
    recorder = wire.Recorder(base, token)
    lock = threading.Lock()

    def model_run(model: str) -> None:
        unanswered = 0
        for rep in range(args.repeat):
            if (model, rep) in done:
                continue
            row = run_attempt(recorder, binary, model, rep, args.timeout, os.path.join(run_dir, "notes"))
            with lock:
                rows.append(row)
                with open(os.path.join(run_dir, "ux.jsonl"), "a", encoding="utf-8") as f:
                    f.write(json.dumps(row, ensure_ascii=False) + "\n")
            print(f"{row['status']:5} {model:22} first={show(row['first_event_s'])}s think={row['thinking_drawn']}/{row['thinking_items']} text@{show(row['first_text_s'])}s pieces={row['text_deltas']} silence={show(row['longest_silence_s'])}s total={show(row['seconds'], 0)}s {row.get('error', '')}", flush=True)
            unanswered = unanswered + 1 if row["status"] == "unavailable" else 0
            if unanswered == 2:
                return

    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        for future in [pool.submit(model_run, m) for m in args.models.split(",") if m]:
            future.result()
    recorder.close()
    text = summary(rows)
    with open(os.path.join(run_dir, "summary.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    print("\n" + text)
    print(f"results: {run_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
