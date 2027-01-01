"""BN: the parts of the bench that hold the owner's real key, and how they read the wire.

`wire.py` stands between a harness and its provider, `probe.py` asks an endpoint which models it
serves, `cross.py` prepares each harness it compares. A fake provider on 127.0.0.1 plays the
endpoint; no harness is started and no real key is involved.
"""

from __future__ import annotations

import contextlib
import http.client
import io
import json
import os
import stat
import sys
import tempfile
import threading
import time
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from harness_lib import PROCESS_GLOBALS, WINDOWS
from test_bench_unit import BENCH, BenchCase, load, row

sys.path.insert(0, BENCH)  # cross.py imports wire.py by name
wire = load("hcodex_bench_wire", "wire.py")
probe = load("hcodex_bench_probe", "probe.py")
cross = load("hcodex_bench_cross", "cross.py")
ux = load("hcodex_bench_ux", "ux.py")

REAL_KEY = "real-key-for-the-provider"
RESPONSES_STREAM = (
    'event: response.output_item.done\ndata: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"c1"}}\n\n'
    'data: {"type":"response.completed","response":{"usage":{"input_tokens":900,"input_tokens_details":{"cached_tokens":600},'
    '"output_tokens":40,"output_tokens_details":{"reasoning_tokens":7}}}}\n\ndata: [DONE]\n\n'
)
CHAT_STREAM = (
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"bash"}}]}}]}\n\n'
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]}}]}\n\n'
    'data: {"choices":[],"usage":{"prompt_tokens":900,"prompt_tokens_details":{"cached_tokens":600},"completion_tokens":40}}\n\n'
)
ANTHROPIC_STREAM = (
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":200,"cache_read_input_tokens":600,"cache_creation_input_tokens":100}}}\n\n'
    'data: {"type":"content_block_start","content_block":{"type":"tool_use","id":"t1","name":"Bash"}}\n\n'
    'data: {"type":"message_delta","usage":{"output_tokens":40}}\n\n'
)


class Upstream:
    """A provider that remembers what reached it. `answers` maps a path to (status, body)."""

    def __init__(self, answers: dict[str, tuple[int, str]]):
        self.seen: list[types.SimpleNamespace] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args) -> None:
                pass

            def answer(self) -> None:
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                outer.seen.append(types.SimpleNamespace(path=self.path, headers={k.lower(): v for k, v in self.headers.items()}, body=body))
                status, text = answers.get(self.path, (404, "no such path"))
                data = text.encode()
                self.send_response(status)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = answer

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


