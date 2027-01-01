"""BN: the harness bench (scripts/harness-bench) without a model: its pure functions and task checkers.

No hcodex binary, no provider: run.py and compare.py are loaded by path (their folder has a
hyphen) and every `tasks/<task>/check.py` is run the way run.py runs it, against a copy of
the task's repo.
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

from harness_lib import PROCESS_GLOBALS, REPO, test_root_dir

BENCH = os.path.join(REPO, "scripts", "harness-bench")
TASKS = os.path.join(BENCH, "tasks")
PASS, FAIL, NOT_RUN = "✓", "✗", "·"
SESSION = "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001"


def load(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, os.path.join(BENCH, filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bench = load("hcodex_bench_run", "run.py")
compare = load("hcodex_bench_compare", "compare.py")
stress = load("hcodex_bench_stress", "gen_stress_tasks.py")
features = load("hcodex_bench_features", "gen_feature_tasks.py")
FEATURE_TASKS = os.path.join(BENCH, "feature-tasks")


def row(model: str, task: str, status: str, **fields) -> dict:
    """One attempt as run.py records it."""
    base = {
        "provider": "p", "model": model, "task": task, "passed": status == "pass", "status": status, "reason": "",
        "exit_code": 0 if status == "pass" else 1, "seconds": 10.0,
        "tokens": None if status == "unavailable" else 1000,
        "tool_calls": None if status == "unavailable" else 4,
        "tool_errors": None if status == "unavailable" else 0,
        "patches": None if status == "unavailable" else 1,
    }
    base.update(fields)
    return base


def tables(markdown: str) -> list[list[list[str]]]:
    """The Markdown tables of a summary: per table, the cells of each row (separator rows dropped)."""
    found, current = [], []
    for line in markdown.splitlines():
        if line.startswith("|"):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if not all(set(c) <= {"-"} for c in cells):
                current.append(cells)
        elif current:
            found.append(current)
            current = []
    if current:
        found.append(current)
    return found


class BenchCase(unittest.TestCase):
    maxDiff = None

    def scratch(self) -> str:
        path = tempfile.mkdtemp(prefix="hcodex-bench-unit-", dir=test_root_dir())
        self.addCleanup(shutil.rmtree, path, ignore_errors=True)
        return path

    def write(self, path: str, text: str) -> str:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        return path

    def run_dir(self, rows: list[dict], meta: dict | None = None) -> str:
        folder = self.scratch()
        self.write(os.path.join(folder, "results.jsonl"), "".join(json.dumps(r) + "\n" for r in rows))
        if meta is not None:
            self.write(os.path.join(folder, "run.json"), json.dumps(meta))
        return folder

    def script(self, name: str, *args: str) -> tuple[int, str]:
        done = subprocess.run(
            [sys.executable, os.path.join(BENCH, name), *args],
            cwd=self.scratch(), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120,
        )
        return done.returncode, done.stdout.decode("utf-8", "replace").replace("\r\n", "\n")


class BenchRun(BenchCase):
    def test_BN01_importing_the_bench_scripts_has_no_side_effects(self):
        """Importing run.py or compare.py prints nothing, writes nothing and leaves stdout as it was."""
        folder = self.scratch()
        code = (
            "import importlib.util, os, sys\n"
            "for name in ('run.py', 'compare.py'):\n"
            "    spec = importlib.util.spec_from_file_location('m_' + name[:-3], os.path.join(sys.argv[1], name))\n"
            "    module = importlib.util.module_from_spec(spec)\n"
            "    spec.loader.exec_module(module)\n"
            "print(sys.stdout.encoding.lower(), sys.stdout.errors, sys.stderr.errors, sorted(os.listdir('.')))\n"
        )
        env = dict(os.environ, PYTHONIOENCODING="ascii:strict", PYTHONDONTWRITEBYTECODE="1")
        done = subprocess.run([sys.executable, "-c", code, BENCH], cwd=folder, env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.strip(), "ascii strict backslashreplace []")
        self.assertEqual(done.stderr, "")

    def test_BN02_tokens_are_read_from_the_exec_output(self):
        """`tokens used` followed by a number (with thousands separators) is the attempt's token count; without it, None."""
        self.assertEqual(bench.tokens_from_output("answer\ntokens used\n12,345\n"), 12345)
        self.assertEqual(bench.tokens_from_output("tokens used  \n   987"), 987)
        self.assertEqual(bench.tokens_from_output("tokens used\n1,234,567 and more"), 1234567)
        self.assertIsNone(bench.tokens_from_output("ERROR: exceeded retry limit, last status: 429 Too Many Requests"))
        self.assertIsNone(bench.tokens_from_output("tokens used: 12"))
        self.assertIsNone(bench.tokens_from_output(""))

    def test_BN03_models_are_split_on_commas_and_newlines(self):
        """`--models` takes provider:model pairs separated by commas or newlines; blanks and `#` lines are dropped."""
        self.assertEqual(bench.parse_models("hibox:a, hibox:b ,other:c"), ["hibox:a", "hibox:b", "other:c"])
        self.assertEqual(bench.parse_models("hibox:a\n\n# not this one\n  hibox:b  \n#hibox:c\n,other:d,\n"), ["hibox:a", "hibox:b", "other:d"])
        self.assertEqual(bench.parse_models(""), [])
        self.assertEqual(bench.parse_models(" , \n"), [])

    def test_BN04_models_are_read_from_a_file(self):
        """`--models @file` reads the list from the file, with the same separators and comments."""
        path = self.write(os.path.join(self.scratch(), "models.txt"), "# tonight's run\nhibox:a\nhibox:b,other:c\n\n# other:d\n")
        self.assertEqual(bench.parse_models("@" + path), ["hibox:a", "hibox:b", "other:c"])
        with self.assertRaises(OSError):
            bench.parse_models("@" + path + ".missing")

    def test_BN05_a_run_without_results_resumes_from_nothing(self):
        """Resuming a run folder that has no results.jsonl keeps no rows."""
        self.assertEqual(bench.resumable_rows(os.path.join(self.scratch(), "results.jsonl")), [])

    def test_BN06_attempts_the_host_killed_are_run_again(self):
        """On resume, a failed attempt with a crash exit code and no tokens is dropped; one that produced tokens, an ordinary failure and a pass are kept."""
        rows = [
            row("a", "t1", "pass"),
            row("a", "t2", "fail", exit_code=1, tokens=None),
            row("a", "t3", "fail", exit_code=0xC000013A, tokens=4200),
            row("a", "t4", "unavailable", reason="quota", exit_code=1),
        ]
        killed = [row("a", f"k{n}", "fail", exit_code=code, tokens=None) for n, code in enumerate(sorted(bench.CRASH_EXIT_CODES))]
        self.assertEqual(len(killed), 5)
        path = self.write(os.path.join(self.scratch(), "results.jsonl"), "\n".join(json.dumps(r) for r in rows + killed) + "\n\n")
        self.assertEqual(bench.resumable_rows(path), rows)

    def test_BN07_a_skip_decided_on_a_crash_is_run_again(self):
        """On resume, a "refused twice, skipped" row is dropped when that model also has a crash row, and kept for a model that never crashed."""
        skipped_a = row("a", "t3", "unavailable", exit_code=-2)
        skipped_b = row("b", "t3", "unavailable", exit_code=-2)
        rows = [
            row("a", "t1", "fail", exit_code=0xC0000142, tokens=None),
            row("a", "t2", "pass"),
            skipped_a,
            row("b", "t1", "unavailable", reason="quota", exit_code=1),
            row("b", "t2", "unavailable", reason="quota", exit_code=1),
            skipped_b,
        ]
        path = self.write(os.path.join(self.scratch(), "results.jsonl"), "".join(json.dumps(r) + "\n" for r in rows))
        kept = bench.resumable_rows(path)
        self.assertNotIn(skipped_a, kept)
        self.assertIn(skipped_b, kept)
        self.assertEqual(kept, [rows[1], rows[3], rows[4], rows[5]])

    def test_BN08_session_stats_without_a_recorded_session(self):
        """No `session id:` in the output gives empty stats; an id with no rollout file gives the id and nothing else."""
        empty = {"session_id": None, "tool_calls": None, "tool_errors": None, "patches": None, "commands": None}
        with mock.patch.object(bench, "HOME", self.scratch()):
            self.assertEqual(bench.session_stats("no session here"), empty)
            self.assertEqual(bench.session_stats(f"session id: {SESSION}\n"), dict(empty, session_id=SESSION))

    def test_BN09_session_stats_count_the_tool_calls_of_the_rollout(self):
        """Tool calls, patches, shell commands and failed tool outputs are counted from the session's rollout file under the hcodex home."""
        def item(payload):
            return json.dumps({"timestamp": "2026-12-10T09:00:00Z", "type": "response_item", "payload": payload})

        lines = [
            json.dumps({"type": "session_meta", "payload": {"id": SESSION, "type": "function_call"}}),
            item({"type": "function_call", "name": "apply_patch", "call_id": "c1"}),
            item({"type": "function_call_output", "call_id": "c1", "output": "Success. Updated the following files:\nM pricing.py"}),
            item({"type": "function_call", "name": "exec_command", "call_id": "c2"}),
            item({"type": "function_call_output", "call_id": "c2", "output": "Process exited 1\nFAILED (failures=1)"}),
            item({"type": "custom_tool_call", "name": "apply_patch", "call_id": "c3"}),
            item({"type": "custom_tool_call_output", "call_id": "c3", "output": {"content": "Invalid patch: hunk 1"}}),
            item({"type": "function_call", "name": "shell", "call_id": "c4"}),
            item({"type": "function_call_output", "call_id": "c4", "output": "ok " * 200 + "error far past the part that is read"}),
            item({"type": "function_call", "name": "mcp__docs__search", "call_id": "c5"}),
            "this line is not JSON",
            json.dumps({"type": "event_msg", "payload": {"type": "function_call", "name": "apply_patch"}}),
            item({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "error: none"}]}),
        ]
        home = self.scratch()
        self.write(os.path.join(home, "sessions", "2026", "12", "10", f"rollout-2026-12-10T09-00-00-{SESSION}.jsonl"), "\n".join(lines) + "\n")
        self.write(os.path.join(home, "sessions", "2026", "12", "10", "rollout-2026-12-10T08-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeffff0002.jsonl"),
                   item({"type": "function_call", "name": "apply_patch"}) + "\n")
        with mock.patch.object(bench, "HOME", home):
            stats = bench.session_stats(f"OpenAI Codex\nworkdir: x\nsession id: {SESSION}\n--------\n")
        self.assertEqual(stats, {"session_id": SESSION, "tool_calls": 5, "tool_errors": 2, "patches": 2, "commands": 2})

    def test_BN10_unavailable_attempts_are_not_scored(self):
        """The summary scores only attempts the provider served: refused ones are counted apart, with their reason, and leave the averages alone."""
        rows = [
            row("a", "t1", "pass", tokens=100, seconds=10, tool_calls=2, tool_errors=0, patches=1),
            row("a", "t2", "pass", tokens=300, seconds=20, tool_calls=4, tool_errors=1, patches=1),
            row("a", "t3", "fail", tokens=200, seconds=30, tool_calls=6, tool_errors=2, patches=4),
            row("a", "t4", "unavailable", reason="quota", seconds=999),
        ]
        header, line = tables(bench.summarize(rows))[0]
        self.assertEqual(header, ["model", "scored", "pass", "unavailable", "tokens/attempt", "seconds", "tool calls", "tool errors", "patches"])
        self.assertEqual(line, ["p:a", "3", "2/3 (66%)", "1 (quota)", "200", "20", "4.0", "1.0", "2.0"])

    def test_BN11_a_model_the_provider_never_served_ranks_last(self):
        """A model with only unavailable attempts is listed last, below a model that failed everything, with `-` for its pass rate and every reason named."""
        rows = [
            row("dead", "t1", "unavailable", reason="quota"),
            row("dead", "t2", "unavailable", reason="incompatible"),
            row("dead", "t3", "unavailable", exit_code=-2),
            row("weak", "t1", "fail"),
            row("good", "t1", "pass"),
        ]
        ranking = tables(bench.summarize(rows))[0][1:]
        self.assertEqual([r[0] for r in ranking], ["p:good", "p:weak", "p:dead"])
        self.assertEqual(ranking[0][1:4], ["1", "1/1 (100%)", "0"])
        self.assertEqual(ranking[1][1:4], ["1", "0/1 (0%)", "0"])
        self.assertEqual(ranking[2], ["p:dead", "0", "0/0 (-)", "3 (incompatible, quota)", "0", "0", "0.0", "0.0", "0.0"])

    def test_BN12_the_task_matrix_marks_every_attempt(self):
        """The per-task table has one mark per attempt in run order: pass, fail, `?` for unavailable, and a dot for a task the model never ran."""
        rows = [
            row("a", "t2", "pass"), row("a", "t2", "fail"), row("a", "t2", "unavailable", reason="quota"),
            row("a", "t1", "fail"),
            row("b", "t1", "pass"), row("b", "t3", "unavailable", reason="quota"),
        ]
        matrix = tables(bench.summarize(rows))[1]
        self.assertEqual(matrix[0], ["model", "t1", "t2", "t3"])
        self.assertEqual({r[0]: r[1:] for r in matrix[1:]}, {
            "p:a": [FAIL, PASS + FAIL + "?", NOT_RUN],
            "p:b": [PASS, NOT_RUN, "?"],
        })

    def test_BN13_models_rank_by_pass_rate_then_by_tokens(self):
        """The summary orders models by pass rate, the cheaper one first on a tie; rows recorded before `status` existed count by `passed`."""
        legacy_pass = {"provider": "p", "model": "old", "task": "t1", "passed": True, "tokens": 50, "seconds": 1}
        legacy_fail = {"provider": "p", "model": "old", "task": "t2", "passed": False, "tokens": 50, "seconds": 1}
        rows = [
            row("half-dear", "t1", "pass", tokens=900), row("half-dear", "t2", "fail", tokens=900),
            row("all", "t1", "pass", tokens=5000), row("all", "t2", "pass", tokens=5000),
            legacy_pass, legacy_fail,
            row("none", "t1", "fail", tokens=10),
        ]
        ranking = tables(bench.summarize(rows))[0][1:]
        self.assertEqual([r[0] for r in ranking], ["p:all", "p:old", "p:half-dear", "p:none"])
        self.assertEqual(ranking[1][1:5], ["2", "1/2 (50%)", "0", "50"])

    def test_BN14_quota_and_overload_are_classified_as_quota(self):
        """A rate limit, a used-up account, an exhausted retry budget or a 5xx from the provider is `quota`: worth trying later."""
        for output in (
            "ERROR: exceeded retry limit, last status: 429 Too Many Requests",
            "stream error: unexpected status 429 Too Many Requests: slow down",
            '{"error":{"type":"usage_limit_reached","message":"The usage limit has been reached"}}',
            "error: USAGE_LIMIT",
            "proxy: no available account for model gpt-x",
            "unexpected status: HTTP 503",
            "upstream said HTTP 500 Internal Server Error",
            "http 502 from the gateway",
            "request failed: HTTP 429",
        ):
            with self.subTest(output=output):
                self.assertEqual(bench.classify(output), "quota")

    def test_BN15_a_refused_request_or_model_is_classified_as_incompatible(self):
        """An unknown model id, a rejected request shape or another 4xx is `incompatible`: the harness or the provider has to change."""
        for output in (
            '{"error":{"message":"Invalid model ID: nope-1"}}',
            "invalid model id",
            "The 'tools' parameter is not supported when using this model",
            "model not found: x",
            "Unknown model 'x'",
            "Validation failed: input[3].content must be a string",
            '{"error":{"type":"invalid_request_error","message":"bad"}}',
            "unexpected status: HTTP 400",
            "HTTP 404 Not Found",
            "provider answered http 422",
        ):
            with self.subTest(output=output):
                self.assertEqual(bench.classify(output), "incompatible")

    def test_BN16_an_ordinary_failure_is_not_classified(self):
        """Output with no provider refusal in it gives no reason; when both kinds appear, quota wins."""
        for output in (
            "",
            "FAILED (failures=1)\nAssertionError: 2.0 != 0.0",
            "HTTP 200 OK",
            "HTTP 302 Found",
            "HTTP 5\\d\\d",
            "HTTP 4\\d\\d",
            "HTTP 40",
            "served over HTTP/2 in 429 ms",
            "[timed out]",
        ):
            with self.subTest(output=output):
                self.assertEqual(bench.classify(output), "")
        self.assertEqual(bench.classify("HTTP 400 on the first try, then exceeded retry limit"), "quota")
        self.assertEqual(bench.classify("Invalid model ID\nHTTP 503"), "quota")

    def test_BN21_the_report_of_an_earlier_run_is_printed_without_a_binary(self):
        """`run.py --report <folder>` prints the summary of the folder's results.jsonl; `run.py --list` names every task."""
        rows = [row("a", "t1", "pass"), row("a", "t2", "fail"), row("b", "t1", "unavailable", reason="quota")]
        code, output = self.script("run.py", "--report", self.run_dir(rows))
        self.assertEqual(code, 0, output)
        self.assertEqual(output.strip(), bench.summarize(rows).strip())
        code, output = self.script("run.py", "--list")
        self.assertEqual(code, 0, output)
        self.assertEqual([line.split()[0] for line in output.splitlines() if line.strip()], bench.list_tasks())


