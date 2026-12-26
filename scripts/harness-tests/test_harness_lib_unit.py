"""HL: the test library itself (harness_lib.py). A helper that lies makes every other area lie.

No hcodex binary is started here. What depends on the environment or on the platform
(`test_root_dir`, `Sandbox.env`) runs in a child Python with its own environment, because
the test files of the suite run side by side in one process and share `os.environ`.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.request

import harness_lib
from harness_lib import (
    USAGE,
    MockProvider,
    Reply,
    call,
    find_tool,
    http_error,
    item_text,
    output_for,
    provider_toml,
    say,
    sse,
    stream_failed,
    system_texts,
    test_root_dir,
    tool_names,
    user_texts,
)

HERE = os.path.dirname(os.path.abspath(__file__))
# The office LAN sets an HTTP proxy that answers 503 for 127.0.0.1: never go through one.
DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))

CHILD = """
import json, os, sys, tempfile
sys.path.insert(0, sys.argv[1])
import harness_lib
spec = json.loads(sys.argv[2])
if spec.get("windows") is not None:
    harness_lib.WINDOWS = spec["windows"]
if spec["do"] == "root":
    root = harness_lib.test_root_dir()
    print(json.dumps({"root": root, "exists": os.path.isdir(root), "tmp": tempfile.gettempdir()}))
else:
    sandbox = harness_lib.Sandbox()
    try:
        env = sandbox.env(spec.get("extra"))
        print(json.dumps({"env": env, "home": sandbox.home, "userhome": sandbox.userhome, "root": sandbox.root}))
    finally:
        sandbox.close()
"""


def events(body: bytes) -> list[tuple[str, dict]]:
    """A server-sent-events body as (event name, data) pairs, checking the framing on the way."""
    text = body.decode("utf-8")
    assert text.endswith("\n\n"), "the last event is not terminated by a blank line"
    out = []
    for block in text[:-2].split("\n\n"):
        name_line, data_line = block.split("\n")
        assert name_line.startswith("event: ") and data_line.startswith("data: "), block
        out.append((name_line[len("event: "):], json.loads(data_line[len("data: "):])))
    return out


def same_path(a: str, b: str) -> bool:
    return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))


def inside(path: str, folder: str) -> bool:
    path, folder = (os.path.normcase(os.path.realpath(p)) for p in (path, folder))
    return path == folder or path.startswith(folder.rstrip("\\/") + os.sep)


class LibCase(unittest.TestCase):
    maxDiff = None

    def scratch(self) -> str:
        path = tempfile.mkdtemp(prefix="hcodex-lib-unit-", dir=test_root_dir())
        self.addCleanup(shutil.rmtree, path, ignore_errors=True)
        return path

    def child(self, spec: dict, env: dict, remove: tuple[str, ...] = ()) -> dict:
        """Run `spec` against harness_lib in a child Python whose environment is ours plus `env`, minus `remove`."""
        full = dict(os.environ)
        for name in remove:
            full.pop(name, None)
        full.update(env)
        done = subprocess.run(
            [sys.executable, "-c", CHILD, HERE, json.dumps(spec)],
            env=full, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)


class RootDir(LibCase):
    HOME_VARS = ("HCODEX_TEST_ROOT", "LOCALAPPDATA", "XDG_CACHE_HOME")

    def homes(self) -> tuple[str, dict]:
        """A private home and temp dir for the child, so that no default lands in the real ones."""
        base = self.scratch()
        home, tmp = os.path.join(base, "home"), os.path.join(base, "tmp")
        os.makedirs(home)
        os.makedirs(tmp)
        return base, {"HOME": home, "USERPROFILE": home, "TMPDIR": tmp, "TMP": tmp, "TEMP": tmp}

    def test_HL01_test_root_override_wins(self):
        """HCODEX_TEST_ROOT is where throwaway homes go, whatever else is set, and the folder is created."""
        base, env = self.homes()
        wanted = os.path.join(base, "chosen", "root")
        for windows in (True, False):
            with self.subTest(windows=windows):
                env.update(HCODEX_TEST_ROOT=wanted, LOCALAPPDATA=os.path.join(base, "appdata"), XDG_CACHE_HOME=os.path.join(base, "xdg"))
                got = self.child({"do": "root", "windows": windows}, env)
                self.assertEqual(got["root"], wanted)
                self.assertTrue(got["exists"])
        self.assertEqual(sorted(os.listdir(base)), ["chosen", "home", "tmp"])

    def test_HL02_test_root_is_under_localappdata_on_windows(self):
        """On Windows the default is %LOCALAPPDATA%/hcodex-tests, and the user's home when LOCALAPPDATA is not set."""
        base, env = self.homes()
        appdata = os.path.join(base, "appdata")
        got = self.child({"do": "root", "windows": True}, dict(env, LOCALAPPDATA=appdata, XDG_CACHE_HOME=os.path.join(base, "xdg")), remove=self.HOME_VARS)
        self.assertEqual(got["root"], os.path.join(appdata, "hcodex-tests"))
        self.assertTrue(got["exists"])
        got = self.child({"do": "root", "windows": True}, env, remove=self.HOME_VARS)
        self.assertTrue(same_path(got["root"], os.path.join(env["HOME"], "hcodex-tests")), got["root"])
        self.assertFalse(os.path.exists(os.path.join(base, "xdg")))

    def test_HL03_test_root_is_under_the_cache_dir_elsewhere(self):
        """Off Windows the default is $XDG_CACHE_HOME/hcodex-tests, and ~/.cache/hcodex-tests when that is not set."""
        base, env = self.homes()
        xdg = os.path.join(base, "xdg")
        got = self.child({"do": "root", "windows": False}, dict(env, XDG_CACHE_HOME=xdg, LOCALAPPDATA=os.path.join(base, "appdata")), remove=self.HOME_VARS)
        self.assertEqual(got["root"], os.path.join(xdg, "hcodex-tests"))
        self.assertTrue(got["exists"])
        got = self.child({"do": "root", "windows": False}, env, remove=self.HOME_VARS)
        self.assertTrue(same_path(got["root"], os.path.join(env["HOME"], ".cache", "hcodex-tests")), got["root"])
        self.assertFalse(os.path.exists(os.path.join(base, "appdata")))

    def test_HL04_test_root_is_never_under_the_system_temp_dir(self):
        """No default puts throwaway homes under the system temp dir (hcodex refuses to create its helpers there), and this run's root is not there either."""
        base, env = self.homes()
        for windows in (True, False):
            with self.subTest(windows=windows):
                got = self.child({"do": "root", "windows": windows}, env, remove=self.HOME_VARS)
                self.assertTrue(same_path(got["tmp"], env["TMP"]), got["tmp"])
                self.assertFalse(inside(got["root"], got["tmp"]), got)
                self.assertTrue(inside(got["root"], env["HOME"]), got)
        self.assertEqual(os.listdir(env["TMP"]), [])
        self.assertFalse(inside(test_root_dir(), tempfile.gettempdir()), "HCODEX_TEST_ROOT points under the system temp dir")


