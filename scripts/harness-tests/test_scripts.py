"""SC: the harness's own scripts and the files it ships in the repo."""

import functools
import glob
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import unittest

from harness_lib import BIN, REPO, WINDOWS, HarnessTest, say, test_root_dir

BASH = shutil.which("bash") or "bash"


def posix(path: str) -> str:
    """A path bash on Windows (Git Bash) accepts: forward slashes."""
    return path.replace("\\", "/")

SCRIPTS = os.path.join(REPO, "scripts")
APP = os.path.join(REPO, "hcodex-app")
SHELL_SCRIPTS = sorted(
    glob.glob(os.path.join(SCRIPTS, "hc-*.sh"))
    + [os.path.join(SCRIPTS, name) for name in ("fusebox.sh", "harness-smoke.sh", "harness-test.sh", "harness-unit.sh", "ov-index-repo.sh", "release-local.sh", "sync-upstream.sh")]
)
THREAD = "0199aaaa-bbbb-7ccc-8ddd-00000000%04d"


@functools.lru_cache(maxsize=None)
def rust_tree() -> tuple[tuple[str, ...], dict[str, str]]:
    """The .rs files of codex-rs, and the folder of each crate by package name. `target` is not
    entered: it holds a hundred thousand files, and walking it took this file two minutes."""
    files, crates = [], {}
    for folder, inner, names in os.walk(os.path.join(REPO, "codex-rs")):
        inner[:] = [name for name in inner if not name.startswith("target") and name != "node_modules"]
        files += [os.path.join(folder, name) for name in names if name.endswith(".rs")]
        if "Cargo.toml" in names:
            with open(os.path.join(folder, "Cargo.toml"), encoding="utf-8") as f:
                package = re.search(r'(?m)^name = "([^"]+)"', f.read())
            if package:
                crates[package.group(1)] = folder
    return tuple(files), crates


def rollout(folder: str, number: int, cwd: str, *rows, age_days: float = 0, **meta) -> str:
    """Write a recorded session as hcodex does; returns its id. `rows` are (type, payload)."""
    thread = THREAD % number
    day = os.path.join(folder, "2026", "12", "%02d" % number)
    os.makedirs(day, exist_ok=True)
    path = os.path.join(day, f"rollout-2026-12-{number:02d}T10-00-00-{thread}.jsonl")
    head = ("session_meta", {"id": thread, "cwd": cwd, "timestamp": f"2026-12-{number:02d}T10:00:00Z", **meta})
    with open(path, "w", encoding="utf-8") as f:
        for kind, payload in (head, *rows):
            f.write(json.dumps({"timestamp": f"2026-12-{number:02d}T10:00:00Z", "type": kind, "payload": payload}, ensure_ascii=False) + "\n")
    then = time.time() - age_days * 86400
    os.utime(path, (then, then))
    return thread