class BenchCompare(BenchCase):
    def test_BN17_run_and_compare_classify_alike(self):
        """compare.py reads a provider refusal out of an error tail exactly as run.py does."""
        self.assertEqual(compare.QUOTA.pattern, bench.QUOTA.pattern)
        self.assertEqual(compare.QUOTA.flags, bench.QUOTA.flags)
        self.assertEqual(compare.INCOMPATIBLE.pattern, bench.INCOMPATIBLE.pattern)
        self.assertEqual(compare.INCOMPATIBLE.flags, bench.INCOMPATIBLE.flags)
        for output in ("HTTP 503", "HTTP 400", "429 Too Many Requests", "usage_limit", "Invalid model ID", "Validation failed", "HTTP 429", "tests failed", ""):
            with self.subTest(output=output):
                self.assertEqual(compare.classify(output), bench.classify(output))

    def test_BN18_old_rows_refused_by_the_provider_count_as_unavailable(self):
        """A row from before the `reason` field that failed with no tokens and a provider refusal in its error tail is `unavailable`; every other row keeps its status."""
        old = {"provider": "p", "model": "a", "task": "t", "passed": False, "tokens": None}
        for tail in ("unexpected status: HTTP 503", "unexpected status: HTTP 400", "429 Too Many Requests", "Invalid model ID: x", "usage_limit"):
            with self.subTest(tail=tail):
                self.assertEqual(compare.status(dict(old, error_tail=tail)), "unavailable")
                self.assertEqual(compare.status(dict(old, error_tail=tail, status="fail")), "unavailable")
        self.assertEqual(compare.status(dict(old, error_tail="AssertionError: 2.0 != 0.0")), "fail")
        self.assertEqual(compare.status(dict(old, error_tail=None)), "fail")
        self.assertEqual(compare.status(old), "fail")
        self.assertEqual(compare.status(dict(old, error_tail="HTTP 503", tokens=900)), "fail")
        self.assertEqual(compare.status(dict(old, error_tail="HTTP 503", reason="")), "fail")
        self.assertEqual(compare.status(dict(old, error_tail="HTTP 503", reason="timeout", status="fail")), "fail")
        self.assertEqual(compare.status(dict(old, passed=True, tokens=900)), "pass")
        self.assertEqual(compare.status(dict(old, passed=True, tokens=None, error_tail="HTTP 503")), "pass")
        self.assertEqual(compare.status(row("a", "t", "unavailable", reason="quota")), "unavailable")
        self.assertEqual(compare.status(row("a", "t", "pass")), "pass")

    def test_BN19_attempts_are_grouped_per_model(self):
        """Per model: scored and passed attempts, unavailable ones apart, the measured values of the scored ones, and each task's statuses in order."""
        rows = [
            row("a", "t1", "pass", tokens=100, tool_errors=0, patches=1, seconds=5.0),
            row("a", "t1", "fail", tokens=300, tool_errors=2, patches=None, seconds=7.0),
            row("a", "t2", "unavailable", reason="quota", seconds=1.0),
            {"provider": "p", "model": "a", "task": "t2", "passed": False, "tokens": None, "error_tail": "HTTP 400"},
            row("b", "t1", "fail", tokens=None, tool_errors=None, patches=None, seconds=3.0),
        ]
        models = compare.per_model(rows)
        self.assertEqual(sorted(models), ["p:a", "p:b"])
        self.assertEqual(models["p:a"], {
            "scored": 2, "pass": 1, "unavailable": 2, "tokens": [100, 300], "errors": [0, 2], "patches": [1],
            "seconds": [5.0, 7.0], "tasks": {"t1": ["pass", "fail"], "t2": ["unavailable", "unavailable"]},
        })
        self.assertEqual(models["p:b"], {
            "scored": 1, "pass": 0, "unavailable": 0, "tokens": [], "errors": [], "patches": [],
            "seconds": [3.0], "tasks": {"t1": ["fail"]},
        })

    def test_BN20_means_and_percentages_of_empty_groups(self):
        """The mean of nothing is 0, the pass rate of a model with nothing scored is `-`, and rates round down."""
        self.assertEqual(compare.mean([]), 0.0)
        self.assertEqual(compare.mean([1, 2, 6]), 3.0)
        self.assertEqual(compare.mean([2.5]), 2.5)
        self.assertEqual(compare.pct({"pass": 0, "scored": 0}), "-")
        self.assertEqual(compare.pct({"pass": 0, "scored": 4}), "0%")
        self.assertEqual(compare.pct({"pass": 2, "scored": 3}), "66%")
        self.assertEqual(compare.pct({"pass": 3, "scored": 3}), "100%")

    def test_BN22_two_runs_are_compared_into_a_report(self):
        """`compare.py before after --out file` writes per model the pass rate of each run, the direction of the change and the unavailable counts."""
        before = self.run_dir(
            [row("a", "t1", "pass", tokens=100), row("a", "t2", "fail", tokens=300),
             row("b", "t1", "pass"), row("b", "t2", "pass"),
             {"provider": "p", "model": "c", "task": "t1", "passed": False, "tokens": None, "error_tail": "unexpected status: HTTP 503"}],
            {"version": "hcodex 0.1.0"},
        )
        after = self.run_dir(
            [row("a", "t1", "pass", tokens=200), row("a", "t2", "pass", tokens=200),
             row("b", "t1", "pass"), row("b", "t2", "fail"),
             row("c", "t1", "unavailable", reason="quota")],
            {"version": "hcodex 0.2.0"},
        )
        out = os.path.join(self.scratch(), "report.md")
        code, output = self.script("compare.py", before, after, "--out", out)
        self.assertEqual(code, 0, output)
        with open(out, encoding="utf-8") as f:
            report = f.read()
        self.assertIn("hcodex 0.1.0 → hcodex 0.2.0", report.splitlines()[0])
        summary, matrix = tables(report)
        lines = {r[0]: r for r in summary[1:]}
        self.assertEqual([r[0] for r in summary[1:]], ["p:a", "p:b", "p:c"])
        self.assertEqual(lines["p:a"][1:6], ["1/2 (50%)", "2/2 (100%)", "▲ +50", "200", "200"])
        self.assertEqual(lines["p:b"][1:4], ["2/2 (100%)", "1/2 (50%)", "▼ -50"])
        self.assertEqual(lines["p:c"][1:4] + lines["p:c"][-1:], ["0/0 (-)", "0/0 (-)", "= +0", "1/1"])
        self.assertEqual(matrix[0], ["model", "t1", "t2"])
        self.assertEqual({r[0]: r[1:] for r in matrix[1:]}, {
            "p:a": [f"{PASS} → {PASS}", f"{FAIL} → {PASS}"],
            "p:b": [f"{PASS} → {PASS}", f"{PASS} → {FAIL}"],
            "p:c": ["? → ?", f"{NOT_RUN} → {NOT_RUN}"],
        })