class Replies(LibCase):
    def test_HL05_sse_frames_one_event_per_block(self):
        """`sse()` writes each event as `event: <type>`, `data: <json>` and a blank line, in order; no events is an empty body."""
        first = {"type": "response.created", "response": {"id": "r1"}}
        second = {"type": "response.completed", "response": {"id": "r1", "note": "two\nlines, ünïcode"}}
        body = sse([first, second])
        self.assertIsInstance(body, bytes)
        self.assertEqual(body.decode("utf-8"), f"event: response.created\ndata: {json.dumps(first)}\n\nevent: response.completed\ndata: {json.dumps(second)}\n\n")
        self.assertEqual(events(body), [("response.created", first), ("response.completed", second)])
        self.assertEqual(sse([]), b"")

    def test_HL06_say_is_a_completed_stream_with_one_message(self):
        """`say(text)` is HTTP 200 text/event-stream: created, one assistant message carrying the text, completed with token usage."""
        reply = say("hello there")
        self.assertEqual((reply.status, reply.content_type, reply.headers), (200, "text/event-stream", {}))
        stream = events(reply.body)
        self.assertEqual([name for name, _ in stream], ["response.created", "response.output_item.done", "response.completed"])
        self.assertTrue(all(name == data["type"] for name, data in stream))
        item = stream[1][1]["item"]
        self.assertEqual((item["type"], item["role"]), ("message", "assistant"))
        self.assertEqual(item["content"], [{"type": "output_text", "text": "hello there"}])
        self.assertEqual(stream[0][1]["response"]["id"], stream[2][1]["response"]["id"])
        self.assertEqual(stream[2][1]["response"]["usage"], USAGE)
        self.assertEqual(USAGE["total_tokens"], USAGE["input_tokens"] + USAGE["output_tokens"])

    def test_HL07_call_is_a_completed_stream_with_one_function_call(self):
        """`call(name, arguments, call_id)` streams one `function_call` item whose arguments are a JSON string; the call id defaults to `call-1`."""
        reply = call("shell", {"command": ["echo", "hi"], "timeout": 5}, "call-7")
        self.assertEqual((reply.status, reply.content_type), (200, "text/event-stream"))
        stream = events(reply.body)
        self.assertEqual([name for name, _ in stream], ["response.created", "response.output_item.done", "response.completed"])
        item = stream[1][1]["item"]
        self.assertEqual({k: item[k] for k in ("type", "call_id", "name")}, {"type": "function_call", "call_id": "call-7", "name": "shell"})
        self.assertIsInstance(item["arguments"], str)
        self.assertEqual(json.loads(item["arguments"]), {"command": ["echo", "hi"], "timeout": 5})
        self.assertEqual(events(call("x", {}).body)[1][1]["item"]["call_id"], "call-1")

    def test_HL08_stream_failed_is_http_200_with_a_failed_response(self):
        """`stream_failed(code, message)` answers 200 and then a single `response.failed` event carrying the error."""
        reply = stream_failed("server_is_overloaded", "try again")
        self.assertEqual((reply.status, reply.content_type), (200, "text/event-stream"))
        stream = events(reply.body)
        self.assertEqual([name for name, _ in stream], ["response.failed"])
        self.assertEqual(stream[0][1]["response"]["error"], {"code": "server_is_overloaded", "message": "try again"})

    def test_HL09_http_error_is_a_json_error_body(self):
        """`http_error(status, message, type, headers)` is that status with an OpenAI-style JSON error and the given headers."""
        reply = http_error(429, "slow down", "rate_limit_exceeded", {"Retry-After": "2"})
        self.assertEqual((reply.status, reply.content_type, reply.headers), (429, "application/json", {"Retry-After": "2"}))
        self.assertEqual(json.loads(reply.body), {"error": {"message": "slow down", "type": "rate_limit_exceeded", "code": "rate_limit_exceeded"}})
        plain = http_error(500, "boom")
        self.assertEqual((plain.status, plain.headers), (500, {}))
        self.assertEqual(json.loads(plain.body)["error"], {"message": "boom", "type": "error", "code": "error"})