class BenchWire(BenchCase):
    def upstream(self, answers: dict[str, tuple[int, str]]) -> Upstream:
        server = Upstream(answers)
        self.addCleanup(server.close)
        return server

    def recorder(self, server: Upstream):
        recorder = wire.Recorder(server.url + "/api", REAL_KEY)
        self.addCleanup(recorder.close)
        return recorder

    def send(self, port: int, path: str, body: bytes | None, headers: dict[str, str]) -> tuple[int, str]:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        self.addCleanup(connection.close)
        connection.request("POST" if body is not None else "GET", path, body=body, headers=headers)
        response = connection.getresponse()
        return response.status, response.read().decode()

    def test_BN63_the_recorder_swaps_the_key_and_records_none(self):
        """wire.py: the harness sends a placeholder, the provider gets the real key in the header that protocol uses, and neither key nor any header is in what is recorded or kept on disk."""
        server = self.upstream({"/api/v1/responses": (200, RESPONSES_STREAM), "/api/v1/messages": (200, ANTHROPIC_STREAM)})
        recorder = self.recorder(server)
        recorder.dump_dir, recorder.dump_all = self.scratch(), True
        body = json.dumps({"model": "m", "input": [], "tools": [{"type": "function", "name": "shell"}]}).encode()
        status, text = self.send(recorder.port, "/a/one/v1/responses", body, {"Authorization": "Bearer bench-placeholder", "X-Session": "abc"})
        self.assertEqual((status, text), (200, RESPONSES_STREAM))
        self.send(recorder.port, "/a/one/v1/messages", body, {"x-api-key": "bench-placeholder"})
        first, second = server.seen
        self.assertEqual((first.path, first.headers["authorization"], first.body), ("/api/v1/responses", f"Bearer {REAL_KEY}", body))
        self.assertEqual(first.headers["x-session"], "abc", "the harness's own headers go through")
        self.assertNotIn("x-api-key", first.headers)
        self.assertEqual(second.headers["x-api-key"], REAL_KEY)
        self.assertNotIn("authorization", second.headers)
        rows = recorder.take("one")
        self.assertEqual([r["path"] for r in rows], ["/v1/responses", "/v1/messages"])
        self.assertEqual(recorder.take("one"), [], "an attempt's rows are handed over once")
        kept = [json.dumps(rows)]
        for name in os.listdir(recorder.dump_dir):
            with open(os.path.join(recorder.dump_dir, name), encoding="utf-8") as f:
                kept.append(f.read())
        self.assertGreater(len(kept), 4, "requests and responses were kept")
        for text in kept:
            for private in (REAL_KEY, "bench-placeholder", "X-Session"):
                self.assertNotIn(private, text)

    def test_BN73_an_attempt_ends_after_its_last_answer_is_recorded(self):
        """wire.py: a harness can stop as soon as it has its answer; the row of that answer is waited for, and a request that never ends is not waited for forever."""
        recorder = self.recorder(self.upstream({"/api/v1/responses": (200, RESPONSES_STREAM)}))
        parse = wire.read_response
        slow = threading.Event()

        def read_slowly(raw):
            slow.wait(1.0)
            return parse(raw)

        with mock.patch.object(wire, "read_response", read_slowly):
            self.send(recorder.port, "/a/x/v1/responses", b'{"model":"m"}', {})
            self.assertEqual(recorder.take("x", wait=0.01), [], "still being read")
            self.assertEqual([r["input"] for r in recorder.take("x")], [900])

    def test_BN74_rows_are_in_the_order_of_the_requests(self):
        """wire.py: a request written down after the next one still comes first: the fixed cost of a harness is read off its first request."""
        recorder = self.recorder(self.upstream({"/api/v1/responses": (200, RESPONSES_STREAM)}))
        parse, second_is_in = wire.read_response, threading.Event()
        calls = []

        def first_one_last(raw):
            calls.append(1)
            if len(calls) == 1:
                second_is_in.wait(5.0)
            return parse(raw)

        with mock.patch.object(wire, "read_response", first_one_last):
            self.send(recorder.port, "/a/x/v1/responses", b'{"model":"first"}', {})
            # The harness has its answer; the row is not written yet.
            deadline = time.monotonic() + 5
            while not calls and time.monotonic() < deadline:
                time.sleep(0.01)
            self.send(recorder.port, "/a/x/v1/responses", b'{"model":"second"}', {})
            while not recorder.rows.get("x") and time.monotonic() < deadline:
                time.sleep(0.01)
            second_is_in.set()
            self.assertEqual([r["model"] for r in recorder.take("x")], ["first", "second"])

    def test_BN64_a_refusal_is_data_and_other_addresses_are_refused(self):
        """wire.py: a provider's error reaches the harness as sent and is counted; an address without an attempt never reaches the provider; a dead provider is a 502."""
        server = self.upstream({"/api/v1/responses": (429, '{"error":"slow down"}')})
        recorder = self.recorder(server)
        self.assertEqual(self.send(recorder.port, "/v1/responses", b"{}", {})[0], 404)
        self.assertEqual(server.seen, [])
        body = json.dumps({"model": "m", "messages": []}).encode()
        self.assertEqual(self.send(recorder.port, "/a/x/v1/responses", body, {}), (429, '{"error":"slow down"}'))
        summary = wire.summarize(recorder.take("x"))
        self.assertEqual((summary["requests"], summary["http_errors"], summary["statuses"], summary["input_tokens"]), (1, 1, [429], 0))
        gone = wire.Recorder("http://127.0.0.1:9", REAL_KEY)
        self.addCleanup(gone.close)
        self.assertEqual(self.send(gone.port, "/a/x/v1/responses", body, {})[0], 502)
        self.assertEqual(wire.summarize(gone.take("x"))["http_errors"], 1)

    def test_BN65_the_three_protocols_count_alike(self):
        """wire.py: the same turn in Responses, chat completions and Anthropic form gives the same input, cached and output tokens and one tool call, streamed or not."""
        whole = {
            "responses": {"object": "response", "usage": {"input_tokens": 900, "input_tokens_details": {"cached_tokens": 600}, "output_tokens": 40}, "output": [{"type": "function_call", "call_id": "c1"}, {"type": "message"}]},
            "chat": {"choices": [{"message": {"tool_calls": [{"id": "c1"}]}}], "usage": {"prompt_tokens": 900, "prompt_tokens_details": {"cached_tokens": 600}, "completion_tokens": 40}},
            "anthropic": {"type": "message", "usage": {"input_tokens": 200, "cache_read_input_tokens": 600, "cache_creation_input_tokens": 100, "output_tokens": 40}, "content": [{"type": "tool_use", "id": "t1"}, {"type": "text"}]},
        }
        for name, body in [("responses", RESPONSES_STREAM), ("chat", CHAT_STREAM), ("anthropic", ANTHROPIC_STREAM)] + [(n, json.dumps(b)) for n, b in whole.items()]:
            with self.subTest(protocol=name, streamed=body.startswith(("event", "data"))):
                seen = wire.read_response(body.encode())
                self.assertEqual((seen["input"], seen["cached"], seen["output"], seen["tool_calls"], seen["usage_seen"]), (900, 600, 40, 1, True))
        for junk in (b"", b"<html>", b"[1]", b"data: {broken\n\n"):
            self.assertEqual(wire.read_response(junk), {"input": 0, "cached": 0, "cache_write": 0, "output": 0, "reasoning": 0, "tool_calls": 0, "called": [], "text": "", "usage_seen": False})

    def test_BN66_a_request_is_measured_in_any_protocol(self):
        """wire.py: system text, items and tool names are read from a request of each protocol; the first request that offers tools is the agent's, others are side questions."""
        responses = wire.read_request(json.dumps({"model": "m", "instructions": "12345", "input": [{"role": "developer", "content": [{"type": "input_text", "text": "678"}]}, {"role": "user", "content": "hi"}], "tools": [{"type": "function", "name": "shell"}, {"type": "web_search"}]}).encode())
        self.assertEqual((responses["system_chars"], responses["items"], responses["tool_names"]), (8, 2, ["shell", "web_search"]))
        chat = wire.read_request(json.dumps({"model": "m", "messages": [{"role": "system", "content": "1234"}], "tools": [{"type": "function", "function": {"name": "bash"}}]}).encode())
        self.assertEqual((chat["system_chars"], chat["tool_names"]), (4, ["bash"]))
        anthropic = wire.read_request(json.dumps({"model": "m", "system": [{"type": "text", "text": "12"}], "messages": []}).encode())
        self.assertEqual((anthropic["system_chars"], anthropic["tools"]), (2, 0))
        self.assertEqual((wire.read_request(b"not json"), wire.read_request(b"[]")), ({}, {}))
        common = {"method": "POST", "status": 200, "path": "/v1/responses"}
        summary = wire.summarize([
            {**common, "model": "m", "tools": 0, "request_bytes": 10, "input": 5},
            {**common, "model": "m", "tools": 3, "request_bytes": 99, "input": 50, "tool_names": ["shell"]},
            {**common, "model": "m", "tools": 3, "request_bytes": 120, "input": 70, "error": "BrokenPipeError"},
            {"method": "GET", "status": 200, "path": "/v1/models"},
        ])
        self.assertEqual((summary["requests"], summary["side_requests"], summary["first_request_bytes"], summary["first_tool_names"]), (3, 1, 99, ["shell"]))
        self.assertEqual((summary["input_tokens"], summary["peak_input_tokens"], summary["http_errors"]), (55, 50, 1), "a cut-off answer is an error, not usage")

    def probe_main(self, *args: str) -> tuple[int, str]:
        out = io.StringIO()
        with PROCESS_GLOBALS, mock.patch.object(sys, "argv", ["probe.py", *args]), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = probe.main()
        return code, out.getvalue()

    def test_BN67_the_probe_lists_usable_models_and_never_prints_the_key(self):
        """probe.py: only models that answer with the asked tool call are written, embeddings are not asked, a refusal is shown with its status, and the key appears in no output."""
        call = {"output": [{"type": "function_call", "name": "read_file", "arguments": '{"path":"README.md"}'}]}
        models = {"data": [{"id": "caller"}, {"id": "text-embedding-3"}, {"id": "skipped"}]}
        server = self.upstream({"/v1/models": (200, json.dumps(models)), "/v1/responses": (200, json.dumps(call))})
        folder = self.scratch()
        key_file = self.write(os.path.join(folder, "key"), REAL_KEY + "\n")
        out, results = os.path.join(folder, "models.txt"), os.path.join(folder, "results.json")
        code, text = self.probe_main("--base-url", server.url, "--key-file", key_file, "--provider", "nexus", "--skip", "skip", "--out", out, "--json", results)
        self.assertEqual(code, 0, text)
        with open(out, encoding="utf-8") as f:
            self.assertEqual(f.read(), "nexus:caller\n")
        self.assertTrue(all(seen.headers["authorization"] == f"Bearer {REAL_KEY}" for seen in server.seen))
        self.assertEqual([seen.path for seen in server.seen], ["/v1/models", "/v1/responses"])
        with open(results, encoding="utf-8") as f:
            text += f.read()
        self.assertNotIn(REAL_KEY, text)
        self.assertEqual(self.probe_main("--base-url", server.url, "--key-file", key_file, "--provider", "../x")[0], 2)
        refusing = self.upstream({"/v1/responses": (401, "bad key")})
        answer = probe.probe_twice(refusing.url + "/v1/", REAL_KEY, "m", 10)
        self.assertEqual((answer["result"], answer["first_try"], answer["detail"]), ("http-401", "http-401", "bad key"))
        for output, verdict in (([], "no-tool"), ([{"type": "message"}], "no-tool"), ([{"type": "function_call", "name": "other", "arguments": "README"}], "no-tool"), (call["output"], "tool")):
            self.assertEqual(probe.classify(output), verdict)

    def test_BN68_a_bench_home_keeps_its_key_to_the_owner(self):
        """probe.py --home: the real home is only read; the bench home gets the config, the provider entry once, and the key in its own credential file, both readable by the owner alone."""
        real, home = self.scratch(), os.path.join(self.scratch(), "bench-home")
        self.write(os.path.join(real, "config.toml"), 'model = "m"\n')
        self.write(os.path.join(real, "AGENTS.md"), "rules\n")
        key_file = self.write(os.path.join(self.scratch(), "key"), REAL_KEY + "\n")
        for _again in range(2):
            probe.make_home(home, real, "nexus", "https://proxy.example/", key_file, "C:\\bin\\hcodex.exe")
        with open(os.path.join(home, "config.toml"), encoding="utf-8") as f:
            config = f.read()
        self.assertEqual(config.count("[model_providers.nexus]"), 1)
        self.assertNotIn(REAL_KEY, config)
        if cross.tomllib:
            entry = cross.tomllib.loads(config)["model_providers"]["nexus"]
            self.assertEqual((entry["base_url"], entry["auth"]["command"], entry["auth"]["args"]), ("https://proxy.example/v1", "C:\\bin\\hcodex.exe", ["provider-credential", "nexus"]))
        token = os.path.join(home, "provider-credentials", "nexus.token")
        with open(token, encoding="utf-8") as f:
            self.assertEqual(f.read().strip(), REAL_KEY)
        if not WINDOWS:
            for path in (token, os.path.join(home, "config.toml")):
                self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600, path)
        with open(os.path.join(real, "config.toml"), encoding="utf-8") as f:
            self.assertEqual(f.read(), 'model = "m"\n')

    def test_BN69_a_compared_harness_gets_a_placeholder_and_a_clean_environment(self):
        """cross.py: no harness is given the owner's key or home, only a placeholder and the recorder's address; settings of the session that started the bench are dropped."""
        home, workspace, user_home = self.scratch(), self.scratch(), self.scratch()
        context = {"home": home, "workspace": workspace, "user_home": user_home, "base": "http://127.0.0.1:1/a/x", "model": "claude-m", "last": "last.txt", "prompt": "do it"}
        inherited = {"OPENAI_API_KEY": REAL_KEY, "ANTHROPIC_API_KEY": REAL_KEY, "CLAUDECODE": "1", "CODEX_HOME": "/real", "HCODEX_PROXY_API_KEY": REAL_KEY, "OLDPWD": "/repo", "PATH": "/bin"}
        with mock.patch.object(cross, "find", lambda *_names: "/bin/harness"), mock.patch.object(cross.shutil, "which", lambda name: f"/bin/{name}"), mock.patch.object(cross, "owner_skills_off", lambda: ""):
            for name, harness in cross.HARNESSES.items():
                with self.subTest(harness=name):
                    argv, extra, stdin, _kind = harness(context)
                    with mock.patch.object(cross, "os", types.SimpleNamespace(environ=inherited, path=os.path, sep=os.sep)):
                        env = cross.clean_env(extra, workspace, user_home)
                    self.assertEqual(stdin, "do it")
                    self.assertEqual((env["HOME"], env["USERPROFILE"], env["PWD"], env["PATH"]), (user_home, user_home, workspace, "/bin"))
                    self.assertNotIn("OLDPWD", env)
                    self.assertNotIn("CLAUDECODE", env)
                    self.assertNotIn(REAL_KEY, json.dumps([argv, env]))
                    written = ""
                    for folder, _dirs, files in os.walk(home):
                        for file in files:
                            with open(os.path.join(folder, file), encoding="utf-8") as f:
                                written += f.read()
                    self.assertIn("http://127.0.0.1:1/a/x", written + json.dumps(env))
                    self.assertIn(cross.PLACEHOLDER_KEY, written + json.dumps(env))
        self.assertIsNone(cross.claude({**context, "model": "gpt-m"}), "Claude Code runs Claude models only")

    def test_BN70_the_last_message_is_read_from_each_harness(self):
        """cross.py: the final answer comes from the `-o` file, the last `result` line, or the last text part, and is empty when there is none."""
        last = self.write(os.path.join(self.scratch(), "last.txt"), "xong rồi\n")
        self.assertEqual(cross.final_message("file", "noise", last), "xong rồi\n")
        self.assertEqual(cross.final_message("file", "noise", last + ".missing"), "")
        lines = 'warning: x\n{"type":"system"}\n{"type":"result","result":"done"}\n[1]\n'
        self.assertEqual(cross.final_message("claude-json", lines, ""), "done")
        self.assertEqual(cross.final_message("claude-json", '{"result":null}', ""), "")
        parts = '{"part":{"type":"text","text":"first"}}\n{"part":{"type":"tool"}}\nnoise\n{"part":{"type":"text","text":"second"}}\n[]\n'
        self.assertEqual((cross.final_message("opencode-json", parts, ""), cross.final_message("opencode-json", "", "")), ("second", ""))

    def test_BN71_the_comparison_counts_only_attempts_the_provider_answered(self):
        """cross.py: unanswered attempts are shown as `?` and stay out of the pass rate and the means; a harness the provider never answered says so."""
        wired = {"harness": "hcodex", "rep": 1, "requests": 4, "input_tokens": 2000, "cached_tokens": 500, "output_tokens": 100, "peak_input_tokens": 900, "first_request_bytes": 3000, "first_tools": 7, "wire_tool_calls": 3, "http_errors": 0, "usage_reported": 1}
        rows = [
            row("m", "t1", "pass", **wired),
            row("m", "t1", "fail", **{**wired, "rep": 2, "requests": 6}),
            row("m", "t2", "unavailable", **{**wired, "requests": 100}),
            row("m", "t1", "unavailable", **{**wired, "harness": "codex"}),
        ]
        text = cross.summary(rows)
        self.assertIn("| hcodex | 1/2 | 5.0 | 2.0k | 25% | 100 | 900 | 3.0kB | 7 | 3.0 | 10 | 0 |", text)
        self.assertIn("| codex | provider never answered (1 attempts) |", text)
        self.assertIn("| hcodex | ✓✗ | ? |", text)
        self.assertNotIn("| opencode |", text)

    def test_BN72_an_old_python_is_told_so(self):
        """cross.py: without `tomllib` (Python before 3.11) reading the provider stops with a sentence, not a traceback."""
        with mock.patch.object(cross, "tomllib", None), self.assertRaises(SystemExit) as stopped:
            cross.provider_endpoint("nexus")
        self.assertIn("3.11", str(stopped.exception))

    def capped_run(self, requests: dict[str, list[int]], statuses: dict[str, str], *argv: str, before: list[dict] = ()) -> tuple[list[tuple[str, str, int]], str]:
        """cross.py's main loop with the harness replaced: each attempt costs the next number of `requests[model]`."""
        folder = self.run_dir(list(before))
        started: list[tuple[str, str, int]] = []

        def attempt(recorder, harness, model, task, rep, timeout, keep):
            started.append((model, task, rep))
            cost = requests[model][min(len([a for a in started if a[0] == model]), len(requests[model])) - 1]
            status = statuses.get(model, "pass")
            return {"harness": harness, "model": model, "task": task, "rep": rep, "passed": status == "pass", "status": status, "seconds": 1.0, "requests": cost,
                    "input_tokens": 10, "cached_tokens": 0, "output_tokens": 1, "peak_input_tokens": 10, "first_request_bytes": 1, "first_tools": 1, "wire_tool_calls": 1,
                    "http_errors": cost if status == "unavailable" else 0, "usage_reported": 1}

        out = io.StringIO()
        with PROCESS_GLOBALS, mock.patch.object(cross, "run_attempt", attempt), mock.patch.object(cross, "provider_endpoint", lambda provider: ("http://127.0.0.1:1", "k")), \
                mock.patch.object(cross.wire, "Recorder", lambda base, token: types.SimpleNamespace(close=lambda: None)), \
                mock.patch.object(sys, "argv", ["cross.py", "--harnesses", "hcodex", "--pause", "0", "--resume", folder, *argv]), contextlib.redirect_stdout(out):
            self.assertEqual(cross.main(), 0)
        return started, out.getvalue()

    def test_BN75_a_request_cap_stops_a_model_after_every_task_had_a_turn(self):
        """cross.py `--max-requests`: no attempt starts once a model has used that many requests, every task runs once before any runs twice, and the other models go on."""
        tasks = "add-feature-parse-duration,find-the-caller"
        started, out = self.capped_run({"hungry": [40], "lean": [5]}, {}, "--models", "hungry,lean", "--tasks", tasks, "--repeat", "4", "--max-requests", "100")
        self.assertEqual(
            [(task, rep) for model, task, rep in started if model == "hungry"],
            [("add-feature-parse-duration", 0), ("find-the-caller", 0), ("add-feature-parse-duration", 1)],
        )
        self.assertEqual(len([a for a in started if a[0] == "lean"]), 8)
        self.assertIn("hungry: 120 requests", out)
        # Without the cap the order is the old one: a task's repeats follow each other.
        started, _ = self.capped_run({"hungry": [40]}, {}, "--models", "hungry", "--tasks", tasks, "--repeat", "2")
        self.assertEqual([(task, rep) for _, task, rep in started], [("add-feature-parse-duration", 0), ("add-feature-parse-duration", 1), ("find-the-caller", 0), ("find-the-caller", 1)])

    def test_BN76_a_resumed_run_counts_the_requests_it_already_made(self):
        """cross.py `--max-requests` with `--resume`: requests of the attempts already recorded count toward the cap."""
        earlier = [{"harness": "hcodex", "model": "hungry", "task": "find-the-caller", "rep": 0, "passed": True, "status": "pass", "seconds": 1.0, "requests": 95,
                    "input_tokens": 10, "cached_tokens": 0, "output_tokens": 1, "peak_input_tokens": 10, "first_request_bytes": 1, "first_tools": 1, "wire_tool_calls": 1, "http_errors": 0, "usage_reported": 1}]
        started, _ = self.capped_run({"hungry": [10]}, {}, "--models", "hungry", "--tasks", "add-feature-parse-duration,find-the-caller", "--repeat", "3", "--max-requests", "100", before=earlier)
        self.assertEqual([(task, rep) for _, task, rep in started], [("add-feature-parse-duration", 0)])

    def test_BN77_a_model_the_provider_does_not_answer_is_left_alone(self):
        """cross.py: after two attempts in a row that the provider never answered, that model is not asked again; a model that answers runs to the end."""
        started, out = self.capped_run({"down": [3], "up": [3]}, {"down": "unavailable"}, "--models", "down,up", "--tasks", "add-feature-parse-duration,find-the-caller", "--repeat", "3")
        self.assertEqual((len([a for a in started if a[0] == "down"]), len([a for a in started if a[0] == "up"])), (2, 6))
        self.assertIn("down: the provider did not answer two attempts in a row", out)

    def test_BN78_a_scratch_folder_with_read_only_files_is_removed(self):
        """cross.py: an attempt's scratch folder goes away even when it holds read-only files (the pack of a git clone on Windows)."""
        folder = os.path.join(self.scratch(), "attempt")
        pack = self.write(os.path.join(folder, "home", ".tmp", "plugins", ".git", "objects", "pack", "pack-1.pack"), "x")
        os.chmod(pack, stat.S_IREAD)
        cross.remove_tree(folder)
        self.assertFalse(os.path.exists(folder))

    def test_BN83_the_tools_a_model_called_are_counted_by_name(self):
        """wire.py: each protocol's tool calls are kept by the name the model used, once per call, and an attempt's summary counts them over its answered requests."""
        named = RESPONSES_STREAM.replace('"call_id":"c1"', '"call_id":"c1","name":"mcp__inventory__stock_level"')
        self.assertEqual(wire.read_response(named.encode())["called"], ["mcp__inventory__stock_level"])
        self.assertEqual(wire.read_response(CHAT_STREAM.encode())["called"], ["bash"], "the name comes with the first piece of a streamed call only")
        self.assertEqual(wire.read_response(ANTHROPIC_STREAM.encode())["called"], ["Bash"])
        self.assertEqual(wire.read_response(RESPONSES_STREAM.encode())["called"], [], "a call without a name is still counted, under no name")
        patch = json.dumps({"object": "response", "output": [{"type": "custom_tool_call", "call_id": "p1", "name": "apply_patch"}, {"type": "function_call", "call_id": "s1", "name": "exec_command"}, {"type": "function_call", "call_id": "s2", "name": "exec_command"}]})
        self.assertEqual(wire.read_response(patch.encode())["called"], ["apply_patch", "exec_command", "exec_command"])
        common = {"method": "POST", "status": 200, "path": "/v1/responses", "model": "m", "tools": 2}
        summary = wire.summarize([{**common, "called": ["exec_command", "spawn_agent"]}, {**common, "called": ["exec_command"]}, {**common, "status": 500, "called": ["never"]}])
        self.assertEqual(summary["tools_called"], {"exec_command": 2, "spawn_agent": 1})

    def feature_attempt(self, spec: dict, called: list[str], agent_passes: bool = True):
        """One real `cross.run_attempt` of a made-up feature task; a script plays the harness. Returns (row, what the script saw)."""
        tasks = self.scratch()
        task = os.path.join(tasks, "probe-task")
        self.write(os.path.join(task, "task.md"), "do it\n")
        self.write(os.path.join(task, "repo", "README.md"), "x\n")
        self.write(os.path.join(task, "check.py"), "import os, sys\nsys.exit(0 if os.path.exists('done.txt') else 1)\n")
        self.write(os.path.join(task, "task.json"), json.dumps(spec))
        self.write(os.path.join(task, "home", "skills", "probe", "SKILL.md"), "---\nname: probe\n---\nserver at @EXTRA@/server.py\n")
        self.write(os.path.join(task, "extra", "server.py"), "# run by @PYTHON@\n")
        with open(os.path.join(task, "extra", "blob.bin"), "wb") as f:
            f.write(b"\xff\x00@not-text")
        seen_path = os.path.join(self.scratch(), "seen.json")
        agent = self.write(os.path.join(self.scratch(), "agent.py"), (
            "import json, os, sys\n"
            "home, seen_path = os.environ['CODEX_HOME'], sys.argv[1]\n"
            "seen = json.load(open(seen_path)) if os.path.exists(seen_path) else {'setup': []}\n"
            "if sys.argv[2] != 'exec':\n"
            "    seen['setup'].append(sys.argv[2:])\n"
            "else:\n"
            "    seen['config'] = open(os.path.join(home, 'config.toml'), encoding='utf-8').read()\n"
            "    seen['skill'] = open(os.path.join(home, 'skills', 'probe', 'SKILL.md'), encoding='utf-8').read()\n"
            "    seen['cwd'] = os.getcwd()\n"
            "    if sys.argv[3] == 'pass':\n"
            "        open('done.txt', 'w').write('x')\n"
            "json.dump(seen, open(seen_path, 'w'))\n"
        ))

        def harness(ctx):
            env = cross.codex_home(ctx["home"], ctx["base"], ctx["model"], ctx.get("tables", ""))
            return [sys.executable, agent, seen_path, "exec", "pass" if agent_passes else "idle"], env, None, "file"

        rows = [{"method": "POST", "status": 200, "path": "/v1/responses", "model": "m", "tools": 2, "called": called}]
        recorder = types.SimpleNamespace(base=lambda attempt: "http://127.0.0.1:1/a/" + attempt, take=lambda attempt: rows)
        with mock.patch.object(cross, "TASKS_DIR", tasks), mock.patch.dict(cross.HARNESSES, {"hcodex": harness}), mock.patch.object(cross, "owner_skills_off", lambda: ""), \
                mock.patch.object(cross, "HOME_CONFIG", '[verify_gate]\ncommand = ["python3", "-m", "unittest"]\n'), mock.patch.object(tempfile, "tempdir", self.scratch()):
            row = cross.run_attempt(recorder, "hcodex", "m", "probe-task", 0, 60, True)
            runs_for = (cross.task_runs("hcodex", "probe-task"), cross.task_runs("opencode", "probe-task"))
        self.addCleanup(cross.remove_tree, row["scratch"])
        with open(seen_path, encoding="utf-8") as f:
            return row, json.load(f), runs_for

    def test_BN84_a_feature_task_builds_the_home_it_needs(self):
        """cross.py: a task's `home/` reaches the harness's home and `extra/` lies next to the workspace, placeholders filled in; `config` and `--home-config` are tables of the home's config; `setup` runs as the harness's own subcommands before the attempt."""
        spec = {"harnesses": ["hcodex"], "config": '[mcp_servers.inv]\ncommand = "@PYTHON@"\nargs = ["@EXTRA@/server.py"]\n', "setup": [["plugin", "marketplace", "add", "@EXTRA@/market"], ["plugin", "add", "kit@market"]]}
        row, seen, runs_for = self.feature_attempt(spec, [])
        extra = os.path.join(row["scratch"], "extra").replace("\\", "/")
        self.assertEqual(row["status"], "pass", row)
        self.assertEqual(seen["setup"], [["plugin", "marketplace", "add", extra + "/market"], ["plugin", "add", "kit@market"]])
        self.assertIn(f"server at {extra}/server.py", seen["skill"])
        with open(os.path.join(row["scratch"], "extra", "server.py"), encoding="utf-8") as f:
            self.assertEqual(f.read(), "# run by " + sys.executable.replace("\\", "/") + "\n")
        with open(os.path.join(row["scratch"], "extra", "blob.bin"), "rb") as f:
            self.assertEqual(f.read(), b"\xff\x00@not-text", "a file without a placeholder is copied byte for byte")
        self.assertEqual(os.path.realpath(seen["cwd"]), os.path.realpath(os.path.join(row["scratch"], "repo")))
        self.assertEqual(runs_for, (True, False), "the task is skipped for a harness it was not written for")
        if cross.tomllib:
            config = cross.tomllib.loads(seen["config"])
            self.assertEqual(config["mcp_servers"]["inv"], {"command": sys.executable.replace("\\", "/"), "args": [extra + "/server.py"]})
            self.assertEqual(config["verify_gate"]["command"], ["python3", "-m", "unittest"])
            self.assertEqual((config["model"], config["model_providers"]["bench"]["env_key"]), ("m", "BENCH_KEY"))

    def test_BN85_a_feature_task_passes_only_when_its_tool_was_called(self):
        """cross.py `need_tools`: the check passing is not enough when the model never called the tool the task is about; the row says which was missed, and a failed check stays a failure."""
        spec = {"need_tools": ["stock_level", "spawn_agent"]}
        row, _seen, _ = self.feature_attempt(spec, ["mcp__inventory__stock_level", "multi_agent_v1__spawn_agent", "exec_command"])
        self.assertEqual((row["status"], row["passed"], row["check_passed"], row["missed_tools"]), ("pass", True, True, []))
        self.assertEqual(row["tools_called"], {"exec_command": 1, "mcp__inventory__stock_level": 1, "multi_agent_v1__spawn_agent": 1})
        row, _seen, _ = self.feature_attempt(spec, ["mcp__inventory__stock_level", "exec_command"])
        self.assertEqual((row["status"], row["passed"], row["check_passed"], row["missed_tools"]), ("fail", False, True, ["spawn_agent"]))
        row, _seen, _ = self.feature_attempt(spec, ["mcp__inventory__stock_level", "multi_agent_v1__spawn_agent"], agent_passes=False)
        self.assertEqual((row["status"], row["check_passed"], row["missed_tools"]), ("fail", False, []))
        self.assertEqual(cross.missed_tools([], {}), [])

    def test_BN86_the_feature_suite_runs_its_own_tasks_for_hcodex_only(self):
        """cross.py `--suite features`: the tasks are those of feature-tasks/, no other harness is given one, and `--home-config` is read into every home."""
        self.addCleanup(setattr, cross, "TASKS_DIR", cross.SUITES["coding"])
        self.addCleanup(setattr, cross, "HOME_CONFIG", "")
        gate = self.write(os.path.join(self.scratch(), "gate.toml"), "[verify_gate]\ncommand = \"true\"\n")
        started, _ = self.capped_run({"m": [3]}, {}, "--harnesses", "hcodex,codex,opencode", "--models", "m", "--suite", "features", "--home-config", gate)
        self.assertEqual(sorted(task for _, task, _ in started), ["follow-agents-md", "mcp-inventory", "plugin-release-signoff", "skill-changelog-entry", "skill-release-tag", "subagents-fanout"])
        self.assertEqual(cross.HOME_CONFIG, "[verify_gate]\ncommand = \"true\"\n")
        started, _ = self.capped_run({"m": [3]}, {}, "--harnesses", "hcodex,codex", "--models", "m", "--tasks", "find-the-caller")
        self.assertEqual((len(started), cross.HOME_CONFIG), (2, ""), "the coding tasks still run for every harness")

    def turn_notes(self, *events: tuple) -> list[tuple[float, dict]]:
        """(seconds after the message was sent, method, params) as app-server notifications; the message is sent at t=100."""
        return [(100.0 + at, {"method": method, "params": params}) for at, method, params in events]

    def test_BN87_a_turn_is_measured_the_way_the_app_draws_it(self):
        """ux.py: the person's own message is not the model showing up; a Thinking block exists once a reasoning item with a summary has finished, however early its text streamed; the answer's pieces, the longest silence and the turn's length come from the arrival times."""
        notes = self.turn_notes(
            (-3.0, "thread/started", {}),
            (0.4, "turn/started", {}),
            (0.5, "item/started", {"item": {"type": "userMessage"}}),
            (2.0, "item/reasoning/summaryTextDelta", {"delta": "Looking"}),
            (2.5, "item/reasoning/summaryTextDelta", {"delta": " at the test"}),
            (6.0, "item/completed", {"item": {"type": "reasoning", "summary": ["Looking at the test"], "content": []}}),
            (6.5, "item/started", {"item": {"type": "commandExecution"}}),
            (7.0, "item/commandExecution/outputDelta", {"delta": "FAILED"}),
            (7.1, "item/completed", {"item": {"type": "commandExecution"}}),
            (19.0, "item/completed", {"item": {"type": "fileChange"}}),
            (19.1, "turn/diff/updated", {}),
            (20.0, "item/agentMessage/delta", {"delta": "The loop "}),
            (20.2, "item/agentMessage/delta", {"delta": "stopped one short."}),
            (20.3, "item/completed", {"item": {"type": "agentMessage"}}),
            (20.3, "thread/tokenUsage/updated", {"tokenUsage": {}}),
            (21.0, "turn/completed", {"threadId": "t", "turn": {"status": "completed"}}),
        )
        seen = ux.measure(notes, 100.0)
        self.assertEqual((seen["turn_status"], seen["seconds"], seen["turn_started_s"]), ("completed", 21.0, 0.4))
        self.assertEqual((seen["first_event_s"], seen["first_thinking_s"], seen["thinking_drawn_s"]), (2.0, 2.0, 6.0))
        self.assertEqual((seen["thinking_items"], seen["thinking_drawn"], seen["thinking_summary_chars"], seen["thinking_deltas"]), (1, 1, 19, 2))
        self.assertEqual((seen["first_text_s"], seen["text_deltas"], seen["text_chars"]), (20.0, 2, 27))
        self.assertEqual((seen["longest_silence_s"], seen["commands"], seen["command_output_deltas"], seen["file_changes"], seen["diff_updates"], seen["usage_updates"]), (11.9, 1, 1, 1, 1, 1))

    def test_BN88_thinking_the_app_cannot_draw_and_a_turn_that_never_ends(self):
        """ux.py: a reasoning item whose text is only in `content`, or that is empty, arrives but makes no Thinking block; a turn without `turn/completed` has no length and says so; its report line reads a model the provider never answered apart."""
        notes = self.turn_notes(
            (1.0, "item/started", {"item": {"type": "reasoning"}}),
            (4.0, "item/completed", {"item": {"type": "reasoning", "summary": [], "content": ["raw thoughts"]}}),
            (5.0, "item/completed", {"item": {"type": "reasoning", "summary": [], "content": []}}),
        )
        seen = ux.measure(notes, 100.0)
        self.assertEqual((seen["thinking_items"], seen["thinking_drawn"], seen["thinking_drawn_s"], seen["first_thinking_s"]), (2, 0, None, 1.0))
        self.assertEqual((seen["thinking_summary_chars"], seen["thinking_content_chars"]), (0, 12))
        self.assertEqual((seen["turn_status"], seen["seconds"], seen["first_text_s"], seen["text_deltas"]), ("no turn/completed", None, None, 0))
        self.assertEqual(ux.measure([], 100.0)["first_event_s"], None)
        base = {**seen, "passed": True, "status": "pass", "provider_first_byte_s": 1.5}
        table = ux.summary([{**base, "model": "up", "rep": 0}, {**base, "model": "down", "rep": 0, "status": "unavailable", "passed": False}])
        self.assertIn("| up | 1 | 1/1 |", table)
        self.assertIn("| down | 1 | provider never answered |", table)
        self.assertIn("0.0 of 2.0", table, "blocks drawn, of reasoning items received")

    def test_BN89_the_text_of_a_reply_is_kept_in_every_protocol(self):
        """wire.py: a reply's text is read from Responses, chat completions and Anthropic answers, streamed or whole; an attempt's last reply is that of the last request the provider answered."""
        streams = {
            "responses": 'data: {"type":"response.output_text.delta","delta":"orders/pricing.py:"}\n\ndata: {"type":"response.output_text.delta","delta":"discount_for"}\n\n',
            "chat": 'data: {"choices":[{"delta":{"content":"orders/pricing.py:"}}]}\n\ndata: {"choices":[{"delta":{"content":"discount_for"},"finish_reason":"stop"}]}\n\n',
            "anthropic": 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"orders/pricing.py:"}}\n\ndata: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{}"}}\n\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"discount_for"}}\n\n',
        }
        whole = {
            "responses": {"object": "response", "output": [{"type": "reasoning", "content": [{"type": "output_text", "text": "thinking"}]}, {"type": "message", "content": [{"type": "output_text", "text": "orders/pricing.py:discount_for"}]}]},
            "chat": {"choices": [{"message": {"content": "orders/pricing.py:discount_for"}}]},
            "anthropic": {"type": "message", "usage": {}, "content": [{"type": "tool_use", "id": "t1", "name": "Bash"}, {"type": "text", "text": "orders/pricing.py:discount_for"}]},
        }
        for name, body in list(streams.items()) + [(n, json.dumps(b)) for n, b in whole.items()]:
            with self.subTest(protocol=name, streamed=body.startswith("data")):
                self.assertEqual(wire.read_response(body.encode())["text"], "orders/pricing.py:discount_for")
        self.assertEqual(wire.read_response(CHAT_STREAM.encode())["text"], "", "a reply that is only a tool call says nothing")
        long = json.dumps({"choices": [{"message": {"content": "x" * (wire.TEXT_KEPT + 50) + "END"}}]})
        self.assertEqual(len(wire.read_response(long.encode())["text"]), wire.TEXT_KEPT)
        self.assertTrue(wire.read_response(long.encode())["text"].endswith("END"), "the end of a long reply is the part kept")
        common = {"method": "POST", "status": 200, "path": "/v1/chat/completions", "model": "m"}
        rows = [{**common, "text": "a session title"}, {**common, "text": ""}, {**common, "text": "the answer"}, {**common, "status": 500, "text": "never"}, {"method": "GET", "status": 200, "path": "/v1/models"}]
        self.assertEqual(wire.last_reply(rows), "the answer")
        self.assertEqual(wire.last_reply(rows[:2]), "", "a last reply without text is not replaced by an earlier one")
        self.assertEqual(wire.last_reply([]), "")

    def answer_attempt(self, kind: str, printed: str, on_the_wire: str) -> dict:
        """One real `cross.run_attempt` of a task whose check reads the answer; a script plays a harness of `kind` that prints `printed`."""
        tasks = self.scratch()
        task = os.path.join(tasks, "answer-task")
        self.write(os.path.join(task, "task.md"), "name it\n")
        self.write(os.path.join(task, "repo", "README.md"), "x\n")
        self.write(os.path.join(task, "check.py"), "import os, sys\nprint('answer:', os.environ.get('LAST_MESSAGE', ''))\nsys.exit(0 if os.environ.get('LAST_MESSAGE', '').strip().endswith('pricing.py') else 1)\n")
        agent = self.write(os.path.join(self.scratch(), "agent.py"), "import sys\nsys.stdout.write(sys.argv[1])\n")

        def harness(ctx):
            return [sys.executable, agent, printed], {}, None, kind

        rows = [{"method": "POST", "status": 200, "path": "/v1/chat/completions", "model": "m", "tools": 2, "text": on_the_wire}]
        recorder = types.SimpleNamespace(base=lambda attempt: "http://127.0.0.1:1/a/" + attempt, take=lambda attempt: rows)
        with mock.patch.object(cross, "TASKS_DIR", tasks), mock.patch.dict(cross.HARNESSES, {"opencode": harness}), mock.patch.object(tempfile, "tempdir", self.scratch()):
            return cross.run_attempt(recorder, "opencode", "m", "answer-task", 0, 60, False)

    def test_BN90_an_answer_opencode_did_not_print_is_read_on_the_wire(self):
        """cross.py: opencode ending without its last step printed is scored on the last reply the wire saw, and the row says so; what it did print wins; another kind of harness with no answer stays without one."""
        step = json.dumps({"type": "step_finish", "part": {"type": "step-finish", "reason": "tool-calls"}})
        text = json.dumps({"type": "text", "part": {"type": "text", "text": "wrong.py"}})
        silent = self.answer_attempt("opencode-json", step, "pricing.py")
        self.assertEqual((silent["status"], silent["last_message"], silent["answer_from"]), ("pass", "pricing.py", "wire"), silent)
        spoke = self.answer_attempt("opencode-json", step + "\n" + text, "pricing.py")
        self.assertEqual((spoke["status"], spoke["last_message"], spoke["answer_from"]), ("fail", "wrong.py", "harness"))
        nothing = self.answer_attempt("opencode-json", step, "")
        self.assertEqual((nothing["status"], nothing["last_message"], nothing["answer_from"]), ("fail", "", "harness"))
        arrow = self.answer_attempt("opencode-json", step, "cart.py \u2192 pricing.py")
        self.assertEqual(arrow["status"], "pass", "a checker that prints the answer must not fall over a character the console's code page lacks: " + arrow["check_output"])
        other = self.answer_attempt("claude-json", "", "pricing.py")
        self.assertEqual((other["status"], other["last_message"], other["answer_from"]), ("fail", "", "harness"), "only opencode's missing print is made up for")

    def checked_attempt(self, check: str) -> dict:
        """One real `cross.run_attempt` of a task whose `check.py` is `check`, with three seconds for it; a script that prints and ends plays the harness."""
        tasks = self.scratch()
        task = os.path.join(tasks, "slow-task")
        self.write(os.path.join(task, "task.md"), "do it\n")
        self.write(os.path.join(task, "repo", "README.md"), "x\n")
        self.write(os.path.join(task, "check.py"), check)
        agent = self.write(os.path.join(self.scratch(), "agent.py"), "print('done')\n")

        def harness(ctx):
            return [sys.executable, agent], {}, None, "file"

        rows = [{"method": "POST", "status": 200, "path": "/v1/responses", "model": "m", "tools": 2}]
        recorder = types.SimpleNamespace(base=lambda attempt: "http://127.0.0.1:1/a/" + attempt, take=lambda attempt: rows)
        with mock.patch.object(cross, "TASKS_DIR", tasks), mock.patch.dict(cross.HARNESSES, {"hcodex": harness}), mock.patch.object(cross, "CHECK_SECONDS", 3), \
                mock.patch.object(tempfile, "tempdir", self.scratch()):
            return cross.run_attempt(recorder, "hcodex", "m", "slow-task", 0, 60, False)

    def test_BN92_a_checker_that_never_ends_is_a_failed_check(self):
        """cross.py: a `check.py` over its time limit is a failed check with the reason in the row, not an error that ends the run; one that ends in time is scored as before."""
        started = time.time()
        hung = self.checked_attempt("import time\nprint('checking', flush=True)\ntime.sleep(120)\n")
        self.assertLess(time.time() - started, 60)
        self.assertEqual((hung["status"], hung["check_passed"], hung["timed_out"]), ("fail", False, False), hung)
        self.assertIn("[timed out after 3s]", hung["check_output"])
        self.assertIn("checking", hung["check_output"])
        self.assertEqual(self.checked_attempt("print('fine')\n")["status"], "pass")

    def failing_run(self, error: BaseException) -> tuple[int, list[tuple[str, str, int]], str, str]:
        """cross.py's main loop where the first attempt of the model `bad` raises `error`; a second model follows. Returns (exit code, attempts started, stderr, run folder)."""
        folder = self.run_dir([])
        started: list[tuple[str, str, int]] = []

        def attempt(recorder, harness, model, task, rep, timeout, keep):
            started.append((model, task, rep))
            if model == "bad":
                raise error
            return {"harness": harness, "model": model, "task": task, "rep": rep, "passed": True, "status": "pass", "seconds": 1.0, "requests": 1,
                    "input_tokens": 10, "cached_tokens": 0, "output_tokens": 1, "peak_input_tokens": 10, "first_request_bytes": 1, "first_tools": 1, "wire_tool_calls": 1, "http_errors": 0, "usage_reported": 1}

        out, err = io.StringIO(), io.StringIO()
        argv = ["cross.py", "--harnesses", "hcodex", "--pause", "0", "--resume", folder, "--models", "bad,good", "--tasks", "add-feature-parse-duration,find-the-caller"]
        with PROCESS_GLOBALS, mock.patch.object(cross, "run_attempt", attempt), mock.patch.object(cross, "provider_endpoint", lambda provider: ("http://127.0.0.1:1", "k")), \
                mock.patch.object(cross.wire, "Recorder", lambda base, token: types.SimpleNamespace(close=lambda: None)), \
                mock.patch.object(sys, "argv", argv), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cross.main()
        return code, started, err.getvalue(), folder

    def test_BN93_a_run_that_cannot_go_on_stops_for_every_model(self):
        """cross.py: an attempt that says the run cannot go on (the task's own files were changed) stops the models that have not started their next attempt too, the summary of what was done is written, and the exit code is not zero."""
        code, started, err, folder = self.failing_run(SystemExit("hcodex changed the task's own files"))
        self.assertEqual(code, 1)
        self.assertEqual(started, [("bad", "add-feature-parse-duration", 0)], "no attempt starts after the stop")
        self.assertIn("stopped: hcodex changed the task's own files", err)
        self.assertIn("--resume " + folder, err)
        self.assertTrue(os.path.exists(os.path.join(folder, "summary.md")))

    def test_BN94_an_attempt_the_runner_could_not_carry_out_leaves_the_other_models_their_run(self):
        """cross.py: an error of the runner itself in one model's attempt ends that model's attempts and is named at the end; the other model runs all of its own, its rows are recorded, and the exit code is not zero."""
        code, started, err, folder = self.failing_run(OSError("no such program"))
        self.assertEqual(code, 1)
        self.assertEqual([a for a in started if a[0] == "bad"], [("bad", "add-feature-parse-duration", 0)])
        self.assertEqual(len([a for a in started if a[0] == "good"]), 2)
        self.assertIn("error hcodex bad add-feature-parse-duration: OSError: no such program", err)
        self.assertEqual(len(cross.load(folder)), 2)

    def test_BN95_a_model_id_is_safe_as_a_file_name(self):
        """ux.py: the notes of an attempt are named after the model with every character a path could read as a folder, a drive or a stream replaced."""
        self.assertEqual(ux.file_name("claude-sonnet-5.5"), "claude-sonnet-5.5")
        self.assertEqual(ux.file_name("org/model:free"), "org_model_free")
        self.assertEqual(ux.file_name("..\\..\\up"), "_.._up")
        self.assertEqual(ux.file_name("../"), "_")
        self.assertEqual(ux.file_name(""), "model")


if __name__ == "__main__":
    unittest.main()
