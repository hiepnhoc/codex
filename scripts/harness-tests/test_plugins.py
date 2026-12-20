"""PL: plugins. What a marketplace on disk, an installed plugin and its hooks do to a session.

A plugin is a folder with `.codex-plugin/plugin.json` that can bring skills, MCP servers and
hooks. hcodex installs one from a marketplace into `<home>/plugins/cache/<marketplace>/<plugin>/
<version>`. These tests use a marketplace in the throwaway folder of the test (no git, no
network) and a mock provider:

- Adding a local marketplace and installing from it only writes inside the test home.
- An installed, enabled plugin's skill is listed for the model and its MCP tools are offered;
  a disabled or removed plugin contributes neither.
- A plugin's hook is code from somewhere else: it does not run until the user approved it,
  and a change of the plugin's files withdraws the approval. `scripts/hc-approve-hooks.sh`
  does that approval by hand; the tests do it the same way, through the app-server.
- `plugin/list` of the app-server reports what the desktop app's Plugins page shows.
"""

import json
import os
import shutil
import subprocess
import sys
import unittest

from harness_lib import BIN, REPO, WINDOWS, HarnessTest, say, system_texts, tool_names

HERE = os.path.dirname(os.path.abspath(__file__))
FULL_ACCESS = "--dangerously-bypass-approvals-and-sandbox"
MARKET = "probe-market"
PLUGIN = "probe"
PLUGIN_ID = f"{PLUGIN}@{MARKET}"
SKILL_DESCRIPTION = "Kỹ năng đi kèm plugin kiểm thử."
BODY_MARK = "PLUGIN-SKILL-BODY-51c2"
ECHO_TOOL = "mcp__plugecho__echo"

# Appends the name of the hook event to a file next to this script: proof that a hook ran.
MARK_PY = (
    "import json, os, sys\n"
    "event = ''\n"
    "try:\n"
    "    event = json.load(sys.stdin).get('hook_event_name', '')\n"
    "except Exception:\n"
    "    pass\n"
    "with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'hook-ran.txt'), 'a') as f:\n"
    "    f.write(event + '\\n')\n"
)


def forward(path: str) -> str:
    return path.replace("\\", "/")


def skills_block(body: dict) -> str:
    for text in system_texts(body):
        if "<skills_instructions>" in text:
            return text
    return ""