class Readers(LibCase):
    def test_HL10_item_text_joins_the_text_parts(self):
        """`item_text` returns a string content as is and joins the `text` of list parts, ignoring parts without text."""
        self.assertEqual(item_text({"content": "plain"}), "plain")
        self.assertEqual(item_text({"content": [{"type": "input_text", "text": "a"}, {"type": "input_image", "image_url": "x"}, "stray", {"type": "input_text", "text": "b"}]}), "ab")
        self.assertEqual(item_text({"content": []}), "")
        self.assertEqual(item_text({"content": None}), "")
        self.assertEqual(item_text({}), "")

    def test_HL11_system_texts_are_instructions_then_developer_and_system_items(self):
        """`system_texts` lists `instructions` first, then every developer or system item in order, without blanks and without user or assistant text."""
        body = {
            "instructions": "base prompt",
            "input": [
                {"role": "developer", "content": [{"type": "input_text", "text": "dev rules"}]},
                {"role": "user", "content": [{"type": "input_text", "text": "question"}]},
                {"role": "system", "content": "sys note"},
                {"role": "developer", "content": [{"type": "input_text", "text": "   "}]},
                {"role": "assistant", "content": [{"type": "output_text", "text": "answer"}]},
                {"type": "function_call_output", "call_id": "c", "output": "x"},
                "stray",
            ],
        }
        self.assertEqual(system_texts(body), ["base prompt", "dev rules", "sys note"])
        self.assertEqual(system_texts({"instructions": None, "input": []}), [])
        self.assertEqual(system_texts({"instructions": "  \n"}), [])
        self.assertEqual(system_texts({}), [])

    def test_HL12_user_texts_are_the_user_items_in_order(self):
        """`user_texts` is the text of every `user` item, in order, and nothing else."""
        body = {
            "instructions": "base",
            "input": [
                {"role": "developer", "content": "dev"},
                {"role": "user", "content": [{"type": "input_text", "text": "first "}, {"type": "input_text", "text": "part"}]},
                {"role": "assistant", "content": [{"type": "output_text", "text": "answer"}]},
                {"role": "user", "content": "second"},
                None,
            ],
        }
        self.assertEqual(user_texts(body), ["first part", "second"])
        self.assertEqual(user_texts({}), [])

    def test_HL13_tool_names_and_find_tool(self):
        """`tool_names` lists the offered tools in order (`""` for one without a name); `find_tool` returns the first candidate that is offered, else None."""
        body = {"tools": [{"type": "function", "name": "exec_command"}, {"type": "web_search"}, "stray", {"type": "function", "name": "apply_patch"}]}
        self.assertEqual(tool_names(body), ["exec_command", "", "apply_patch"])
        self.assertEqual(tool_names({}), [])
        self.assertEqual(find_tool(body, "shell", "apply_patch", "exec_command"), "apply_patch")
        self.assertEqual(find_tool(body, "exec_command"), "exec_command")
        self.assertIsNone(find_tool(body, "shell", "local_shell"))
        self.assertIsNone(find_tool(body))
        self.assertIsNone(find_tool({}, "shell"))

    def test_HL14_output_for_finds_the_output_of_a_call(self):
        """`output_for` returns the output sent back for a call id: text as is, a structured output as JSON, None when the id has no output."""
        structured = {"content": "done", "success": True}
        body = {
            "input": [
                {"role": "user", "content": "go"},
                {"type": "function_call", "call_id": "c1", "name": "shell", "arguments": "{}"},
                {"type": "function_call_output", "call_id": "c1", "output": "exit 0"},
                {"type": "function_call", "call_id": "c2", "name": "x", "arguments": "{}"},
                {"type": "function_call_output", "call_id": "c2", "output": structured},
                {"type": "function_call_output", "call_id": "c3", "output": [{"type": "input_text", "text": "part"}]},
                {"type": "function_call", "call_id": "c4", "name": "pending", "arguments": "{}"},
                "stray",
            ]
        }
        self.assertEqual(output_for(body, "c1"), "exit 0")
        self.assertEqual(json.loads(output_for(body, "c2")), structured)
        self.assertEqual(json.loads(output_for(body, "c3")), [{"type": "input_text", "text": "part"}])
        self.assertIsNone(output_for(body, "c4"))
        self.assertIsNone(output_for(body, "missing"))
        self.assertIsNone(output_for({}, "c1"))

    def test_HL15_provider_toml_is_a_responses_provider_without_openai_auth(self):
        """`provider_toml` writes a `[model_providers.<id>]` table with the base URL, the Responses wire API, no OpenAI login, and the extra lines inside the table."""
        text = provider_toml("mock", "http://127.0.0.1:1234/v1", 'env_key = "MOCK_KEY"\nrequest_max_retries = 0')
        self.assertEqual(text.splitlines(), [
            "[model_providers.mock]",
            'name = "mock"',
            'base_url = "http://127.0.0.1:1234/v1"',
            'wire_api = "responses"',
            "requires_openai_auth = false",
            'env_key = "MOCK_KEY"',
            "request_max_retries = 0",
        ])
        self.assertTrue(text.endswith("\n"))
        two = provider_toml("a", "http://127.0.0.1:1/v1") + provider_toml("b", "http://127.0.0.1:2/v1")
        self.assertEqual([line for line in two.splitlines() if line.startswith("[")], ["[model_providers.a]", "[model_providers.b]"])
        try:
            import tomllib
        except ImportError:  # Python < 3.11
            return
        parsed = tomllib.loads(text + two)["model_providers"]
        self.assertEqual(parsed["mock"], {
            "name": "mock", "base_url": "http://127.0.0.1:1234/v1", "wire_api": "responses",
            "requires_openai_auth": False, "env_key": "MOCK_KEY", "request_max_retries": 0,
        })
        self.assertEqual(sorted(parsed), ["a", "b", "mock"])


