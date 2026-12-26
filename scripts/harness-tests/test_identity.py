"""ID: the binary is hcodex, keeps its own home, and defaults to the local proxy."""

import os
import shutil
import tempfile
import unittest

from harness_lib import WINDOWS, HarnessTest, test_root_dir

NO_FAKE_HOME = "hcodex finds the home through the shell folder API on Windows, not USERPROFILE: a no-config run would use the real ~/.hcodex"


class Identity(HarnessTest):
    def default_run(self, extra_env=None):
        """A turn with no config at all: only HOME and HCODEX_PROXY_URL are set."""
        provider = self.provider(models=("claude-sonnet-5.5", "other-model"))
        sandbox = self.sandbox()
        home = tempfile.mkdtemp(prefix="hcodex-home-", dir=test_root_dir())
        self.addCleanup(shutil.rmtree, home, True)
        env = {"CODEX_HOME": None, "HOME": home, "HCODEX_PROXY_URL": provider.base_url, **(extra_env or {})}
        result = sandbox.exec("Reply with exactly: pong", env=env)
        return provider, home, result

    def test_ID01_binary_runs(self):
        """The binary starts and prints a version."""
        code, output = self.sandbox().run("--version")
        self.assertEqual(code, 0, output)
        self.assertRegex(output, r"\d+\.\d+\.\d+")

    def test_ID09_help_names_the_binary_the_user_runs(self):
        """`hcodex --help` and the help of its subcommands write the command as `hcodex`, not `codex`."""
        code, root = self.sandbox().run("--help")
        self.assertEqual(code, 0, root)
        self.assertIn("Usage: hcodex [OPTIONS] [PROMPT]", root)
        self.assertIn("hcodex [OPTIONS] <COMMAND> [ARGS]", root)
        # It names itself first. The description credits the Codex CLI it is a fork of, so those
        # words do appear; what is gone is upstream's heading, "Codex CLI" on a line of its own.
        self.assertTrue(root.startswith("hcodex"), root[:200])
        self.assertNotRegex(root, r"(?m)^Codex CLI$", root[:200])
        for args, usage in (
            (("exec", "--help"), "Usage: hcodex exec"),
            (("plugin", "--help"), "Usage: hcodex plugin"),
            (("plugin", "marketplace", "add", "--help"), "Usage: hcodex plugin marketplace add"),
            (("mcp", "add", "--help"), "Usage: hcodex mcp add"),
        ):
            code, text = self.sandbox().run(*args)
            self.assertEqual(code, 0, text)
            self.assertIn(usage, text, f"{' '.join(args)}:\n{text[:400]}")
            self.assertNotRegex(text, r"(?m)^Usage: codex\b", text[:400])

    def test_ID10_a_wrong_argument_points_at_hcodex(self):
        """The error for an unknown option names `hcodex` in its usage line and its `--help` hint."""
        code, text = self.sandbox().run("--no-such-option")
        self.assertNotEqual(code, 0, text)
        self.assertIn("Usage: hcodex", text)
        self.assertNotRegex(text, r"(?m)^Usage: codex\b", text)

    def test_ID11_no_subcommand_help_still_says_codex(self):
        """Every subcommand `--help` lists, at every depth, writes its usage with `hcodex`."""
        box = self.sandbox()
        seen, queue = [], [()]
        while queue:
            path = queue.pop()
            code, text = box.run(*path, "--help")
            where = " ".join(("hcodex",) + path + ("--help",))
            self.assertEqual(code, 0, f"{where}:\n{text[:400]}")
            seen.append(path)
            lines = text.splitlines()
            starts = [n for n, line in enumerate(lines) if line.startswith("Usage:")]
            self.assertTrue(starts, f"{where} has no usage line:\n{text[:400]}")
            for line in lines[starts[0]:]:
                if not line.strip():
                    break
                words = line.removeprefix("Usage:").split()
                self.assertEqual(words[:1], ["hcodex"], f"{where}: {line!r}")
            if "Commands:" in lines and len(path) < 6:
                for line in lines[lines.index("Commands:") + 1:]:
                    if not line.strip():
                        break
                    # A wrapped description continues further in; a command starts at two spaces.
                    if line.startswith("  ") and not line.startswith("   "):
                        name = line.split()[0]
                        if name != "help":
                            queue.append(path + (name,))
        self.assertGreater(len(seen), 20, seen)

    @unittest.skipIf(WINDOWS, NO_FAKE_HOME)
    def test_ID02_default_home_is_dot_hcodex(self):
        """Without CODEX_HOME the state goes to ~/.hcodex and ~/.codex is never created."""
        _provider, home, result = self.default_run()
        self.assertEqual(result.last_message.strip(), "pong", result.output)
        self.assertTrue(os.path.isdir(os.path.join(home, ".hcodex")), os.listdir(home))
        self.assertFalse(os.path.exists(os.path.join(home, ".codex")), "hcodex created ~/.codex")

    @unittest.skipIf(WINDOWS, NO_FAKE_HOME)
    def test_ID03_default_provider_is_local_proxy(self):
        """With no config the turn goes to the built-in `local-proxy` provider at HCODEX_PROXY_URL."""
        provider, _home, result = self.default_run()
        self.assertIn("provider: local-proxy", result.output)
        self.assertEqual(len(provider.turns()), 1, result.output)

    @unittest.skipIf(WINDOWS, NO_FAKE_HOME)
    def test_ID04_default_model_on_local_proxy(self):
        """The default model on `local-proxy` is claude-sonnet-5.5."""
        provider, _home, result = self.default_run()
        self.assertEqual([t["model"] for t in provider.turns()], ["claude-sonnet-5.5"], result.output)

    @unittest.skipIf(WINDOWS, NO_FAKE_HOME)
    def test_ID05_proxy_api_key_is_sent_as_bearer(self):
        """HCODEX_PROXY_API_KEY is sent to the local proxy as a bearer token."""
        provider, _home, result = self.default_run({"HCODEX_PROXY_API_KEY": "test-key-123"})
        self.assertEqual(provider.posts()[0]["headers"].get("authorization"), "Bearer test-key-123", result.output)

    @unittest.skipIf(WINDOWS, NO_FAKE_HOME)
    def test_ID06_no_auth_header_without_key(self):
        """Without HCODEX_PROXY_API_KEY no Authorization header reaches the local proxy."""
        provider, _home, result = self.default_run()
        self.assertNotIn("authorization", provider.posts()[0]["headers"], result.output)

    def test_ID12_the_shared_background_server_is_off_by_default(self):
        """`daemon_auto_start` is off on a clean home. On, hcodex wants OpenAI's standalone package before its first screen and exits without it."""
        for asked, expected in (((), "false"), (("--enable", "daemon_auto_start"), "true")):
            with self.subTest(asked=asked):
                code, text = self.sandbox().run("features", "list", *asked)
                self.assertEqual(code, 0, text)
                rows = [line.split() for line in text.splitlines() if line.startswith("daemon_auto_start ")]
                self.assertEqual([row[-1] for row in rows], [expected], text)

    def test_ID07_codex_home_is_respected(self):
        """CODEX_HOME moves all state: the session is recorded under it."""
        _provider, sandbox = self.single()
        result = sandbox.exec("Reply with exactly: pong")
        self.assertEqual(result.returncode, 0, result.output)
        rollouts = [
            name
            for _dir, _subdirs, files in os.walk(os.path.join(sandbox.home, "sessions"))
            for name in files
            if name.startswith("rollout-")
        ]
        self.assertEqual(len(rollouts), 1, f"expected one recorded session under CODEX_HOME, found {rollouts}")

    def test_ID08_banner_is_branded_hcodex(self):
        """The exec banner says hcodex, not OpenAI Codex."""
        _provider, sandbox = self.single()
        result = sandbox.exec("Reply with exactly: pong")
        self.assertIn("hcodex", result.output)
        self.assertNotIn("OpenAI Codex", result.output)