def user(text: str) -> tuple:
    return ("response_item", {"type": "message", "role": "user", "content": [{"type": "input_text", "text": text}]})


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
        """Every harness script that starts with `#!` is committed as executable: read from git, because Windows calls every file executable and a clone on macOS takes the mode git has."""
        mine = ["scripts/harness-bench/*.py", "scripts/harness-tests/run.py", "scripts/hc-agents/tail.mjs", "scripts/install/hcodex-install.sh", "docs/hcodex-skills/*/scripts/*"]
        mine += [os.path.relpath(script, REPO).replace("\\", "/") for script in SHELL_SCRIPTS]
        done = subprocess.run(["git", "ls-files", "-s", *mine], cwd=REPO, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(done.returncode, 0, done.stderr)
        modes = {line.split("\t")[1]: line.split()[0] for line in done.stdout.splitlines()}
        self.assertGreater(len(modes), len(SHELL_SCRIPTS))
        for path, mode in modes.items():
            with open(os.path.join(REPO, path), "rb") as f:
                program = f.read(2) == b"#!"
            if program and "/tasks/" not in path:
                with self.subTest(script=path):
                    self.assertEqual(mode, "100755", "git update-index --chmod=+x " + path)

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

    def test_SC21_no_update_message_links_to_upstream(self):
        """What hcodex says about updating itself never links to upstream's releases or installer: that would replace hcodex by codex."""
        rust = os.path.join(REPO, "codex-rs")
        for relative in (
            "tui/src/updates.rs",
            "tui/src/update_prompt.rs",
            "tui/src/update_action.rs",
            "tui/src/hcodex_update_action.rs",
            "tui/src/history_cell/notices.rs",
            "cli/src/main.rs",
            "cli/src/doctor/updates.rs",
        ):
            with self.subTest(file=relative):
                with open(os.path.join(rust, relative), encoding="utf-8") as f:
                    source = f.read()
                links = re.findall(
                    r"github\.com/(?:repos/)?openai/codex(?:/releases)?|chatgpt\.com/codex/install|developers\.openai\.com/codex/cli",
                    source,
                )
                self.assertEqual(links, [])

    def test_SC13_every_harness_test_file_is_compiled_and_run(self):
        """Each `*hcodex*tests*.rs` file in codex-rs is declared as a module by a file next to it, and its crate is in scripts/harness-unit-groups.txt: a test file nobody compiles passes forever."""
        rust = os.path.join(REPO, "codex-rs")
        with open(os.path.join(SCRIPTS, "harness-unit-groups.txt"), encoding="utf-8") as f:
            groups = [line for line in f.read().splitlines() if line.strip() and not line.startswith("#")]
        packages = set(re.findall(r"-p (\S+)", "\n".join(groups)))
        # `[lib] test = false` (an upstream crate without tests) makes `cargo test -p <crate>` skip
        # the library in silence: the tests of the 429 delay never ran that way until 26/12/2026.
        files, crates = rust_tree()
        manifests = {}
        for package, folder in crates.items():
            with open(os.path.join(folder, "Cargo.toml"), encoding="utf-8") as f:
                manifests[package] = f.read()
        for line in groups:
            for package in re.findall(r"-p (\S+)", line):
                with self.subTest(package=package):
                    library = re.search(r"(?ms)^\[lib\]$(.*?)(?=^\[|\Z)", manifests[package])
                    if library and re.search(r"(?m)^test\s*=\s*false", library.group(1)):
                        self.assertIn(" --lib", line, f"{package} has `test = false`: its unit tests need --lib")
        found = [path for path in files if re.search(r"hcodex\w*tests?\w*\.rs$|hcodex_\w+_tests\.rs$", os.path.basename(path))]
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

    def test_SC23_a_test_id_names_one_test(self):
        """Each id of this suite (`RQ22`, `VG03`) is the name of one test: two tests under one id read as one line in a report and in the docs, and `-k` cannot tell them apart."""
        seen: dict[str, list[str]] = {}
        for path in sorted(glob.glob(os.path.join(SCRIPTS, "harness-tests", "test_*.py"))):
            with open(path, encoding="utf-8") as f:
                for name in re.findall(r"(?m)^\s+def test_([A-Z]{2}\d+)_", f.read()):
                    seen.setdefault(name, []).append(os.path.basename(path))
        self.assertGreater(len(seen), 300, "the tests were not read")
        self.assertEqual({name: files for name, files in seen.items() if len(files) > 1}, {})

    def test_SC22_every_filter_of_a_rust_group_names_a_test(self):
        """Each word after `--` in scripts/harness-unit-groups.txt is part of the name, or of the module, of a test in that group's crates: cargo is just as green when a filter matches nothing, so a misspelt or renamed one never runs."""
        files, folders = rust_tree()
        test = re.compile(r"(?m)^[ \t]*#\[(?:\w+::)*test(?:\(.*?\))?\][^\n]*\n(?:[ \t]*(?:#\[.*|//.*)\n)*[ \t]*(?:pub )?(?:async )?fn (\w+)")

        def names(package: str) -> set[str]:
            """Test functions of a crate, and the files, folders and inline modules they are in."""
            found = set()
            for path in files:
                if not path.startswith(folders[package] + os.sep):
                    continue
                with open(path, encoding="utf-8") as f:
                    text = f.read()
                functions = test.findall(text)
                if functions:
                    found.update(functions, re.findall(r"(?m)^\s*mod (\w+) \{", text))
                    found.update(os.path.relpath(path, folders[package])[: -len(".rs")].split(os.sep))
            return found

        with open(os.path.join(SCRIPTS, "harness-unit-groups.txt"), encoding="utf-8") as f:
            groups = [line for line in f.read().splitlines() if line.strip() and not line.startswith("#")]
        checked = 0
        for line in groups:
            cargo, _, filters = line.partition(" -- ")
            known = set().union(*(names(package) for package in re.findall(r"-p (\S+)", cargo)))
            for word in filters.replace("--skip", "").split():
                with self.subTest(filter=word, group=cargo):
                    for part in word.split("::"):
                        self.assertTrue(any(part in name for name in known), f"no test of {cargo} is called, or is in a module called, {part!r}")
                    checked += 1
        self.assertGreater(checked, 20, "the filters were not read")

    def find_session(self, home: str, keyword: str, *args: str) -> list[str]:
        """The lines hc-find-session.sh prints for `keyword`, read from a pipe."""
        # No PYTHONIOENCODING: the pipe has the encoding the system gives it.
        env = {k: v for k, v in os.environ.items() if k not in ("PYTHONIOENCODING", "PYTHONUTF8")}
        done = subprocess.run(
            [BASH, posix(os.path.join(SCRIPTS, "hc-find-session.sh")), keyword, *args],
            env=dict(env, CODEX_HOME=home), stdin=subprocess.DEVNULL, capture_output=True, timeout=120,
        )
        self.assertEqual(done.returncode, 0, done.stderr.decode("utf-8", "replace"))
        return done.stdout.decode("utf-8").splitlines()

    def test_SC14_find_session_lists_every_match_whatever_it_holds(self):
        """`hc-find-session.sh` prints one line per matching session, newest first, also for a folder on another drive and for a first message in Vietnamese: one odd session must not hide the older ones."""
        home = self.scratch()
        sessions = os.path.join(home, "sessions")
        first = rollout(sessions, 1, "/work/one", user("plain needle"))
        second = rollout(sessions, 2, "Z:\\work\\two", user("<environment_context>x</environment_context>"), user("sửa giúp tao cái needle này"))
        third = rollout(sessions, 3, "/work/three", ("response_item", {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "a NEEDLE"}]}))
        rollout(sessions, 4, "/work/four", user("something else"))
        rollout(sessions, 5, "/work/five", user("an old needle"), age_days=40)
        lines = self.find_session(home, "needle")
        self.assertEqual([re.search(r"0199aaaa\S+", line).group(0) for line in lines], [third, second, first], lines)
        self.assertIn("sửa giúp tao cái needle này", lines[1])
        self.assertIn("two", lines[1])
        self.assertTrue(lines[2].startswith("2026-12-01T10:00  "), lines[2])
        self.assertEqual(len(self.find_session(home, "needle", "60")), 4)

    def test_SC15_find_session_takes_the_keyword_literally(self):
        """The keyword is text, not a pattern: `fo[o`, `a.c` and a Windows path find themselves and nothing else."""
        home = self.scratch()
        sessions = os.path.join(home, "sessions")
        ids = {word: rollout(sessions, n, "/w", user(f"about {word} here")) for n, word in enumerate(("fo[o", "a.c", "abc", "C:\\work\\app"), 1)}
        for word, thread in ids.items():
            with self.subTest(keyword=word):
                lines = self.find_session(home, word)
                self.assertEqual([thread in line for line in lines], [True], lines)

    def scratch(self) -> str:
        """A folder of this test, removed afterwards."""
        path = tempfile.mkdtemp(prefix="hcodex-scripts-", dir=test_root_dir())
        self.addCleanup(shutil.rmtree, path, ignore_errors=True)
        return path

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_SC16_the_hook_approval_reports_a_dead_server(self):
        """`hc-approve-hooks.sh` exits 1 and says so when the binary is missing or ends without answering: the callers take exit 0 for "every hook is trusted"."""
        folder = self.scratch()
        missing = os.path.join(folder, "no-such-hcodex")
        # `git app-server` ends at once with an error, on every system.
        for binary, expected in ((missing, "cannot run"), (shutil.which("git"), "ended")):
            with self.subTest(binary=binary):
                done = subprocess.run(
                    [BASH, posix(os.path.join(SCRIPTS, "hc-approve-hooks.sh")), "--dry-run", posix(folder)],
                    env=dict(os.environ, HCODEX_BIN=posix(binary), CODEX_HOME=folder), stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
                )
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertIn("failed: ", done.stderr)
                self.assertIn(expected, done.stderr)
        done = subprocess.run([BASH, posix(os.path.join(SCRIPTS, "hc-approve-hooks.sh")), "--dryrun"], env=dict(os.environ, HCODEX_BIN=posix(missing)), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)
        self.assertEqual(done.returncode, 2, "a misspelt --dry-run must not approve anything")

    def agents_view(self, sessions: str, *args: str) -> dict:
        """What hc-agents/tail.mjs hands to the viewer, as one snapshot."""
        state = os.path.join(self.scratch(), "state.json")
        done = subprocess.run(
            [shutil.which("node") or "node", os.path.join(SCRIPTS, "hc-agents", "tail.mjs"), "--once", "--sessions", sessions, "--state", state, *args],
            stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", timeout=60,
        )
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        with open(state, encoding="utf-8") as f:
            self.assertEqual(json.load(f), json.loads(done.stdout))
        return json.loads(done.stdout)

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_SC17_the_agents_view_finds_the_session_of_this_folder(self):
        """hc-agents picks the newest main session of the folder it is started in, or of a folder below it: `app2` is not `app`, a sub-agent is no main session, and a session asked for by id may be weeks old."""
        sessions = self.scratch()
        app = "C:\\work\\app" if WINDOWS else "/work/app"
        wanted = rollout(sessions, 1, app, user("the task"))
        below = rollout(sessions, 2, app + ("\\src" if WINDOWS else "/src"), user("below"))
        rollout(sessions, 3, app + "2", user("another project"))
        rollout(sessions, 4, app, user("child"), parent_thread_id=wanted, thread_source="subagent")
        old = rollout(sessions, 5, "/elsewhere", user("old"), age_days=30)
        os.utime(glob.glob(os.path.join(sessions, "**", f"*{below}.jsonl"), recursive=True)[0], (time.time() - 60, time.time() - 60))
        # Git Bash gives $PWD with forward slashes, and Windows folder names have no fixed case.
        spellings = [app, "c:/Work/app", "C:/work/app/"] if WINDOWS else [app, app + "/"]
        for spelling in spellings:
            with self.subTest(cwd=spelling):
                self.assertEqual(self.agents_view(sessions, "--cwd", spelling)["sessionId"], wanted)
        self.assertEqual(self.agents_view(sessions, "--cwd", app + ("\\src" if WINDOWS else "/src"))["sessionId"], below)
        self.assertEqual(self.agents_view(sessions, "--cwd", app + "3")["sessionId"], "none")
        self.assertEqual(self.agents_view(sessions, "--session", old)["sessionId"], old)

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_SC18_the_agents_view_shows_how_each_agent_ended(self):
        """hc-agents lists the sub-agents under the thread that started them, with the task they were given; one whose turn ended on a provider error is an error with its message, not a finished one."""
        sessions = self.scratch()
        begin, end = ("event_msg", {"type": "task_started"}), ("event_msg", {"type": "task_complete", "last_agent_message": "done"})
        failed = ("event_msg", {"type": "task_complete", "last_agent_message": None, "error": {"message": "HTTP 503: no account"}})
        main = rollout(sessions, 1, "/work", begin, user("split this"))
        good = rollout(sessions, 2, "/work", begin, user("read the docs"), end, parent_thread_id=main, thread_source="subagent", agent_role="reader")
        bad = rollout(sessions, 3, "/work", begin, user("write the code"), failed, parent_thread_id=main, thread_source="subagent")
        grandchild = rollout(sessions, 4, "/work", begin, user("look it up"), parent_thread_id=good, thread_source="subagent")
        tasks = {t["id"]: t for t in self.agents_view(sessions, "--session", main)["tasks"]}
        self.assertEqual({k: (t.get("parentTaskId"), t["status"], t["description"]) for k, t in tasks.items()}, {
            f"st_main-{main}": (None, "running", "split this"),
            f"st_{good}": (f"st_main-{main}", "completed", "read the docs"),
            f"st_{bad}": (f"st_main-{main}", "error", "write the code"),
            f"st_{grandchild}": (f"st_{good}", "running", "look it up"),
        })
        self.assertEqual(tasks[f"st_{bad}"]["progress"], "error: HTTP 503: no account")

    def test_SC19_the_ci_runs_for_every_file_the_suite_checks(self):
        """A push that touches only a harness script starts the harness CI: its `paths` cover every shell script, the workflows and the folders the suite reads."""
        with open(os.path.join(REPO, ".github", "workflows", "hcodex-harness-ci.yml"), encoding="utf-8") as f:
            block = re.search(r"(?m)^    paths:\n((?:      - .*\n)+)", f.read()).group(1)
        patterns = re.findall(r'- "([^"]+)"', block)
        covers = [re.compile("^" + re.escape(p).replace(r"\*\*", ".*").replace(r"\*", "[^/]*") + "$") for p in patterns]
        needed = [os.path.relpath(script, REPO).replace("\\", "/") for script in SHELL_SCRIPTS]
        needed += [
            "scripts/harness-unit-groups.txt", "scripts/hc-agents/tail.mjs", "scripts/harness-bench/run.py", "scripts/install/hcodex-install.ps1",
            "proxies/fusebox.upstream", "proxies/fusebox/src/main.rs", "hcodex-app/src/lib/store.ts", "docs/hcodex-skills/review-code/SKILL.md",
            ".github/workflows/hcodex-release.yml", ".github/workflows/hcodex-harness-ci.yml",
        ]
        self.assertEqual([path for path in needed if not any(c.match(path) for c in covers)], [])

    def test_SC20_the_installers_and_the_release_agree_on_the_binaries(self):
        """Both installers expect exactly the programs the release workflow packs for their system."""
        with open(os.path.join(REPO, ".github", "workflows", "hcodex-release.yml"), encoding="utf-8") as f:
            packed = {"windows" if "windows" in target else "macos": names.split() for target, names in re.findall(r'(?m)^ +target: (\S+)\n +binaries: "([^"]+)"', f.read())}
        with open(os.path.join(SCRIPTS, "install", "hcodex-install.ps1"), encoding="utf-8") as f:
            ps1 = re.findall(r'"([\w-]+)"', re.search(r"(?m)^\$Binaries = @\((.*)\)", f.read()).group(1))
        with open(os.path.join(SCRIPTS, "install", "hcodex-install.sh"), encoding="utf-8") as f:
            sh = re.search(r'(?m)^BINARIES="(.*)"', f.read()).group(1).split()
        self.assertEqual({name: sorted(names) for name, names in packed.items()}, {"windows": sorted(ps1), "macos": sorted(sh)})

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