class SandboxEnv(LibCase):
    LEAKY = {
        "HCODEX_PROXY_URL": "http://proxy.invalid:1",
        "HCODEX_PROXY_API_KEY": "leak-1",
        "OPENAI_API_KEY": "leak-2",
        "CODEX_API_KEY": "leak-3",
        "HCODEX_LIB_UNIT_MARK": "kept",
        "NO_PROXY": "example.invalid",
    }

    def sandbox_env(self, extra: dict | None = None, windows: bool | None = None, env: dict | None = None, remove: tuple[str, ...] = ()) -> dict:
        root = self.scratch()
        got = self.child({"do": "env", "extra": extra, "windows": windows}, dict(self.LEAKY, HCODEX_TEST_ROOT=root, **(env or {})), remove)
        self.assertTrue(inside(got["root"], root))
        self.assertEqual(os.listdir(root), [], "Sandbox.close() left files behind")
        return got

    def test_HL16_sandbox_env_points_hcodex_at_the_throwaway_home(self):
        """`Sandbox.env()` is the caller's environment with CODEX_HOME and HOME inside the sandbox and 127.0.0.1 exempt from any HTTP proxy."""
        got = self.sandbox_env()
        env = got["env"]
        self.assertEqual(env["CODEX_HOME"], got["home"])
        self.assertEqual(env["HOME"], got["userhome"])
        self.assertNotEqual(got["home"], got["userhome"])
        self.assertTrue(inside(got["home"], got["root"]) and inside(got["userhome"], got["root"]))
        self.assertEqual(env["NO_PROXY"], "127.0.0.1,localhost")
        self.assertEqual(env["no_proxy"], "127.0.0.1,localhost")
        self.assertEqual(env["HCODEX_LIB_UNIT_MARK"], "kept")
        self.assertIn("PATH", {name.upper() for name in env})

    def test_HL17_sandbox_env_drops_inherited_keys_and_proxy_settings(self):
        """The developer's HCODEX_PROXY_URL, HCODEX_PROXY_API_KEY, OPENAI_API_KEY and CODEX_API_KEY never reach a test; a test can still set its own."""
        env = self.sandbox_env()["env"]
        for name in ("HCODEX_PROXY_URL", "HCODEX_PROXY_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY"):
            with self.subTest(name=name):
                self.assertNotIn(name, env)
        self.assertNotIn("leak-", json.dumps(env))
        env = self.sandbox_env({"OPENAI_API_KEY": "from-the-test", "HCODEX_PROXY_URL": "http://127.0.0.1:9/v1"})["env"]
        self.assertEqual(env["OPENAI_API_KEY"], "from-the-test")
        self.assertEqual(env["HCODEX_PROXY_URL"], "http://127.0.0.1:9/v1")
        self.assertNotIn("HCODEX_PROXY_API_KEY", env)
        self.assertNotIn("CODEX_API_KEY", env)

    def test_HL18_sandbox_env_extra_sets_and_none_removes(self):
        """In `env(extra)` a value sets or replaces a variable and None removes it, also one the sandbox itself sets."""
        env = self.sandbox_env({"HCODEX_LIB_UNIT_MARK": None, "HCODEX_LIB_UNIT_NEW": "1", "CODEX_HOME": None, "NO_PROXY": "other", "HCODEX_LIB_UNIT_ABSENT": None})["env"]
        self.assertNotIn("HCODEX_LIB_UNIT_MARK", env)
        self.assertNotIn("HCODEX_LIB_UNIT_ABSENT", env)
        self.assertNotIn("CODEX_HOME", env)
        self.assertEqual(env["HCODEX_LIB_UNIT_NEW"], "1")
        self.assertEqual(env["NO_PROXY"], "other")

    def test_HL19_userprofile_mirrors_home_on_windows(self):
        """On Windows USERPROFILE always equals HOME (the sandbox's, a test's own, or the sandbox's again when a test removes HOME); elsewhere it is left alone."""
        got = self.sandbox_env(windows=True, env={"USERPROFILE": "C:/Users/real"})
        self.assertEqual(got["env"]["USERPROFILE"], got["userhome"])
        self.assertEqual(got["env"]["HOME"], got["userhome"])
        got = self.sandbox_env({"HOME": "X:/elsewhere", "USERPROFILE": "X:/ignored"}, windows=True, env={"USERPROFILE": "C:/Users/real"})
        self.assertEqual((got["env"]["HOME"], got["env"]["USERPROFILE"]), ("X:/elsewhere", "X:/elsewhere"))
        got = self.sandbox_env({"HOME": None}, windows=True, env={"USERPROFILE": "C:/Users/real"})
        self.assertNotIn("HOME", got["env"])
        self.assertEqual(got["env"]["USERPROFILE"], got["userhome"])
        got = self.sandbox_env(windows=False, env={"USERPROFILE": "C:/Users/real"})
        self.assertEqual(got["env"]["USERPROFILE"], "C:/Users/real")
        self.assertEqual(got["env"]["HOME"], got["userhome"])