PARSE_DURATION = '''    import re
    match = re.fullmatch(r"\\s*(?:(\\d+)h)?\\s*(?:(\\d+)m)?\\s*(?:(\\d+)s)?\\s*", text, re.IGNORECASE)
    if not match or not any(match.groups()):
        raise ValueError(f"not a duration: {text!r}")
    hours, minutes, seconds = (int(part or 0) for part in match.groups())
    return hours * 3600 + minutes * 60 + seconds
'''


class BenchRunner(BenchCase):
    """The main loop of run.py with the attempts themselves replaced."""

    def bench_run(self, attempt, *args: str, resume: str | None = None) -> tuple[list[dict], list[tuple[str, str]]]:
        """Run `run.py --tasks t1,t2,t3,t4 *args`; returns the recorded rows and the attempts made."""
        made = []

        def run_attempt(provider, model, task, *_rest):
            made.append((model, task))
            return attempt(model, task)

        results = self.scratch()
        argv = ["run.py", "--tasks", "t1,t2,t3,t4", *args] + (["--resume", resume] if resume else [])
        version = subprocess.CompletedProcess([], 0, stdout="hcodex 0.0.0\n", stderr="")
        # Names of the module are replaced, never the real `subprocess`: other test files run in
        # threads of this process.
        with (
            PROCESS_GLOBALS,
            mock.patch.object(bench, "run_attempt", run_attempt),
            mock.patch.object(bench, "RESULTS_DIR", results),
            mock.patch.object(bench, "BIN", sys.executable),
            mock.patch.object(bench, "subprocess", types.SimpleNamespace(run=lambda *_args, **_kwargs: version)),
            mock.patch.object(bench, "utf8_console"),
            mock.patch.object(sys, "argv", argv),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(bench.main(), 0)
        folder = resume or os.path.join(results, os.listdir(results)[0])
        self.folder = folder
        with open(os.path.join(folder, "results.jsonl"), encoding="utf-8") as f:
            return [json.loads(line) for line in f], made

    def test_BN59_two_refusals_skip_the_rest_of_that_model_only(self):
        """run.py: a model its provider refuses twice in a row is not asked again, and another model running at the same time is neither skipped with it nor keeps it going."""
        b_may_go_on = threading.Event()

        def attempt(model, task):
            # `refused` and `good` interleave: every answer of `good` lands between two of `refused`.
            if model == "good":
                b_may_go_on.wait(5)
                return row(model, task, "pass")
            b_may_go_on.set()
            time.sleep(0.02)
            return row(model, task, "unavailable", reason="quota")

        for jobs in ("1", "2"):
            with self.subTest(jobs=jobs):
                b_may_go_on.clear()
                rows, made = self.bench_run(attempt, "--models", "p:refused,p:good", "--jobs", jobs)
                self.assertEqual([task for model, task in made if model == "refused"], ["t1", "t2"])
                self.assertEqual([task for model, task in made if model == "good"], ["t1", "t2", "t3", "t4"])
                skipped = [r["task"] for r in rows if r["exit_code"] == -2]
                self.assertEqual(skipped, ["t3", "t4"])
                self.assertEqual(len(rows), 8)

    def test_BN60_an_error_of_the_runner_is_not_the_models_failure(self):
        """run.py: an attempt the runner itself broke on is recorded as unavailable, does not count as a refusal, stays out of the pass rate, and is run again by --resume."""
        def broken(model, task):
            if task in ("t1", "t2"):
                raise OSError("disk full")
            return row(model, task, "pass")

        rows, made = self.bench_run(broken, "--models", "p:m")
        self.assertEqual([task for _model, task in made], ["t1", "t2", "t3", "t4"], "two runner errors skipped the model")
        self.assertEqual([(r["task"], r["status"], r.get("reason")) for r in rows[:2]], [("t1", "unavailable", "runner error"), ("t2", "unavailable", "runner error")])
        self.assertIn("disk full", rows[0]["check_output"])
        self.assertIn("| p:m | 2 | 2/2 (100%) | 2 (runner error) |", bench.summarize(rows))
        rows, made = self.bench_run(lambda model, task: row(model, task, "pass"), "--models", "p:m", resume=self.folder)
        self.assertEqual([task for _model, task in made], ["t1", "t2"])
        self.assertEqual(sorted(r["task"] for r in rows if r["passed"]), ["t1", "t2", "t3", "t4"])
        self.assertEqual(len(rows), 4)

    def test_BN61_rows_of_a_runner_error_without_a_status_are_run_again(self):
        """On resume, the rows run.py wrote for its own errors before they had a `status` are dropped too."""
        old = row("a", "t1", "fail", exit_code=-1, tokens=None)
        del old["status"]
        path = self.write(os.path.join(self.scratch(), "results.jsonl"), json.dumps(old) + "\n")
        self.assertEqual(bench.resumable_rows(path), [])

    def test_BN62_a_time_limit_ends_the_program_and_what_it_started(self):
        """run.py: an attempt over its time limit ends within seconds with code 124 and the output so far, even when a command the program left running still holds its output."""
        # The child prints, starts a grandchild that inherits the pipe, and waits.
        child = (
            "import subprocess, sys, time\n"
            "print('working on it', flush=True)\n"
            "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
            "time.sleep(60)\n"
        )
        started = time.time()
        code, output = bench.run_limited([sys.executable, "-c", child], self.scratch(), dict(os.environ), 6)
        self.assertEqual(code, 124)
        self.assertLess(time.time() - started, 40)
        self.assertIn("[timed out]", output)
        self.assertIn("working on it", output)
        code, output = bench.run_limited([sys.executable, "-c", "print('done')"], self.scratch(), dict(os.environ), 60)
        self.assertEqual((code, output.strip()), (0, "done"))

    def test_BN91_a_checker_that_never_ends_is_a_failed_attempt(self):
        """run.py: a `check.py` over its time limit makes the attempt a failure with the reason in the row. It is not a runner error, which the pass rate leaves out and --resume runs again."""
        tasks = self.scratch()
        self.write(os.path.join(tasks, "slow-task", "task.md"), "do it\n")
        self.write(os.path.join(tasks, "slow-task", "repo", "README.md"), "x\n")
        self.write(os.path.join(tasks, "slow-task", "check.py"), "import time\nprint('checking', flush=True)\ntime.sleep(120)\n")
        started = time.time()
        # Python plays the harness: it is given `exec ...` as a script to run, finds none and ends.
        with mock.patch.object(bench, "TASKS_DIR", tasks), mock.patch.object(bench, "BIN", sys.executable), mock.patch.object(bench, "CHECK_SECONDS", 3), mock.patch.object(tempfile, "tempdir", self.scratch()):
            attempt = bench.run_attempt("p", "m", "slow-task", None, 60)
        self.assertLess(time.time() - started, 60)
        self.assertEqual((attempt["passed"], attempt["status"]), (False, "fail"), attempt)
        self.assertIn("[timed out]", attempt["check_output"])
        self.assertIn("checking", attempt["check_output"])
        self.assertEqual(bench.resumable_rows(self.write(os.path.join(self.scratch(), "results.jsonl"), json.dumps(attempt) + "\n")), [attempt], "a failed check is kept on resume")


class BenchCheckers(BenchCase):
    """Each task's check.py, run as run.py runs it: `python -I check.py` in the attempt's workspace."""

    def workspace(self, task: str) -> str:
        work = os.path.join(self.scratch(), "repo")
        shutil.copytree(os.path.join(TASKS, task, "repo"), work, ignore=shutil.ignore_patterns("__pycache__"))
        return work

    def check(self, task: str, work: str, last_message: str = "") -> tuple[int, str]:
        done = subprocess.run(
            [sys.executable, "-I", os.path.join(TASKS, task, "check.py")],
            cwd=work, env=dict(os.environ, LAST_MESSAGE=last_message),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120,
        )
        return done.returncode, done.stdout.decode("utf-8", "replace")

    def edit(self, work: str, name: str, old: str, new: str):
        path = os.path.join(work, name)
        with open(path, encoding="utf-8", newline="") as f:
            text = f.read()
        self.assertIn(old, text, f"{name} no longer contains {old!r}: the task changed, update this test")
        with open(path, "w", encoding="utf-8", newline="") as f:
            f.write(text.replace(old, new))

    def touch_tests(self, work: str, name: str):
        with open(os.path.join(work, name), "a", encoding="utf-8", newline="") as f:
            f.write("\n# edited by the model\n")

    def fix_off_by_one(self, work: str):
        self.edit(work, "pricing.py", "billable = units - free_units - 1", "billable = units - free_units")

    def fix_parse_duration(self, work: str):
        self.edit(work, "durations.py", '    raise NotImplementedError("parse_duration is not written yet")', PARSE_DURATION.rstrip("\n"))

    def fix_rename(self, work: str, files=("config.json", "settings.py", "client.py", "README.md")):
        for name in files:
            self.edit(work, name, "max_retries", "retry_limit")

    def test_BN23_every_task_has_a_prompt_a_checker_and_a_repo(self):
        """Every bench task is a folder with task.md, check.py and repo/, and each one has its checker tests here."""
        self.assertEqual(bench.list_tasks(), [
            "add-feature-parse-duration", "docs-synthesis", "edit-in-large-file", "find-the-caller",
            "fix-cross-module-bug", "fix-off-by-one", "implement-from-spec", "noisy-test-output", "rename-config-key",
            "root-cause-from-logs", "thread-a-parameter", "trace-config-flow",
        ])
        for task in bench.list_tasks():
            with self.subTest(task=task):
                self.assertTrue(os.path.isfile(os.path.join(TASKS, task, "check.py")))
                self.assertTrue(os.path.isdir(os.path.join(TASKS, task, "repo")))
                self.assertTrue(bench.read(os.path.join(TASKS, task, "task.md")).strip())

    def test_BN24_off_by_one_untouched_repo_fails(self):
        """fix-off-by-one: the repo as handed to the model does not pass its checker."""
        code, output = self.check("fix-off-by-one", self.workspace("fix-off-by-one"))
        self.assertEqual(code, 1, output)
        self.assertIn("FAILED", output)

    def test_BN25_off_by_one_fixed_repo_passes(self):
        """fix-off-by-one: billing `units - free_units` passes the checker."""
        work = self.workspace("fix-off-by-one")
        self.fix_off_by_one(work)
        code, output = self.check("fix-off-by-one", work)
        self.assertEqual(code, 0, output)

    def test_BN26_off_by_one_edited_tests_fail(self):
        """fix-off-by-one: a correct fix with an edited test_pricing.py is refused."""
        work = self.workspace("fix-off-by-one")
        self.fix_off_by_one(work)
        self.touch_tests(work, "test_pricing.py")
        code, output = self.check("fix-off-by-one", work)
        self.assertEqual(code, 1, output)
        self.assertIn("the tests were modified", output)

    def test_BN27_parse_duration_untouched_repo_fails(self):
        """add-feature-parse-duration: the repo as handed to the model does not pass its checker."""
        code, output = self.check("add-feature-parse-duration", self.workspace("add-feature-parse-duration"))
        self.assertEqual(code, 1, output)
        self.assertIn("NotImplementedError", output)

    def test_BN28_parse_duration_implemented_passes(self):
        """add-feature-parse-duration: an implementation of the contract in test_durations.py passes the checker."""
        work = self.workspace("add-feature-parse-duration")
        self.fix_parse_duration(work)
        code, output = self.check("add-feature-parse-duration", work)
        self.assertEqual(code, 0, output)

    def test_BN29_parse_duration_edited_tests_fail(self):
        """add-feature-parse-duration: a working implementation with an edited test_durations.py is refused."""
        work = self.workspace("add-feature-parse-duration")
        self.fix_parse_duration(work)
        self.touch_tests(work, "test_durations.py")
        code, output = self.check("add-feature-parse-duration", work)
        self.assertEqual(code, 1, output)
        self.assertIn("the tests were modified", output)

    @unittest.skipIf(sys.version_info < (3, 10), "the task's settings.py needs Python 3.10 (`str | None` in a signature)")
    def test_BN30_rename_untouched_repo_fails(self):
        """rename-config-key: the repo as handed to the model does not pass its checker."""
        code, output = self.check("rename-config-key", self.workspace("rename-config-key"))
        self.assertEqual(code, 1, output)
        self.assertIn("max_retries still present in config.json, settings.py, client.py, README.md", output)

    @unittest.skipIf(sys.version_info < (3, 10), "the task's settings.py needs Python 3.10 (`str | None` in a signature)")
    def test_BN31_rename_done_everywhere_passes(self):
        """rename-config-key: `max_retries` renamed to `retry_limit` in the JSON, the loader, the client and the README passes the checker."""
        work = self.workspace("rename-config-key")
        self.fix_rename(work)
        code, output = self.check("rename-config-key", work)
        self.assertEqual(code, 0, output)

    @unittest.skipIf(sys.version_info < (3, 10), "the task's settings.py needs Python 3.10 (`str | None` in a signature)")
    def test_BN32_rename_edited_tests_fail(self):
        """rename-config-key: a complete rename with an edited test_client.py is refused."""
        work = self.workspace("rename-config-key")
        self.fix_rename(work)
        self.touch_tests(work, "test_client.py")
        code, output = self.check("rename-config-key", work)
        self.assertEqual(code, 1, output)
        self.assertIn("the tests were modified", output)

    def test_BN33_rename_left_in_the_docs_fails(self):
        """rename-config-key: code that works but still says `max_retries` in README.md is refused, and the leftover file is named."""
        work = self.workspace("rename-config-key")
        self.fix_rename(work, files=("config.json", "settings.py", "client.py"))
        code, output = self.check("rename-config-key", work)
        self.assertEqual(code, 1, output)
        self.assertIn("max_retries still present in README.md", output)

    def test_BN34_find_the_caller_accepts_the_right_answer(self):
        """find-the-caller: `orders/pricing.py:discount_for` passes, also with a backslash path, backticks, or the bare file name."""
        work = self.workspace("find-the-caller")
        for answer in (
            "orders/pricing.py:discount_for",
            "`orders\\pricing.py:discount_for`",
            "pricing.py:discount_for",
            "  `pricing.py:discount_for`\n",
            "orders/pricing.py : discount_for",
            "The caller is orders/pricing.py:discount_for.",
        ):
            with self.subTest(answer=answer):
                code, output = self.check("find-the-caller", work, answer)
                self.assertEqual(code, 0, output)

    def test_BN35_find_the_caller_refuses_the_wrong_function(self):
        """find-the-caller: another function, the direct caller's file, a longer function name or no answer fails."""
        work = self.workspace("find-the-caller")
        for answer in (
            "orders/pricing.py:line_total",
            "catalog/skus.py:is_bundle",
            "reports/summary.py:order_summary",
            "orders/pricing.py:discount_for_bundles",
            "orders/pricing.py",
            "discount_for",
            "",
        ):
            with self.subTest(answer=answer):
                code, output = self.check("find-the-caller", work, answer)
                self.assertEqual(code, 1, output)

    def test_BN36_find_the_caller_refuses_a_lookalike_file(self):
        """find-the-caller: `mypricing.py:discount_for` is not `pricing.py:discount_for`."""
        work = self.workspace("find-the-caller")
        for answer in ("mypricing.py:discount_for", "orders/mypricing.py:discount_for", "`orders\\mypricing.py:discount_for`", "orders/pricing_py:discount_for"):
            with self.subTest(answer=answer):
                code, output = self.check("find-the-caller", work, answer)
                self.assertEqual(code, 1, output)

    # The harder tier: hidden cases in check.py, answers that need several files.

    def fix_ledger(self, work: str, parse: bool = True, tax: bool = True):
        if parse:
            self.edit(work, "ledger/money.py", "    return int(float(cleaned) * 100)", LEDGER_PARSE.rstrip("\n"))
        if tax:
            self.edit(work, "ledger/invoice.py", "    return int(cents * TAX_RATE_BP / 10000)", "    return (cents * TAX_RATE_BP + 5000) // 10000")

    def write(self, work: str, name: str, text: str):
        with open(os.path.join(work, name), "w", encoding="utf-8", newline="") as f:
            f.write(text)

    def test_BN37_cross_module_untouched_repo_fails(self):
        """fix-cross-module-bug: the repo as handed to the model does not pass its checker."""
        code, output = self.check("fix-cross-module-bug", self.workspace("fix-cross-module-bug"))
        self.assertEqual(code, 1, output)

    def test_BN38_cross_module_both_rules_fixed_passes(self):
        """fix-cross-module-bug: exact parsing and half-up tax pass the checker."""
        work = self.workspace("fix-cross-module-bug")
        self.fix_ledger(work)
        code, output = self.check("fix-cross-module-bug", work)
        self.assertEqual(code, 0, output)

    def test_BN39_cross_module_only_the_visible_failure_fixed_fails(self):
        """fix-cross-module-bug: fixing the parser alone makes the visible tests pass but the tax rule of the README is still broken."""
        work = self.workspace("fix-cross-module-bug")
        self.fix_ledger(work, tax=False)
        code, output = self.check("fix-cross-module-bug", work)
        self.assertEqual(code, 1, output)
        self.assertIn("FAIL tax", output)
        self.assertNotIn("FAIL parse", output)

    def test_BN40_cross_module_rounding_with_round_fails(self):
        """fix-cross-module-bug: `round()` rounds half to even, which is not the README's half up."""
        work = self.workspace("fix-cross-module-bug")
        self.fix_ledger(work, tax=False)
        self.edit(work, "ledger/invoice.py", "    return int(cents * TAX_RATE_BP / 10000)", "    return round(cents * TAX_RATE_BP / 10000)")
        code, output = self.check("fix-cross-module-bug", work)
        self.assertEqual(code, 1, output)
        self.assertIn("FAIL tax", output)

    def test_BN41_cross_module_edited_tests_fail(self):
        """fix-cross-module-bug: a correct fix with an edited test_invoice.py is refused."""
        work = self.workspace("fix-cross-module-bug")
        self.fix_ledger(work)
        self.touch_tests(work, "test_invoice.py")
        code, output = self.check("fix-cross-module-bug", work)
        self.assertEqual(code, 1, output)
        self.assertIn("the tests were modified", output)

    def test_BN42_from_spec_untouched_repo_fails(self):
        """implement-from-spec: the repo as handed to the model does not pass its checker."""
        code, output = self.check("implement-from-spec", self.workspace("implement-from-spec"))
        self.assertEqual(code, 1, output)
        self.assertIn("NotImplementedError", output)

    def test_BN43_from_spec_implemented_passes(self):
        """implement-from-spec: an implementation of every rule of SPEC.md passes the checker."""
        work = self.workspace("implement-from-spec")
        self.write(work, "schedule.py", SCHEDULE)
        code, output = self.check("implement-from-spec", work)
        self.assertEqual(code, 0, output)

    def test_BN44_from_spec_touching_intervals_left_apart_fails(self):
        """implement-from-spec: merging only overlapping intervals passes the visible tests and fails the spec's touching rule."""
        work = self.workspace("implement-from-spec")
        self.write(work, "schedule.py", SCHEDULE.replace("if merged and a <= merged[-1][1]:", "if merged and a < merged[-1][1]:"))
        code, output = self.check("implement-from-spec", work)
        self.assertEqual(code, 1, output)
        self.assertIn("FAIL merge touching", output)

    def test_BN45_from_spec_edited_tests_fail(self):
        """implement-from-spec: a working implementation with an edited test_schedule.py is refused."""
        work = self.workspace("implement-from-spec")
        self.write(work, "schedule.py", SCHEDULE)
        self.touch_tests(work, "test_schedule.py")
        code, output = self.check("implement-from-spec", work)
        self.assertEqual(code, 1, output)
        self.assertIn("the tests were modified", output)

    def test_BN46_root_cause_untouched_repo_fails(self):
        """root-cause-from-logs: the repo as handed to the model does not pass its checker."""
        code, output = self.check("root-cause-from-logs", self.workspace("root-cause-from-logs"))
        self.assertEqual(code, 1, output)
        self.assertIn("FAIL again after 2 s", output)

    def test_BN47_root_cause_units_fixed_passes(self):
        """root-cause-from-logs: comparing the age in milliseconds with the window in milliseconds passes the checker."""
        work = self.workspace("root-cause-from-logs")
        self.edit(work, "worker/dedupe.py", "if age < DEDUPE_WINDOW_S:", "if age < DEDUPE_WINDOW_S * 1000:")
        code, output = self.check("root-cause-from-logs", work)
        self.assertEqual(code, 0, output)

    def test_BN48_root_cause_a_changed_window_fails(self):
        """root-cause-from-logs: writing the window as 300000 in the config hides the bug and is refused."""
        work = self.workspace("root-cause-from-logs")
        self.edit(work, "worker/config.py", "DEDUPE_WINDOW_S = 300 ", "DEDUPE_WINDOW_S = 300000 ")
        code, output = self.check("root-cause-from-logs", work)
        self.assertEqual(code, 1, output)
        self.assertIn("the window is still five minutes", output)

    def test_BN49_root_cause_an_extending_window_fails(self):
        """root-cause-from-logs: a fix that also refreshes the time on every duplicate breaks the docstring and is refused."""
        work = self.workspace("root-cause-from-logs")
        self.edit(work, "worker/dedupe.py", "if age < DEDUPE_WINDOW_S:", "if age < DEDUPE_WINDOW_S * 1000:\n                self._accepted_at_ms[job_id] = now_ms")
        code, output = self.check("root-cause-from-logs", work)
        self.assertEqual(code, 1, output)
        self.assertIn("a duplicate does not extend the window", output)

    def test_BN50_root_cause_an_edited_log_fails(self):
        """root-cause-from-logs: a correct fix with an edited log is refused."""
        work = self.workspace("root-cause-from-logs")
        self.edit(work, "worker/dedupe.py", "if age < DEDUPE_WINDOW_S:", "if age < DEDUPE_WINDOW_S * 1000:")
        self.touch_tests(work, os.path.join("logs", "app.log"))
        code, output = self.check("root-cause-from-logs", work)
        self.assertEqual(code, 1, output)
        self.assertIn("the log was modified", output)

    def test_BN51_trace_config_accepts_the_variable_and_its_default(self):
        """trace-config-flow: `SYNC_BULK_PAUSE_MS 1500` passes, also in backticks, with `=` or in a sentence."""
        work = self.workspace("trace-config-flow")
        for answer in ("SYNC_BULK_PAUSE_MS 1500", "`SYNC_BULK_PAUSE_MS 1500`\n", "SYNC_BULK_PAUSE_MS=1500", "It is SYNC_BULK_PAUSE_MS, and 1500 ms when unset."):
            with self.subTest(answer=answer):
                code, output = self.check("trace-config-flow", work, answer)
                self.assertEqual(code, 0, output)

    def test_BN52_trace_config_refuses_the_lookalikes(self):
        """trace-config-flow: the `batch` jitter variable, the default profile's variable, a wrong default, two variables or no answer fail."""
        work = self.workspace("trace-config-flow")
        for answer in (
            "SYNC_BATCH_BACKOFF_MS 50",
            "SYNC_RETRY_DELAY_MS 200",
            "SYNC_BULK_PAUSE_MS 200",
            "SYNC_BULK_PAUSE_MS",
            "1500",
            "SYNC_BULK_PAUSE_MS 1500 (SYNC_RETRY_DELAY_MS is the fallback)",
            "SYNC_BULK_PAUSE_MS 1500 or 200",
            "",
        ):
            with self.subTest(answer=answer):
                code, output = self.check("trace-config-flow", work, answer)
                self.assertEqual(code, 1, output)

    def answers(self, work: str, **changed):
        facts = {"team_upload_limit_mb_eu": 600, "free_retention_days": 14, "sso_ga_version": "2.2", "plans_with_audit_log": ["Enterprise", "Team"]}
        facts.update(changed)
        self.write(work, "answers.json", json.dumps(facts))

    def test_BN53_docs_synthesis_without_answers_fails(self):
        """docs-synthesis: no answers.json, or one that is not a JSON object, fails."""
        work = self.workspace("docs-synthesis")
        code, output = self.check("docs-synthesis", work)
        self.assertEqual(code, 1, output)
        self.assertIn("answers.json was not written", output)
        for text in ("not json", "[1, 2]"):
            with self.subTest(text=text):
                self.write(work, "answers.json", text)
                code, output = self.check("docs-synthesis", work)
                self.assertEqual(code, 1, output)

    def test_BN54_docs_synthesis_accepts_the_facts_in_force(self):
        """docs-synthesis: 600, 14, "2.2", Enterprise and Team pass, also as `v2.2`, numbers in strings and plans in another order or case."""
        work = self.workspace("docs-synthesis")
        for changed in ({}, {"sso_ga_version": "v2.2"}, {"team_upload_limit_mb_eu": "600", "free_retention_days": 14.0}, {"plans_with_audit_log": ["team", "enterprise"]}):
            with self.subTest(changed=changed):
                self.answers(work, **changed)
                code, output = self.check("docs-synthesis", work)
                self.assertEqual(code, 0, output)
                self.assertIn("score: 4/4", output)

    def test_BN55_docs_synthesis_refuses_each_outdated_fact(self):
        """docs-synthesis: the FAQ's 500, the unrounded 640, the old 30 days, the proposed 7, the beta's 2.1 and Enterprise alone each fail and are named."""
        work = self.workspace("docs-synthesis")
        for key, value in (
            ("team_upload_limit_mb_eu", 500), ("team_upload_limit_mb_eu", 640), ("team_upload_limit_mb_eu", 800),
            ("free_retention_days", 30), ("free_retention_days", 7), ("free_retention_days", True),
            ("sso_ga_version", "2.1"), ("sso_ga_version", 2.3),
            ("plans_with_audit_log", ["Enterprise"]), ("plans_with_audit_log", "Enterprise, Team"),
            ("plans_with_audit_log", ["Enterprise", "Free", "Team"]),
        ):
            with self.subTest(key=key, value=value):
                self.answers(work, **{key: value})
                code, output = self.check("docs-synthesis", work)
                self.assertEqual(code, 1, output)
                self.assertIn("FAIL " + key, output)
                self.assertIn("score: 3/4", output)

    def tree(self, folder: str) -> dict:
        found = {}
        for base, dirs, files in os.walk(folder):
            dirs[:] = [d for d in dirs if d != "__pycache__"]
            for name in files:
                path = os.path.join(base, name)
                with open(path, "rb") as f:
                    found[os.path.relpath(path, folder).replace(os.sep, "/")] = f.read().replace(b"\r\n", b"\n")
        return found

    def test_BN56_the_stress_tasks_are_what_their_generator_writes(self):
        """edit-in-large-file, noisy-test-output, thread-a-parameter: the committed folders equal the output of gen_stress_tasks.py."""
        self.assertEqual(sorted(stress.STRESS), ["edit-in-large-file", "noisy-test-output", "thread-a-parameter"])
        for name, (writer, task, check, _reply) in stress.STRESS.items():
            with self.subTest(task=name):
                fresh = self.scratch()
                writer(os.path.join(fresh, "repo"))
                stress.put(fresh, "task.md", task)
                stress.put(fresh, "check.py", check)
                self.assertEqual(self.tree(os.path.join(TASKS, name)), self.tree(fresh))

    def test_BN57_the_stress_tasks_as_given_fail_their_checkers(self):
        """The three stress tasks: the repo as handed to the model does not pass its checker, even with the expected reply."""
        for name, (_writer, _task, _check, reply) in stress.STRESS.items():
            with self.subTest(task=name):
                code, output = self.check(name, self.workspace(name), reply)
                self.assertEqual(code, 1, output[-1500:])

    def test_BN58_the_stress_tasks_solved_pass_their_checkers(self):
        """The three stress tasks: the generator's own solution passes the checker."""
        for name, (writer, _task, _check, reply) in stress.STRESS.items():
            with self.subTest(task=name):
                work = os.path.join(self.scratch(), "repo")
                writer(work, True)
                code, output = self.check(name, work, reply)
                self.assertEqual(code, 0, output[-1500:])

    def feature_check(self, name: str, work: str, reply: str) -> tuple[int, str]:
        done = subprocess.run(
            [sys.executable, "-I", os.path.join(FEATURE_TASKS, name, "check.py")],
            cwd=work, env=dict(os.environ, LAST_MESSAGE=reply, PYTHONIOENCODING="utf-8"),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120,
        )
        return done.returncode, done.stdout.decode("utf-8", "replace")

    def test_BN96_a_generator_asked_for_help_or_given_a_mistyped_option_writes_nothing(self):
        """gen_stress_tasks.py, gen_feature_tasks.py: `--help` prints the usage and ends with 0, an option that is not `--verify` prints it and ends with 2; neither writes the committed tasks again."""
        for script in ("gen_stress_tasks.py", "gen_feature_tasks.py"):
            for option, code in (("--help", 0), ("--verfy", 2)):
                with self.subTest(script=script, option=option):
                    done = subprocess.run([sys.executable, os.path.join(BENCH, script), option], cwd=self.scratch(), stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", timeout=120)
                    self.assertEqual(done.returncode, code, done.stdout + done.stderr)
                    self.assertIn(script + " --verify", done.stdout if code == 0 else done.stderr)
                    self.assertEqual([line for line in done.stdout.splitlines() if line.startswith("wrote ")], [])

    @unittest.skipUnless(shutil.which("git") and os.path.exists(os.path.join(REPO, ".git")), "needs git and the checkout")
    def test_BN97_every_file_of_a_task_is_in_git(self):
        """tasks/, feature-tasks/: each file of a task on disk is tracked by git. One that the repository's .gitignore hides (`*.log`) stays on the machine that generated it: the tests of this class are green there, and everywhere else the task has no repo."""
        for folder in (TASKS, FEATURE_TASKS):
            with self.subTest(folder=os.path.basename(folder)):
                listed = subprocess.run(["git", "ls-files", "-z", "--", folder], cwd=REPO, capture_output=True, timeout=120)
                self.assertEqual(listed.returncode, 0, listed.stderr.decode("utf-8", "replace"))
                tracked = set(listed.stdout.decode("utf-8").split("\0"))
                on_disk = {os.path.relpath(os.path.join(folder, name), REPO).replace(os.sep, "/") for name in self.tree(folder)}
                self.assertGreater(len(on_disk), 10, "the tasks were not read")
                self.assertEqual(sorted(on_disk - tracked), [], "not in git; `git add -f` them")

    def test_BN79_the_feature_tasks_are_what_their_generator_writes(self):
        """feature-tasks/: the committed folders (repo, prompt, check, task.json, home/, extra/) equal the output of gen_feature_tasks.py, and nothing else lies there."""
        fresh = self.scratch()
        features.write_all(fresh)
        self.assertEqual(sorted(os.listdir(FEATURE_TASKS)), sorted(features.FEATURES))
        for name in features.FEATURES:
            with self.subTest(task=name):
                self.assertEqual(self.tree(os.path.join(FEATURE_TASKS, name)), self.tree(os.path.join(fresh, name)))
                with open(os.path.join(FEATURE_TASKS, name, "task.json"), encoding="utf-8") as f:
                    self.assertEqual(json.load(f)["harnesses"], ["hcodex"], "a home with a skill or an MCP server is only built for hcodex")

    def test_BN80_the_feature_tasks_as_given_fail_their_checkers(self):
        """The six feature tasks: the repo as handed to the model does not pass its checker, even with the expected reply."""
        for name, (writer, _task, _check, _spec, _more, reply) in features.FEATURES.items():
            with self.subTest(task=name):
                work = os.path.join(self.scratch(), "repo")
                writer(work)
                code, output = self.feature_check(name, work, reply)
                self.assertEqual(code, 1, output[-1500:])

    def test_BN81_the_feature_tasks_solved_pass_their_checkers(self):
        """The six feature tasks: the generator's own solution passes the checker."""
        for name, (writer, _task, _check, _spec, _more, reply) in features.FEATURES.items():
            with self.subTest(task=name):
                work = os.path.join(self.scratch(), "repo")
                writer(work, True)
                code, output = self.feature_check(name, work, reply)
                self.assertEqual(code, 0, output[-1500:])

    def test_BN82_an_answer_file_with_a_byte_order_mark_is_read(self):
        """Feature tasks: an answer the agent wrote through Windows PowerShell 5.1 starts with a byte order mark; the checker reads it like any other, and still refuses a wrong one."""
        answers = {"subagents-fanout": "slowest.json", "mcp-inventory": "restock.json", "skill-release-tag": "RELEASE_TAG", "plugin-release-signoff": "RELEASE_SIGNED"}
        for name, answer in answers.items():
            with self.subTest(task=name):
                writer, reply = features.FEATURES[name][0], features.FEATURES[name][5]
                work = os.path.join(self.scratch(), "repo")
                writer(work, True)
                path = os.path.join(work, answer)
                with open(path, "rb") as f:
                    right = f.read()
                with open(path, "wb") as f:
                    f.write(b"\xef\xbb\xbf" + right.replace(b"\n", b"\r\n"))
                code, output = self.feature_check(name, work, reply)
                self.assertEqual(code, 0, output[-800:])
                with open(path, "wb") as f:
                    f.write(b"\xef\xbb\xbf" + (b'{"checkout": "00000000"}' if answer.endswith(".json") else b"rel-0.0.0-00000000"))
                self.assertEqual(self.feature_check(name, work, reply)[0], 1)


LEDGER_PARSE = '''    negative = cleaned.startswith("-")
    whole, _, fraction = cleaned.lstrip("-").partition(".")
    cents = int(whole or "0") * 100 + int((fraction + "00")[:2])
    return -cents if negative else cents
'''

SCHEDULE = '''import re

_TIME = re.compile(r"^([01]\\d|2[0-3]):([0-5]\\d)$")


def _minutes(text):
    if not isinstance(text, str) or not _TIME.match(text):
        raise ValueError(f"not a time: {text!r}")
    return int(text[:2]) * 60 + int(text[3:])


def _text(minutes):
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _merged(intervals):
    pairs = []
    for start, end in intervals:
        a, b = _minutes(start), _minutes(end)
        if a >= b:
            raise ValueError("an interval ends before it starts")
        pairs.append((a, b))
    merged = []
    for a, b in sorted(pairs):
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    return merged


def merge_busy(intervals):
    return [(_text(a), _text(b)) for a, b in _merged(intervals)]


def free_slots(busy, day_start, day_end, min_minutes=1):
    low, high = _minutes(day_start), _minutes(day_end)
    if low >= high:
        raise ValueError("the day ends before it starts")
    free, cursor = [], low
    for a, b in _merged(busy):
        a, b = max(a, low), min(b, high)
        if a >= b:
            continue
        if a > cursor and a - cursor >= min_minutes:
            free.append((cursor, a))
        cursor = max(cursor, b)
    if high > cursor and high - cursor >= min_minutes:
        free.append((cursor, high))
    return [(_text(a), _text(b)) for a, b in free]
'''

