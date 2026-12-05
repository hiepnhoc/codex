"""AS (continued): what the desktop app's transcript UI relies on.

The Thinking blocks, the plan checklist and the Tasks pane (hcodex-app, 05/12/2026) read
timestamps and plan events from app-server. These tests pin that contract, plus the two
Windows conventions the app's Terminal and Changes tabs depend on.
"""

import base64
import os
import sys
import unittest

from harness_lib import HarnessTest, call, provider_toml, say

CODE = {"approvalPolicy": "on-request", "sandbox": "workspace-write"}
WINDOWS = sys.platform == "win32"
POWERSHELL = "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"


def b64(text: str) -> str:
    return base64.b64encode(text.encode()).decode()


class AppUiContract(HarnessTest):
    def setup(self, replies=(), config_extra: str = ""):
        a = self.provider(models=("a-model",), replies=replies)
        sandbox = self.sandbox(f'model_provider = "a"\nmodel = "a-model"\n{config_extra}\n' + provider_toml("a", a.base_url))
        server = sandbox.app_server()
        server.initialize()
        return a, sandbox, server

    def start(self, server, sandbox, **params) -> str:
        return server.request("thread/start", {"cwd": sandbox.cwd, **CODE, **params})["thread"]["id"]

    def test_AS36_plan_updates_are_delivered_as_steps_with_status(self):
        """`turn/plan/updated` carries each step with pending / inProgress / completed (the app's checklist)."""
        plan = [
            {"step": "write the file", "status": "in_progress"},
            {"step": "list the folder", "status": "pending"},
            {"step": "answer", "status": "pending"},
        ]
        _a, sandbox, server = self.setup(
            replies=[call("update_plan", {"explanation": "three steps", "plan": plan}, "plan-1"), say("done")],
            config_extra="[tools.update_plan]\nenabled = true\n",
        )
        thread = self.start(server, sandbox)
        server.turn(thread, "plan it")
        updates = server.notes("turn/plan/updated")
        self.assertTrue(updates, "no turn/plan/updated notification")
        steps = updates[-1]["plan"]
        self.assertEqual([s["step"] for s in steps], [s["step"] for s in plan])
        self.assertEqual([s["status"] for s in steps], ["inProgress", "pending", "pending"])
        self.assertEqual(updates[-1]["threadId"], thread)
        self.assertTrue(updates[-1].get("turnId"))

    def test_AS37_plan_tool_is_absent_unless_enabled(self):
        """Without `[tools.update_plan] enabled = true` the model is not offered `update_plan` (why the checklist can stay dark)."""
        a, sandbox, server = self.setup()
        server.turn(self.start(server, sandbox), "hi")
        tools = [t.get("name") for t in a.turns()[0].get("tools", []) if isinstance(t, dict)]
        self.assertNotIn("update_plan", tools)

    def test_AS38_history_items_carry_timestamps(self):
        """`thread/read {includeTurns}` items have `startedAtMs`/`completedAtMs`, so a resumed transcript keeps its durations."""
        _a, sandbox, server = self.setup(replies=[say("stamped-5521")])
        thread = self.start(server, sandbox)
        server.turn(thread, "say it")
        turns = server.request("thread/read", {"threadId": thread, "includeTurns": True})["thread"]["turns"]
        items = [i for t in turns for i in t.get("items", [])]
        self.assertTrue(items, turns)
        stamped = [i for i in items if isinstance(i.get("startedAtMs"), int) and isinstance(i.get("completedAtMs"), int)]
        self.assertTrue(stamped, [{k: i.get(k) for k in ("type", "startedAtMs", "completedAtMs")} for i in items])
        for i in stamped:
            self.assertGreater(i["startedAtMs"], 0, i)
            self.assertGreaterEqual(i["completedAtMs"], i["startedAtMs"], i)

    @unittest.skipUnless(WINDOWS, "Windows conventions of the app")
    def test_AS39_command_exec_takes_a_forward_slash_program_on_windows(self):
        """On Windows `command/exec` finds a program given with forward slashes (how the app launches Git Bash)."""
        _a, sandbox, server = self.setup()
        result = server.request(
            "command/exec",
            {"command": [POWERSHELL, "-NoProfile", "-Command", "Write-Output fwd-slash-7731"], "cwd": sandbox.cwd,
             "timeoutMs": 15000, "outputBytesCap": 200000},
        )
        self.assertEqual(result["exitCode"], 0, result)
        self.assertIn("fwd-slash-7731", result["stdout"])

    @unittest.skipUnless(WINDOWS, "Windows conventions of the app")
    def test_AS40_powershell_pty_round_trip_on_windows(self):
        """On Windows the Terminal tab opens PowerShell in a pty: typed input echoes back and kill ends it."""
        _a, sandbox, server = self.setup()
        handle = "term-win"
        server.request("process/spawn", {
            "command": ["powershell.exe", "-NoLogo"], "processHandle": handle, "cwd": sandbox.cwd, "tty": True,
            "streamStdin": True, "streamStdoutStderr": True, "outputBytesCap": None, "timeoutMs": None,
            "env": {"TERM": "xterm-256color"}, "size": {"rows": 24, "cols": 80},
        })
        server.request("process/writeStdin", {"processHandle": handle, "deltaBase64": b64("echo TERM_$((1+1))_OK\n"), "closeStdin": False})
        server.wait_for(
            "process/outputDelta",
            lambda p: p.get("processHandle") == handle and b"TERM_2_OK" in base64.b64decode(p.get("deltaBase64", "")),
            timeout=20,
        )
        server.request("process/kill", {"processHandle": handle})
        server.wait_for("process/exited", lambda p: p.get("processHandle") == handle, timeout=10)
