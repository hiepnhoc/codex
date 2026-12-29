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
import threading
import time
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from harness_lib import WINDOWS
from test_bench_unit import BENCH, BenchCase, load, row

sys.path.insert(0, BENCH)  # cross.py imports wire.py by name
wire = load("hcodex_bench_wire", "wire.py")
probe = load("hcodex_bench_probe", "probe.py")
cross = load("hcodex_bench_cross", "cross.py")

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
            self.assertEqual(wire.read_response(junk), {"input": 0, "cached": 0, "cache_write": 0, "output": 0, "reasoning": 0, "tool_calls": 0, "usage_seen": False})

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
        with mock.patch.object(sys, "argv", ["probe.py", *args]), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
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
        with mock.patch.object(cross, "run_attempt", attempt), mock.patch.object(cross, "provider_endpoint", lambda provider: ("http://127.0.0.1:1", "k")), \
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


if __name__ == "__main__":
    unittest.main()
