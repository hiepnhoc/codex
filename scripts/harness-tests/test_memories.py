"""MM: memories (`features.memories`, off by default), and what the harness changes so that
the upstream pipeline works on a provider that is not OpenAI's, and on Windows.

Upstream: after a turn, old sessions are summarised in the background and a locked-down
sub-agent (cwd = the memory root, approval `never`) consolidates the summaries into
`memory_summary.md`, which every later session receives in its instructions.

- Off by default: no memory directory, no extra request.
- A `memory_summary.md` in the memory root reaches the model.
- The consolidation agent runs on the session's model when the provider does not list
  `gpt-6.1-terra` (upstream's default, whatever the provider), on `gpt-6.1-terra` when it
  does, and on `[memories] consolidation_model` when that is set.
- A full-access session's agent writes the summary and the job ends `done`.
- A summary written with a byte-order mark (what Windows PowerShell 5.1 writes) is accepted
  and stored without it.
- Windows without the sandbox backend: a sandboxed session sends no consolidation request,
  because that agent would be refused every command and every patch.

The extraction request (phase 1) needs a session that has been idle for an hour, so its model
choice is covered by the Rust unit tests only (`memories/write/src/hcodex_tests.rs`).
"""

import glob
import os
import sqlite3
import time
import unittest

from harness_lib import WINDOWS, HarnessTest, call, output_for, say, system_texts, user_texts

MEMORIES_ON = "[features]\nmemories = true\n"
# `apply_patch` is a function only for a model the provider lists: pin the agent to one, so
# the tests that script its patch do not depend on which model the harness would pick.
AGENT_ON_SESSION_MODEL = '[memories]\nconsolidation_model = "mock-model"\n'
SUMMARY_LINES = [
    "v1",
    "",
    "## User Profile",
    "Works on the billing service.",
    "",
    "## User preferences",
    "Tests are written with pytest.",
    "",
    "## General Tips",
    "The staging database listens on port 4711.",
    "",
    "## What's in Memory",
    "Nothing else yet.",
]
SUMMARY = "\n".join(SUMMARY_LINES) + "\n"
BOM = "\ufeff"


def add_summary_patch(first_line_prefix: str = "") -> str:
    lines = [first_line_prefix + SUMMARY_LINES[0], *SUMMARY_LINES[1:]]
    body = "".join(f"+{line}\n" for line in lines)
    return f"*** Begin Patch\n*** Add File: memory_summary.md\n{body}*** End Patch\n"


def is_consolidation(body: dict) -> bool:
    return any("memory_summary.md" in text for text in user_texts(body))


def consolidation_requests(provider) -> list[dict]:
    return [body for body in provider.turns() if is_consolidation(body)]


def scripted_agent(patch: str):
    """Replies for both the session ("ok") and the consolidation agent (one patch, then done)."""

    def reply(body):
        if not is_consolidation(body):
            return say("ok")
        if output_for(body, "mem-1") is None:
            return call("apply_patch", {"input": patch}, "mem-1")
        return say("done")

    return reply


def wait_until(probe, timeout: float = 60, step: float = 0.5):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = probe()
        if value:
            return value
        time.sleep(step)
    return probe()


def consolidation_job(home: str):
    """`(status, last_error)` of the global consolidation job, None while there is none."""
    for path in glob.glob(os.path.join(home, "memories*.sqlite")):
        try:
            connection = sqlite3.connect(path, timeout=5)
            try:
                row = connection.execute(
                    "select status, coalesce(last_error, '') from jobs where kind like '%consolidate%'"
                ).fetchone()
            finally:
                connection.close()
        except sqlite3.Error:
            continue
        if row:
            return row
    return None


def finished_job(home: str):
    job = consolidation_job(home)
    return job if job and job[0] != "running" else None


def memory_roots(home: str) -> list[str]:
    """The memory directories of a home (`memories*.sqlite` state files are not one)."""
    return [path for path in glob.glob(os.path.join(home, "memories*")) if os.path.isdir(path)]


def memory_files(home: str, name: str = "memory_summary.md") -> list[str]:
    return [path for root in memory_roots(home) for path in glob.glob(os.path.join(root, name))]


