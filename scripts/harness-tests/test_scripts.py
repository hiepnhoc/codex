"""SC: the harness's own scripts and the files it ships in the repo."""

import glob
import os
import re
import shutil
import subprocess
import unittest

from harness_lib import BIN, REPO, WINDOWS, HarnessTest, say

BASH = shutil.which("bash") or "bash"


def posix(path: str) -> str:
    """A path bash on Windows (Git Bash) accepts: forward slashes."""
    return path.replace("\\", "/")

SCRIPTS = os.path.join(REPO, "scripts")
APP = os.path.join(REPO, "hcodex-app")
SHELL_SCRIPTS = sorted(
    glob.glob(os.path.join(SCRIPTS, "hc-*.sh"))
    + [os.path.join(SCRIPTS, name) for name in ("fusebox.sh", "harness-smoke.sh", "harness-test.sh", "sync-upstream.sh")]
)


class Scripts(HarnessTest):
    def test_SC01_shell_scripts_parse(self):
        """Every harness shell script passes `bash -n`."""
        self.assertTrue(SHELL_SCRIPTS)
        for script in SHELL_SCRIPTS:
            with self.subTest(script=os.path.basename(script)):
                self.assertTrue(os.path.exists(script), f"missing {script}")
                done = subprocess.run([BASH, "-n", posix(script)], capture_output=True, text=True)
                self.assertEqual(done.returncode, 0, done.stderr)

    def test_SC02_shell_scripts_are_executable(self):
        """Every harness shell script has its executable bit set."""
        for script in SHELL_SCRIPTS:
            with self.subTest(script=os.path.basename(script)):
                self.assertTrue(os.access(script, os.X_OK), f"{script} is not executable")

    def test_SC03_find_session_finds_a_recorded_session(self):
        """`hc-find-session.sh <keyword>` finds a session by text that appears in the conversation."""
        _provider, sandbox = self.single(replies=[say("the answer mentions zebra-crossing-4417")])
        sandbox.exec("first question")
        done = subprocess.run(
            [BASH, posix(os.path.join(SCRIPTS, "hc-find-session.sh")), "zebra-crossing-4417"],
            env=sandbox.env(), capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("first question", done.stdout)

    def test_SC04_find_session_is_quiet_when_nothing_matches(self):
        """`hc-find-session.sh` with a keyword nobody said prints nothing and does not fail."""
        _provider, sandbox = self.single()
        sandbox.exec("first question")
        done = subprocess.run(
            [BASH, posix(os.path.join(SCRIPTS, "hc-find-session.sh")), "no-such-keyword-9981"],
            env=sandbox.env(), capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.strip(), "")

    def test_SC05_shipped_skills_are_well_formed(self):
        """Every skill shipped in docs/hcodex-skills has a SKILL.md with `name` and `description` front matter."""
        skills = sorted(glob.glob(os.path.join(REPO, "docs", "hcodex-skills", "*", "SKILL.md")))
        self.assertTrue(skills, "no skills found under docs/hcodex-skills")
        for path in skills:
            with self.subTest(skill=os.path.basename(os.path.dirname(path))):
                with open(path, encoding="utf-8") as f:
                    text = f.read()
                self.assertTrue(text.startswith("---\n"), "SKILL.md has no front matter")
                front = text.split("---\n", 2)[1]
                self.assertRegex(front, r"(?m)^name:\s*\S")
                self.assertRegex(front, r"(?m)^description:\s*\S")

    def test_SC08_app_sends_permissions_on_start_resume_and_fork(self):
        """The app passes its Chat/Code permissions on `thread/start`, `thread/resume` and `thread/fork` (see AS-18)."""
        with open(os.path.join(APP, "src", "lib", "store.ts"), encoding="utf-8") as f:
            source = f.read()
        for method in ("thread/start", "thread/resume", "thread/fork"):
            with self.subTest(method=method):
                call = source[source.index(f'"{method}"'):]
                self.assertIn("permissionsFor(", call[: call.index("});")], f"{method} is sent without permissions")

    def test_SC09_bundled_proxy_source_is_complete(self):
        """proxies/fusebox carries its manifest and upstream licence files, and names the upstream release it is based on."""
        proxy = os.path.join(REPO, "proxies", "fusebox")
        for name in ("Cargo.toml", "Cargo.lock", "LICENSE", "NOTICE", "src/main.rs"):
            with self.subTest(file=name):
                self.assertTrue(os.path.exists(os.path.join(proxy, name)), f"missing proxies/fusebox/{name}")
        with open(os.path.join(REPO, "proxies", "fusebox.upstream"), encoding="utf-8") as f:
            meta = dict(line.strip().split("=", 1) for line in f if "=" in line and not line.startswith("#"))
        self.assertRegex(meta.get("url", ""), r"^https://")
        self.assertTrue(meta.get("ref"))
        self.assertRegex(meta.get("commit", ""), r"^[0-9a-f]{40}$")

    def test_SC11_app_and_script_agree_on_the_bundled_proxy(self):
        """The app's built-in Fusebox entry and scripts/fusebox.sh name the same launchd job, address and provider."""
        with open(os.path.join(APP, "src", "lib", "proxies.ts"), encoding="utf-8") as f:
            app = f.read()
        with open(os.path.join(SCRIPTS, "fusebox.sh"), encoding="utf-8") as f:
            script = f.read()
        for value in ("com.fusebox.proxy", "http://127.0.0.1:8317", "hibox", "Library/Logs/fusebox.log", ".local/bin/fusebox"):
            with self.subTest(value=value):
                self.assertIn(value, app)
                self.assertIn(value, script)

    def test_SC10_no_proxy_config_or_account_data_is_tracked(self):
        """Nothing under proxies/ that holds keys or accounts is in git: config.yaml, tokens, key files, usage databases."""
        done = subprocess.run(["git", "ls-files", "proxies"], cwd=REPO, capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        risky = re.compile(r"(^|/)(config\.yaml|\.env|auth\.json)$|\.(pem|key|token|sqlite3)(-wal|-shm)?$")
        self.assertEqual([path for path in done.stdout.splitlines() if risky.search(path)], [])

    def test_SC12_update_checks_point_at_the_harness_releases(self):
        """The TUI's update check and `hcodex doctor` both ask the fork's GitHub releases and read `hcodex-v<version>` tags (the TUI module is compiled in release builds only, so no unit test sees it)."""
        releases = "https://api.github.com/repos/hiepnhoc/codex/releases/latest"
        rust = os.path.join(REPO, "codex-rs")
        for relative, tag_parser in (
            ("tui/src/updates.rs", "tui/src/update_versions.rs"),
            ("cli/src/doctor/updates.rs", "cli/src/doctor/updates.rs"),
        ):
            with self.subTest(file=relative):
                with open(os.path.join(rust, relative), encoding="utf-8") as f:
                    source = f.read()
                urls = re.findall(r'"(https://api\.github\.com/repos/[^"]+/releases/latest)"', source)
                self.assertEqual(urls, [releases])
                with open(os.path.join(rust, tag_parser), encoding="utf-8") as f:
                    self.assertIn('strip_prefix("hcodex-v")', f.read())

    def test_SC13_every_harness_test_file_is_compiled_and_run(self):
        """Each `*hcodex*tests*.rs` file in codex-rs is declared as a module by a file next to it, and its crate is in scripts/harness-unit-groups.txt: a test file nobody compiles passes forever."""
        rust = os.path.join(REPO, "codex-rs")
        with open(os.path.join(SCRIPTS, "harness-unit-groups.txt"), encoding="utf-8") as f:
            groups = [line for line in f.read().splitlines() if line.strip() and not line.startswith("#")]
        packages = set(re.findall(r"-p (\S+)", "\n".join(groups)))
        found = [
            path
            for path in glob.glob(os.path.join(rust, "**", "*.rs"), recursive=True)
            if re.search(r"hcodex\w*tests?\w*\.rs$|hcodex_\w+_tests\.rs$", os.path.basename(path))
            and f"{os.sep}target{os.sep}" not in path
        ]
        self.assertGreater(len(found), 10, "the harness test files were not found")
        for path in found:
            name = os.path.basename(path)
            with self.subTest(file=os.path.relpath(path, rust)):
                folder = os.path.dirname(path)
                stem = name[: -len(".rs")]
                # Declared by `#[path = ".../<name>"]`, or by `mod <stem>;` in a file of the
                # same folder or of its parent (`tests/x.rs` under `tests.rs`).
                declared = False
                for neighbour in glob.glob(os.path.join(folder, "*.rs")) + glob.glob(os.path.join(os.path.dirname(folder), "*.rs")):
                    if neighbour == path:
                        continue
                    with open(neighbour, encoding="utf-8") as f:
                        text = f.read()
                    if re.search(rf'#\[path = "[^"]*{re.escape(name)}"\]', text) or re.search(rf"(?m)^\s*(pub(\(\w+\))? )?mod {re.escape(stem)};", text):
                        declared = True
                        break
                self.assertTrue(declared, f"{name} is not declared as a module anywhere near it")

                crate = folder
                while not os.path.exists(os.path.join(crate, "Cargo.toml")):
                    crate = os.path.dirname(crate)
                with open(os.path.join(crate, "Cargo.toml"), encoding="utf-8") as f:
                    package = re.search(r'(?m)^name = "([^"]+)"', f.read()).group(1)
                self.assertIn(package, packages, f"{package} is in no group of harness-unit-groups.txt")

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_SC06_app_scripts_parse(self):
        """The desktop app's node scripts pass `node --check`."""
        for script in sorted(glob.glob(os.path.join(APP, "scripts", "*.mjs"))):
            with self.subTest(script=os.path.basename(script)):
                done = subprocess.run([shutil.which("node") or "node", "--check", script], capture_output=True, text=True)
                self.assertEqual(done.returncode, 0, done.stderr)

    @unittest.skipUnless(
        shutil.which("pnpm") and os.path.isdir(os.path.join(APP, "node_modules")),
        "hcodex-app dependencies are not installed (cd hcodex-app && pnpm install)",
    )
    def test_SC07_app_type_checks_against_this_binary(self):
        """The desktop app type-checks against the protocol types generated from this binary."""
        env = dict(os.environ, CODEX_BIN=BIN if os.path.isabs(BIN) else (shutil.which(BIN) or BIN))
        node = shutil.which("node") or "node"
        pnpm = shutil.which("pnpm") or "pnpm"
        generated = subprocess.run([node, "scripts/gen-protocol.mjs"], cwd=APP, env=env, capture_output=True, text=True, timeout=180)
        self.assertEqual(generated.returncode, 0, generated.stdout + generated.stderr)
        projects = {"app": []}
        # The app's unit tests import vitest, which an older install may not have yet.
        if os.path.isdir(os.path.join(APP, "node_modules", "vitest")):
            projects["tests"] = ["-p", "tests"]
        for name, args in projects.items():
            with self.subTest(project=name):
                checked = subprocess.run([pnpm, "-s", "exec", "tsc", "--noEmit", *args], cwd=APP, env=env, capture_output=True, text=True, timeout=300)
                self.assertEqual(checked.returncode, 0, (checked.stdout + checked.stderr)[-3000:])