class Provider(LibCase):
    def provider(self, **kwargs) -> MockProvider:
        provider = MockProvider(**kwargs)
        self.addCleanup(provider.close)
        return provider

    def http(self, method: str, url: str, body=None, headers: dict | None = None):
        """One request without any proxy; returns (status, headers, body bytes), also for 4xx and 5xx."""
        data = body if isinstance(body, bytes) or body is None else json.dumps(body).encode()
        request = urllib.request.Request(url, data=data, method=method, headers=headers or {})
        try:
            with DIRECT.open(request, timeout=20) as response:
                return response.status, response.headers, response.read()
        except urllib.error.HTTPError as error:
            with error:
                return error.code, error.headers, error.read()

    def text_of(self, body: bytes) -> str:
        """The assistant text of a streamed reply."""
        for name, data in events(body):
            if name == "response.output_item.done" and data["item"]["type"] == "message":
                return data["item"]["content"][0]["text"]
        return ""

    def test_HL20_provider_listens_on_loopback_only(self):
        """A MockProvider serves `http://127.0.0.1:<its own port>/v1`, and two providers never share a port."""
        first, second = self.provider(), self.provider()
        self.assertRegex(first.base_url, r"^http://127\.0\.0\.1:\d+/v1$")
        self.assertNotEqual(first.base_url, second.base_url)
        self.assertEqual(first._server.server_address[0], "127.0.0.1")
        self.assertEqual(first.requests, [])

    def test_HL21_scripted_replies_are_played_in_order(self):
        """Each POST /responses gets the next scripted reply, whatever it is: text, a tool call, an HTTP error."""
        provider = self.provider(replies=[say("one"), call("shell", {"command": "ls"}, "c9"), http_error(500, "boom"), say("four")])
        url = provider.base_url + "/responses"
        status, headers, body = self.http("POST", url, {"n": 1})
        self.assertEqual((status, headers["content-type"], self.text_of(body)), (200, "text/event-stream", "one"))
        self.assertEqual(int(headers["content-length"]), len(body))
        status, _headers, body = self.http("POST", url, {"n": 2})
        self.assertEqual(events(body)[1][1]["item"]["call_id"], "c9")
        status, headers, body = self.http("POST", url, {"n": 3})
        self.assertEqual((status, headers["content-type"]), (500, "application/json"))
        self.assertEqual(json.loads(body)["error"]["message"], "boom")
        status, _headers, body = self.http("POST", url, {"n": 4})
        self.assertEqual(self.text_of(body), "four")
        self.assertEqual(provider.turns(), [{"n": 1}, {"n": 2}, {"n": 3}, {"n": 4}])

    def test_HL22_default_reply_answers_when_the_script_runs_out(self):
        """After the last scripted reply every further turn gets the default: `pong`, or the `default` the test passed."""
        provider = self.provider(replies=[say("scripted")])
        url = provider.base_url + "/responses"
        self.assertEqual([self.text_of(self.http("POST", url, {})[2]) for _ in range(3)], ["scripted", "pong", "pong"])
        custom = self.provider(default=lambda body: say("default saw " + body["model"]))
        self.assertEqual(self.text_of(self.http("POST", custom.base_url + "/responses", {"model": "m1"})[2]), "default saw m1")
        fixed = self.provider(default=http_error(503, "down"))
        self.assertEqual([self.http("POST", fixed.base_url + "/responses", {})[0] for _ in range(2)], [503, 503])

    def test_HL23_callable_replies_receive_the_request_body(self):
        """A scripted reply that is a function is called with the parsed request body and its result is sent."""
        seen = []

        def echo(body):
            seen.append(body)
            return say("you sent " + body["input"][0]["content"])

        provider = self.provider(replies=[echo, say("plain")])
        sent = {"model": "mock-model", "input": [{"role": "user", "content": "hi"}], "stream": True}
        self.assertEqual(self.text_of(self.http("POST", provider.base_url + "/responses", sent)[2]), "you sent hi")
        self.assertEqual(seen, [sent])
        self.assertEqual(self.text_of(self.http("POST", provider.base_url + "/responses", {})[2]), "plain")
        self.assertEqual(len(seen), 1)

    def test_HL24_unknown_paths_answer_404_and_use_no_reply(self):
        """A GET or POST to a path the provider does not serve gets a JSON 404, is recorded, and leaves the scripted replies untouched."""
        provider = self.provider(replies=[say("kept")])
        status, headers, body = self.http("GET", provider.base_url + "/files")
        self.assertEqual((status, headers["content-type"]), (404, "application/json"))
        self.assertEqual(json.loads(body)["error"]["message"], "not found")
        status, _headers, body = self.http("POST", provider.base_url + "/chat/completions", {"messages": []})
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(body)["error"]["message"], "not found")
        self.assertEqual(provider.turns(), [])
        self.assertEqual([r["path"] for r in provider.posts()], ["/v1/chat/completions"])
        self.assertEqual(provider.posts()[0]["body"], {"messages": []})
        self.assertEqual([(r["method"], r["path"]) for r in provider.requests], [("GET", "/v1/files"), ("POST", "/v1/chat/completions")])
        self.assertEqual(self.text_of(self.http("POST", provider.base_url + "/responses", {})[2]), "kept")

    def test_HL25_a_body_that_is_not_json_is_recorded_as_unparsed(self):
        """A POST whose body is not JSON is still answered, and recorded as `{"_unparsed": <its first 200 bytes>}`."""
        provider = self.provider(replies=[say("still answered")])
        raw = b"model=x&input=" + b"z" * 300
        status, _headers, body = self.http("POST", provider.base_url + "/responses", raw)
        self.assertEqual((status, self.text_of(body)), (200, "still answered"))
        self.assertEqual(provider.turns(), [{"_unparsed": raw[:200].decode("latin-1")}])
        self.http("POST", provider.base_url + "/responses", b"")
        self.assertEqual(provider.turns()[1], {"_unparsed": ""})

    def test_HL26_reply_headers_are_sent(self):
        """The headers of a Reply reach the client next to content-type and content-length."""
        provider = self.provider(replies=[
            http_error(429, "slow down", "rate_limit_exceeded", {"Retry-After": "7", "x-request-id": "req-1"}),
            Reply(202, b"raw", "text/plain", {"X-Custom": "yes"}),
        ])
        status, headers, body = self.http("POST", provider.base_url + "/responses", {})
        self.assertEqual((status, headers["Retry-After"], headers["x-request-id"]), (429, "7", "req-1"))
        self.assertEqual(headers["content-type"], "application/json")
        self.assertEqual(int(headers["content-length"]), len(body))
        status, headers, body = self.http("POST", provider.base_url + "/responses", {})
        self.assertEqual((status, headers["X-Custom"], headers["content-type"], body), (202, "yes", "text/plain", b"raw"))

    def test_HL27_requests_are_recorded_with_lower_cased_headers(self):
        """Every request is recorded with its method, path, parsed body, arrival time and lower-cased header names."""
        provider = self.provider()
        self.http("POST", provider.base_url + "/responses?trace=1", {"model": "m"}, {"Authorization": "Bearer test-key", "X-Mixed-Case": "v", "Content-Type": "application/json"})
        self.assertEqual(len(provider.requests), 1)
        request = provider.requests[0]
        self.assertEqual((request["method"], request["path"], request["body"]), ("POST", "/v1/responses?trace=1", {"model": "m"}))
        self.assertEqual(request["headers"]["authorization"], "Bearer test-key")
        self.assertEqual(request["headers"]["x-mixed-case"], "v")
        self.assertNotIn("Authorization", request["headers"])
        self.assertIsInstance(request["at"], float)
        self.assertEqual(provider.posts(), [request])
        self.assertEqual(provider.gets(), [])

    def test_HL28_gets_ignores_the_query_string(self):
        """`gets()` finds GET /models with or without a query string, `gets(suffix)` any other GET path, and neither counts a POST."""
        provider = self.provider()
        self.http("GET", provider.base_url + "/models")
        self.http("GET", provider.base_url + "/models?client_version=0.1.6&x=/other")
        self.http("GET", provider.base_url + "/other?next=/models")
        self.http("POST", provider.base_url + "/models", {})
        self.assertEqual([r["path"] for r in provider.gets()], ["/v1/models", "/v1/models?client_version=0.1.6&x=/other"])
        self.assertEqual([r["path"] for r in provider.gets("/other")], ["/v1/other?next=/models"])
        self.assertEqual(provider.gets("/nothing"), [])
        self.assertTrue(all(r["body"] is None for r in provider.gets()))
        self.assertEqual(len(provider.posts()), 1)

    def test_HL29_models_are_listed_in_the_openai_shape(self):
        """GET /models (with or without a query) lists the ids as OpenAI model objects in the given order, and passes full entries through unchanged."""
        full = {"id": "big", "object": "model", "owned_by": "lab", "context_window": 400000}
        provider = self.provider(models=("small", full, "other"))
        for suffix in ("/models", "/models?client_version=1"):
            with self.subTest(suffix=suffix):
                status, headers, body = self.http("GET", provider.base_url + suffix)
                self.assertEqual((status, headers["content-type"]), (200, "application/json"))
                self.assertEqual(json.loads(body), {"object": "list", "data": [
                    {"id": "small", "object": "model", "owned_by": "mock"}, full, {"id": "other", "object": "model", "owned_by": "mock"},
                ]})
        default = self.provider()
        self.assertEqual([m["id"] for m in json.loads(self.http("GET", default.base_url + "/models")[2])["data"]], ["mock-model"])
        self.assertEqual(provider.turns(), [])

    def test_HL30_a_failing_model_list_answers_its_status(self):
        """With `models_status` set, GET /models answers that status with a JSON error while turns are still served."""
        provider = self.provider(models_status=503)
        status, headers, body = self.http("GET", provider.base_url + "/models")
        self.assertEqual((status, headers["content-type"]), (503, "application/json"))
        self.assertEqual(json.loads(body)["error"]["message"], "models unavailable")
        self.assertEqual(self.text_of(self.http("POST", provider.base_url + "/responses", {})[2]), "pong")
        self.assertEqual(len(provider.gets()), 1)

    def test_HL31_a_closed_provider_refuses_connections(self):
        """After `close()` nothing listens on the provider's port any more."""
        provider = MockProvider()
        self.assertEqual(self.http("GET", provider.base_url + "/models")[0], 200)
        provider.close()
        with self.assertRaises(OSError):
            self.http("GET", provider.base_url + "/models")

    def test_HL32_the_library_needs_no_binary_to_import(self):
        """Importing harness_lib starts nothing and only names the binary: HCODEX_BIN when set, else `hcodex` on PATH, else ~/.hcodex/bin/hcodex."""
        code = (
            "import json, os, sys\n"
            "sys.path.insert(0, sys.argv[1])\n"
            "import harness_lib\n"
            "print(json.dumps({'bin': harness_lib.BIN, 'fallback': os.path.expanduser('~/.hcodex/bin/hcodex')}))\n"
        )
        empty = self.scratch()
        base = {k: v for k, v in os.environ.items() if k.upper() not in ("HCODEX_BIN", "PATH")}
        chosen = os.path.join(empty, "does-not-exist", "hcodex")
        for env, expected in ((dict(base, PATH=empty, HCODEX_BIN=chosen), chosen), (dict(base, PATH=empty), None)):
            with self.subTest(hcodex_bin=env.get("HCODEX_BIN")):
                done = subprocess.run([sys.executable, "-c", code, HERE], cwd=empty, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
                self.assertEqual(done.returncode, 0, done.stderr)
                got = json.loads(done.stdout)
                self.assertEqual(got["bin"], expected or got["fallback"])
        self.assertEqual(os.listdir(empty), [])
        self.assertTrue(harness_lib.BIN)

    def test_HL33_a_filter_that_matches_nothing_is_an_error(self):
        """`run.py -k <text>` exits with 2 and names the text when no test matches it, even next to a filter that does: a renamed area must not turn a check into a run of nothing."""
        for filters, code in ((["ZZ-NOPE"], 2), (["HL-32", "ZZ-NOPE"], 2), (["HL-32"], 0)):
            with self.subTest(filters=filters):
                args = [arg for text in filters for arg in ("-k", text)]
                done = subprocess.run([sys.executable, os.path.join(HERE, "run.py"), "--list", *args], stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", timeout=120)
                self.assertEqual(done.returncode, code, done.stdout + done.stderr)
                self.assertEqual("ZZ-NOPE" in done.stderr, code == 2)