class Memories(HarnessTest):
    def session(self, config_extra: str = "", sandbox_mode: str = "danger-full-access", **provider_kwargs):
        """One app-server turn with memories on; the server stays up for the background job."""
        provider_kwargs.setdefault("default", say("ok"))
        provider, sandbox = self.single(config_extra=MEMORIES_ON + config_extra, **provider_kwargs)
        server = sandbox.app_server()
        server.initialize()
        thread = server.request(
            "thread/start", {"cwd": sandbox.cwd, "approvalPolicy": "never", "sandbox": sandbox_mode}
        )["thread"]["id"]
        server.turn(thread, "hi")
        return provider, sandbox

    def test_MM01_memories_are_off_by_default(self):
        """Without `features.memories` a turn creates no memory directory and sends one request."""
        provider, sandbox = self.single(default=say("ok"))
        result = sandbox.exec("hi")
        self.assertEqual(result.returncode, 0, result.output[-800:])
        time.sleep(3)
        self.assertEqual(len(provider.turns()), 1, [user_texts(body)[-1:] for body in provider.turns()])
        self.assertEqual(memory_roots(sandbox.home), [])

    def test_MM02_the_summary_reaches_the_model(self):
        """A `memory_summary.md` in the memory root is part of the instructions of a new session."""
        provider, sandbox = self.single(config_extra=MEMORIES_ON, default=say("ok"))
        sandbox.write("memories_v2/memory_summary.md", SUMMARY)
        result = sandbox.exec("hi")
        self.assertEqual(result.returncode, 0, result.output[-800:])
        session = [body for body in provider.turns() if not is_consolidation(body)]
        self.assertEqual(len(session), 1, [user_texts(body)[-1:] for body in provider.turns()])
        instructions = "\n".join(system_texts(session[0]))
        self.assertIn("The staging database listens on port 4711.", instructions)

    def test_MM03_consolidation_runs_on_the_session_model_when_the_provider_has_no_openai_model(self):
        """The consolidation agent's request names the session's model when the provider does not list `gpt-6.1-terra`."""
        provider, _sandbox = self.session(models=("mock-model",))
        requests = wait_until(lambda: consolidation_requests(provider))
        self.assertTrue(requests, "no consolidation request was sent")
        self.assertEqual(requests[0].get("model"), "mock-model")

    def test_MM04_consolidation_keeps_the_strong_default_when_the_provider_lists_it(self):
        """A provider that serves `gpt-6.1-terra` next to the session's model gets the consolidation request on `gpt-6.1-terra`."""
        provider, _sandbox = self.session(models=("mock-model", "gpt-6.1-terra"))
        requests = wait_until(lambda: consolidation_requests(provider))
        self.assertTrue(requests, "no consolidation request was sent")
        self.assertEqual(requests[0].get("model"), "gpt-6.1-terra")

    def test_MM05_a_configured_consolidation_model_wins(self):
        """`[memories] consolidation_model` is the model of the consolidation request, listed by the provider or not."""
        provider, _sandbox = self.session(
            config_extra='[memories]\nconsolidation_model = "picked-by-hand"\n',
            models=("mock-model", "gpt-6.1-terra"),
        )
        requests = wait_until(lambda: consolidation_requests(provider))
        self.assertTrue(requests, "no consolidation request was sent")
        self.assertEqual(requests[0].get("model"), "picked-by-hand")

    def test_MM06_a_full_access_session_gets_its_summary_written(self):
        """The consolidation agent of a full-access session writes `memory_summary.md` in the memory root and the job ends `done`."""
        provider, sandbox = self.session(AGENT_ON_SESSION_MODEL, default=scripted_agent(add_summary_patch()))
        job = wait_until(lambda: finished_job(sandbox.home))
        results = [output_for(body, "mem-1") for body in consolidation_requests(provider)]
        self.assertEqual(job, ("done", ""), results)
        files = memory_files(sandbox.home)
        self.assertEqual(len(files), 1, files)
        with open(files[0], "rb") as f:
            self.assertEqual(f.read().replace(b"\r\n", b"\n"), SUMMARY.encode())

    def test_MM07_a_summary_written_with_a_byte_order_mark_is_accepted(self):
        """A summary that starts with a byte-order mark (Windows PowerShell 5.1) is stored without it and the job ends `done`, not `failed_invalid_artifacts`."""
        provider, sandbox = self.session(AGENT_ON_SESSION_MODEL, default=scripted_agent(add_summary_patch(BOM)))
        job = wait_until(lambda: finished_job(sandbox.home))
        results = [output_for(body, "mem-1") for body in consolidation_requests(provider)]
        self.assertEqual(job, ("done", ""), results)
        files = memory_files(sandbox.home)
        self.assertEqual(len(files), 1, files)
        with open(files[0], "rb") as f:
            self.assertEqual(f.read()[:3], b"v1\n")

    @unittest.skipUnless(WINDOWS, "the rule is about Windows without its sandbox backend")
    def test_MM08_windows_without_sandbox_sends_no_request_for_a_sandboxed_session(self):
        """Windows, sandbox backend off: a read-only session starts no consolidation agent (it would be refused every command and patch), and leaves the job unclaimed."""
        provider, sandbox = self.session(sandbox_mode="read-only")
        time.sleep(10)
        self.assertEqual(len(consolidation_requests(provider)), 0, "a consolidation agent was started")
        self.assertIsNone(consolidation_job(sandbox.home))