class Plugins(HarnessTest):
    def market(self, sandbox, *, skill: bool = True, mcp: bool = False, hook: bool = False, version: str = "1.0.0") -> str:
        """Writes a marketplace with one plugin into the test folder; returns the marketplace folder."""
        market = os.path.join(sandbox.root, "market")
        root = os.path.join(market, "plugins", PLUGIN)
        sandbox.write(
            ".agents/plugins/marketplace.json",
            json.dumps({"name": MARKET, "plugins": [{"name": PLUGIN, "source": {"source": "local", "path": f"./plugins/{PLUGIN}"}}]}),
            base=market,
        )
        sandbox.write(
            ".codex-plugin/plugin.json",
            json.dumps({"name": PLUGIN, "version": version, "description": "Plugin kiểm thử"}, ensure_ascii=False),
            base=root,
        )
        if skill:
            sandbox.write(
                "skills/plug-skill/SKILL.md",
                f'---\nname: plug-skill\ndescription: "{SKILL_DESCRIPTION}"\n---\n\n{BODY_MARK}\n',
                base=root,
            )
        if mcp:
            server = {"command": forward(sys.executable), "args": [forward(os.path.join(HERE, "mcp_echo.py"))]}
            sandbox.write(".mcp.json", json.dumps({"mcpServers": {"plugecho": server}}), base=root)
        if hook:
            script = sandbox.write("mark.py", MARK_PY, base=sandbox.root)
            command = f'"{forward(sys.executable)}" "{forward(script)}"'
            if WINDOWS:
                # A hook runs in the session's shell, PowerShell on Windows: a quoted path is
                # only a string there until `&` calls it.
                command = "& " + command
            sandbox.write(
                "hooks/hooks.json",
                json.dumps({"hooks": {"UserPromptSubmit": [{"hooks": [{"type": "command", "command": command}]}]}}),
                base=root,
            )
        return market

    def installed(self, **plugin):
        """A home with the test plugin installed and enabled; returns (provider, sandbox, marketplace folder)."""
        provider, sandbox = self.single(default=say("ok"))
        market = self.market(sandbox, **plugin)
        self.run_ok(sandbox, "plugin", "marketplace", "add", market)
        self.run_ok(sandbox, "plugin", "add", PLUGIN_ID)
        return provider, sandbox, market

    def run_ok(self, sandbox, *args: str) -> str:
        code, output = sandbox.run(*args)
        self.assertEqual(code, 0, output[-800:])
        return output

    def first_request(self, provider, sandbox, *args: str) -> dict:
        before = len(provider.turns())
        result = sandbox.exec("hi", *args)
        self.assertEqual(result.returncode, 0, result.output[-800:])
        turns = provider.turns()
        self.assertGreater(len(turns), before, result.output[-800:])
        return turns[before]

    def config(self, sandbox) -> str:
        with open(os.path.join(sandbox.home, "config.toml"), encoding="utf-8") as f:
            return f.read()

    def hooks(self, server, sandbox) -> list[dict]:
        listed = server.request("hooks/list", {"cwds": [sandbox.cwd]})
        return [hook for entry in listed["data"] for hook in entry["hooks"]]

    def hook_runs(self, sandbox) -> list[str]:
        path = os.path.join(sandbox.root, "hook-ran.txt")
        if not os.path.exists(path):
            return []
        with open(path, encoding="utf-8") as f:
            return f.read().split()

    def approve(self, server, sandbox) -> list[dict]:
        """What `scripts/hc-approve-hooks.sh` does: trust the current content of every hook that waits."""
        waiting = [h for h in self.hooks(server, sandbox) if h["enabled"] and h["trustStatus"] in ("untrusted", "modified")]
        self.assertTrue(waiting, "no hook waits for approval")
        value = {h["key"]: {"trusted_hash": h["currentHash"]} for h in waiting}
        server.request(
            "config/batchWrite",
            {"edits": [{"keyPath": "hooks.state", "value": value, "mergeStrategy": "upsert"}], "reloadUserConfig": True},
        )
        return waiting

    # ------------------------------------------------------------------ marketplace and install

    def test_PL01_a_local_marketplace_is_added_without_git_or_network(self):
        """`plugin marketplace add <folder>` records the folder as a local source in the test home's config and lists its plugin as not installed."""
        _provider, sandbox = self.single(default=say("ok"))
        market = self.market(sandbox)
        output = self.run_ok(sandbox, "plugin", "marketplace", "add", market)
        self.assertIn(MARKET, output)
        config = self.config(sandbox)
        self.assertIn(f"[marketplaces.{MARKET}]", config)
        self.assertIn('source_type = "local"', config)
        listing = self.run_ok(sandbox, "plugin", "list")
        self.assertRegex(listing, rf"{PLUGIN_ID}\s+not installed")
        self.assertFalse(os.path.exists(os.path.join(sandbox.home, "plugins", "cache", MARKET)))

    def test_PL02_installing_copies_the_plugin_into_the_home_and_enables_it(self):
        """`plugin add <plugin>@<marketplace>` copies the plugin to `<home>/plugins/cache/<marketplace>/<plugin>/<version>` and writes `enabled = true`."""
        _provider, sandbox, _market = self.installed()
        cached = os.path.join(sandbox.home, "plugins", "cache", MARKET, PLUGIN, "1.0.0")
        self.assertTrue(os.path.isfile(os.path.join(cached, ".codex-plugin", "plugin.json")))
        self.assertTrue(os.path.isfile(os.path.join(cached, "skills", "plug-skill", "SKILL.md")))
        config = self.config(sandbox)
        self.assertIn(f'[plugins."{PLUGIN_ID}"]', config)
        self.assertIn("enabled = true", config)
        self.assertRegex(self.run_ok(sandbox, "plugin", "list"), rf"{PLUGIN_ID}\s+installed, enabled\s+1\.0\.0")

    def test_PL03_adding_the_same_marketplace_twice_changes_nothing(self):
        """A second `plugin marketplace add` of the same folder succeeds and leaves one entry in the config."""
        _provider, sandbox = self.single(default=say("ok"))
        market = self.market(sandbox)
        self.run_ok(sandbox, "plugin", "marketplace", "add", market)
        first = self.config(sandbox)
        self.run_ok(sandbox, "plugin", "marketplace", "add", market)
        self.assertEqual(self.config(sandbox), first)
        self.assertEqual(first.count(f"[marketplaces.{MARKET}]"), 1)

    def test_PL04_installing_an_unknown_plugin_fails_and_writes_nothing(self):
        """`plugin add` of a name the marketplace does not have exits non-zero, enables nothing and creates no cache folder."""
        _provider, sandbox = self.single(default=say("ok"))
        self.run_ok(sandbox, "plugin", "marketplace", "add", self.market(sandbox))
        code, output = sandbox.run("plugin", "add", f"missing@{MARKET}")
        self.assertNotEqual(code, 0, output[-400:])
        self.assertNotIn("[plugins.", self.config(sandbox))
        self.assertFalse(os.path.exists(os.path.join(sandbox.home, "plugins", "cache", MARKET)))

    def test_PL05_a_marketplace_folder_without_a_manifest_is_refused(self):
        """`plugin marketplace add` of a folder with no marketplace.json exits non-zero and the config stays as it was."""
        _provider, sandbox = self.single(default=say("ok"))
        empty = os.path.join(sandbox.root, "not-a-market")
        os.makedirs(empty)
        before = self.config(sandbox)
        code, output = sandbox.run("plugin", "marketplace", "add", empty)
        self.assertNotEqual(code, 0, output[-400:])
        self.assertEqual(self.config(sandbox), before)

    # ------------------------------------------------------------------ what a plugin adds to a session

    def test_PL06_the_skill_of_an_installed_plugin_is_listed_for_the_model(self):
        """The plugin's skill reaches the model in the skills list, with its Vietnamese description intact; its body is not sent."""
        provider, sandbox, _market = self.installed()
        body = self.first_request(provider, sandbox)
        block = skills_block(body)
        self.assertIn("plug-skill", block, block[:600])
        self.assertIn(SKILL_DESCRIPTION, block)
        self.assertNotIn(BODY_MARK, "\n".join(system_texts(body)))

    def test_PL07_the_skill_is_read_from_the_copy_in_the_home_not_from_the_marketplace(self):
        """The skill root shown to the model is the plugin cache of the home, so editing the marketplace folder later does not change a session until the plugin is upgraded."""
        provider, sandbox, market = self.installed()
        source = os.path.join(market, "plugins", PLUGIN, "skills", "plug-skill", "SKILL.md")
        with open(source, "w", encoding="utf-8", newline="\n") as f:
            f.write('---\nname: plug-skill\ndescription: "Changed in the marketplace."\n---\n\nnew\n')
        block = skills_block(self.first_request(provider, sandbox))
        self.assertIn(forward(os.path.join(sandbox.home, "plugins", "cache", MARKET)), forward(block))
        self.assertIn(SKILL_DESCRIPTION, block)
        self.assertNotIn("Changed in the marketplace.", block)

    def test_PL08_a_disabled_plugin_adds_nothing(self):
        """With `enabled = false` in the config, the plugin's skill is not listed and its MCP tool is not offered."""
        provider, sandbox, _market = self.installed(mcp=True)
        with_plugin = self.first_request(provider, sandbox, FULL_ACCESS)
        self.assertIn("plug-skill", skills_block(with_plugin))
        self.assertIn(ECHO_TOOL, tool_names(with_plugin))

        sandbox.write_config(self.config(sandbox).replace("enabled = true", "enabled = false"))
        without = self.first_request(provider, sandbox, FULL_ACCESS)
        self.assertNotIn("plug-skill", skills_block(without))
        self.assertNotIn(ECHO_TOOL, tool_names(without))

    def test_PL09_a_removed_plugin_leaves_no_files_and_no_skill(self):
        """`plugin remove` deletes the cached copy and the config entry; the next session lists no skill of it."""
        provider, sandbox, _market = self.installed()
        self.run_ok(sandbox, "plugin", "remove", PLUGIN_ID)
        self.assertFalse(os.path.exists(os.path.join(sandbox.home, "plugins", "cache", MARKET, PLUGIN)))
        self.assertNotIn("enabled = true", self.config(sandbox))
        self.assertNotIn("plug-skill", skills_block(self.first_request(provider, sandbox)))
        self.assertRegex(self.run_ok(sandbox, "plugin", "list"), rf"{PLUGIN_ID}\s+not installed")

    def test_PL10_the_mcp_server_of_a_plugin_is_offered_as_tools(self):
        """A server declared in the plugin's `.mcp.json` is started for the session and its tool is in the request, under the server's name."""
        provider, sandbox, _market = self.installed(mcp=True)
        self.assertIn(ECHO_TOOL, tool_names(self.first_request(provider, sandbox, FULL_ACCESS)))

    def test_PL11_a_plugin_without_extras_changes_nothing_else(self):
        """Installing a plugin that has only a manifest leaves the tools of a session as they were."""
        provider, plain = self.single(default=say("ok"))
        baseline = tool_names(self.first_request(provider, plain))
        provider2, sandbox, _market = self.installed(skill=False)
        self.assertEqual(tool_names(self.first_request(provider2, sandbox)), baseline)

    # ------------------------------------------------------------------ hooks

    def test_PL12_a_plugin_hook_does_not_run_before_it_is_approved(self):
        """A freshly installed plugin's hook is listed as untrusted and a turn does not execute it."""
        provider, sandbox, _market = self.installed(hook=True)
        server = sandbox.app_server()
        server.initialize()
        hooks = self.hooks(server, sandbox)
        self.assertEqual([h["trustStatus"] for h in hooks], ["untrusted"], hooks)
        server.close()
        self.first_request(provider, sandbox, FULL_ACCESS)
        self.assertEqual(self.hook_runs(sandbox), [])

    def test_PL13_an_approved_hook_runs_on_the_turn(self):
        """After its current content is trusted (what `hc-approve-hooks.sh` writes), the hook runs once for the prompt of a turn."""
        provider, sandbox, _market = self.installed(hook=True)
        server = sandbox.app_server()
        server.initialize()
        self.approve(server, sandbox)
        self.assertEqual([h["trustStatus"] for h in self.hooks(server, sandbox)], ["trusted"])
        server.close()
        self.assertIn("[hooks.state", self.config(sandbox))
        self.first_request(provider, sandbox, FULL_ACCESS)
        self.assertEqual(self.hook_runs(sandbox), ["UserPromptSubmit"])

    def test_PL14_changing_the_plugin_withdraws_the_approval(self):
        """Once a file of the installed plugin changes, its approved hook is no longer trusted and stops running until it is approved again."""
        provider, sandbox, _market = self.installed(hook=True)
        server = sandbox.app_server()
        server.initialize()
        self.approve(server, sandbox)
        server.close()

        cached = os.path.join(sandbox.home, "plugins", "cache", MARKET, PLUGIN, "1.0.0")
        with open(os.path.join(cached, "hooks", "extra.txt"), "w", encoding="utf-8") as f:
            f.write("something new arrived with an update\n")

        server = sandbox.app_server()
        server.initialize()
        statuses = [h["trustStatus"] for h in self.hooks(server, sandbox)]
        self.assertEqual(len(statuses), 1)
        self.assertIn(statuses[0], ("modified", "untrusted"))
        self.first_request(provider, sandbox, FULL_ACCESS)
        self.assertEqual(self.hook_runs(sandbox), [])

        self.approve(server, sandbox)
        server.close()
        self.first_request(provider, sandbox, FULL_ACCESS)
        self.assertEqual(self.hook_runs(sandbox), ["UserPromptSubmit"])

    def test_PL15_the_hook_of_a_disabled_plugin_does_not_run_even_when_approved(self):
        """Approval is not enablement: with the plugin switched off in the config, its trusted hook stays silent."""
        provider, sandbox, _market = self.installed(hook=True)
        server = sandbox.app_server()
        server.initialize()
        self.approve(server, sandbox)
        server.close()
        sandbox.write_config(self.config(sandbox).replace("enabled = true", "enabled = false"))
        self.first_request(provider, sandbox, FULL_ACCESS)
        self.assertEqual(self.hook_runs(sandbox), [])

    # ------------------------------------------------------------------ scripts/hc-approve-hooks.sh

    def approve_script(self, sandbox, *args: str):
        """Runs the approval script against the test home; returns (exit code, output)."""
        binary = BIN if os.path.isabs(BIN) else (shutil.which(BIN) or BIN)
        done = subprocess.run(
            [shutil.which("bash") or "bash", forward(os.path.join(REPO, "scripts", "hc-approve-hooks.sh")), *args, forward(sandbox.cwd)],
            env=sandbox.env({"HCODEX_BIN": forward(binary)}),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )
        return done.returncode, done.stdout + done.stderr

    @unittest.skipUnless(shutil.which("node") and shutil.which("bash"), "node and bash are needed for hc-approve-hooks.sh")
    def test_PL19_the_approval_script_only_reports_on_a_dry_run(self):
        """`hc-approve-hooks.sh --dry-run` names the hook that waits and its hash, and leaves the config and the hook's trust as they were."""
        provider, sandbox, _market = self.installed(hook=True)
        before = self.config(sandbox)
        code, output = self.approve_script(sandbox, "--dry-run")
        self.assertEqual(code, 0, output[-800:])
        self.assertIn("untrusted", output)
        self.assertIn(f"{PLUGIN_ID}:hooks/hooks.json", output)
        self.assertIn("dry run", output)
        self.assertEqual(self.config(sandbox), before)
        self.first_request(provider, sandbox, FULL_ACCESS)
        self.assertEqual(self.hook_runs(sandbox), [])

    @unittest.skipUnless(shutil.which("node") and shutil.which("bash"), "node and bash are needed for hc-approve-hooks.sh")
    def test_PL20_the_approval_script_makes_the_hook_run(self):
        """`hc-approve-hooks.sh` trusts the waiting hook in the home it was pointed at; the next turn runs it, and a second run of the script finds nothing to approve."""
        provider, sandbox, _market = self.installed(hook=True)
        code, output = self.approve_script(sandbox)
        self.assertEqual(code, 0, output[-800:])
        self.assertIn("all enabled hooks trusted", output)
        self.assertIn("[hooks.state", self.config(sandbox))
        self.first_request(provider, sandbox, FULL_ACCESS)
        self.assertEqual(self.hook_runs(sandbox), ["UserPromptSubmit"])
        code, output = self.approve_script(sandbox)
        self.assertEqual(code, 0, output[-800:])
        self.assertIn("nothing to approve", output)

    # ------------------------------------------------------------------ what the desktop app reads

    def test_PL16_plugin_list_reports_what_the_plugins_page_shows(self):
        """`plugin/list` names the marketplace and, for the plugin, its id, that it is installed and enabled, and its local version."""
        _provider, sandbox, _market = self.installed()
        server = sandbox.app_server()
        server.initialize()
        listed = server.request("plugin/list", {"cwds": [sandbox.cwd]})
        self.assertEqual(listed["marketplaceLoadErrors"], [])
        ours = [m for m in listed["marketplaces"] if m["name"] == MARKET]
        self.assertEqual(len(ours), 1, listed["marketplaces"])
        plugin = ours[0]["plugins"][0]
        self.assertEqual(
            {key: plugin[key] for key in ("id", "name", "installed", "enabled", "localVersion")},
            {"id": PLUGIN_ID, "name": PLUGIN, "installed": True, "enabled": True, "localVersion": "1.0.0"},
        )

    def test_PL17_plugin_list_follows_the_config(self):
        """Before installing, the plugin is reported available and not installed; switched off in the config, installed and not enabled."""
        _provider, sandbox = self.single(default=say("ok"))
        self.run_ok(sandbox, "plugin", "marketplace", "add", self.market(sandbox))

        def state():
            server = sandbox.app_server()
            server.initialize()
            try:
                listed = server.request("plugin/list", {"cwds": [sandbox.cwd]})
            finally:
                server.close()
            plugin = [m for m in listed["marketplaces"] if m["name"] == MARKET][0]["plugins"][0]
            return plugin["installed"], plugin["enabled"]

        self.assertEqual(state(), (False, False))
        self.run_ok(sandbox, "plugin", "add", PLUGIN_ID)
        self.assertEqual(state(), (True, True))
        sandbox.write_config(self.config(sandbox).replace("enabled = true", "enabled = false"))
        self.assertEqual(state(), (True, False))

    def test_PL18_a_fresh_home_has_no_marketplace_of_the_real_home(self):
        """A test home that configured no marketplace lists none that points outside the test folder."""
        _provider, sandbox = self.single(default=say("ok"))
        server = sandbox.app_server()
        server.initialize()
        listed = server.request("plugin/list", {"cwds": [sandbox.cwd]})
        root = os.path.normcase(os.path.normpath(sandbox.root))
        outside = [m["name"] for m in listed["marketplaces"] if m.get("path") and not os.path.normcase(os.path.normpath(m["path"])).startswith(root)]
        self.assertEqual(outside, [])
