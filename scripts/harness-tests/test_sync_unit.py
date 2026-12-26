"""SY: the git part of scripts/sync-upstream.sh, against throwaway repositories.

Every test makes an "upstream" repository and a clone of it with a `my-harness` branch, and runs
the real script there with `--no-build` or `--check`: nothing is built, installed or fetched
from the network. HOME, the git configuration and the remotes are the test's own; the script
finds its repository from the working directory, so this checkout is never touched, and each
test checks that at the end.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import unittest

from harness_lib import REPO, test_root_dir

BASH = shutil.which("bash") or "bash"
SYNC = os.path.join(REPO, "scripts", "sync-upstream.sh").replace("\\", "/")
SCHEMA = "codex-rs/core/config.schema.json"


def this_checkout() -> tuple:
    """What a sync that ran in the wrong repository would change."""
    git = lambda *args: subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True).stdout  # noqa: E731
    folder = git("rev-parse", "--absolute-git-dir").strip()
    return git("rev-parse", "HEAD"), git("branch", "--show-current"), git("tag", "-l", "harness-pre-sync-*"), sorted(n for n in os.listdir(folder) if n.startswith("rebase"))


@unittest.skipUnless(shutil.which("git") and shutil.which("bash"), "git and bash are needed")
class Sync(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        before = this_checkout()
        self.addCleanup(lambda: self.assertEqual(this_checkout(), before, "a sync test changed this checkout"))
        self.box = tempfile.mkdtemp(prefix="hcodex-sync-unit-", dir=test_root_dir())
        self.addCleanup(shutil.rmtree, self.box, ignore_errors=True)
        self.home = os.path.join(self.box, "home")
        self.up = os.path.join(self.box, "upstream")
        self.work = os.path.join(self.box, "work")
        os.makedirs(self.home)
        config = os.path.join(self.box, "gitconfig")
        with open(config, "w", encoding="utf-8") as f:
            f.write("[user]\n\tname = Some User\n\temail = some.user@mail.test\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[gc]\n\tauto = 0\n")
        self.env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("GIT_", "HCODEX_", "CODEX_"))}
        self.env.update(HOME=self.home, GIT_CONFIG_GLOBAL=config, GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0")

        os.makedirs(self.up)
        self.git("init", "-q", at=self.up)
        self.commit(self.up, "first", {"codex-rs/a.txt": "one\ntwo\nthree\n", SCHEMA: '{"base": 1}\n', "README.md": "x\n"})
        self.git("clone", "-q", "--origin", "upstream", self.up, self.work, at=self.box)
        self.git("checkout", "-q", "-b", "my-harness")
        self.commit(self.work, "harness patch", {"codex-rs/a.txt": "one\ntwo, patched\nthree\n", "codex-rs/hcodex.txt": "ours\n"})
        self.tip = self.rev("my-harness")

    # ---- building blocks

    def git(self, *args: str, at: str | None = None) -> str:
        done = subprocess.run(["git", *args], cwd=at or self.work, env=self.env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)
        self.assertEqual(done.returncode, 0, f"git {' '.join(args)}\n{done.stdout}{done.stderr}")
        return done.stdout.strip()

    def rev(self, name: str) -> str:
        return self.git("rev-parse", name)

    def commit(self, repo: str, message: str, files: dict):
        for name, text in files.items():
            path = os.path.join(repo, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        self.git("add", "-A", at=repo)
        self.git("commit", "-q", "-m", message, at=repo)

    def read(self, name: str) -> str:
        with open(os.path.join(self.work, name), encoding="utf-8") as f:
            return f.read()

    def sync(self, *args: str) -> tuple[int, str]:
        done = subprocess.run([BASH, SYNC, *args], cwd=self.work, env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=300)
        return done.returncode, done.stdout.decode("utf-8", "replace")

    def missing(self) -> int:
        """Commits of upstream the harness branch does not have."""
        return int(self.git("rev-list", "--count", "my-harness..upstream/main"))

    def tags(self) -> list[str]:
        return self.git("tag", "-l", "harness-pre-sync-*").split()

    def upstream_conflicts(self):
        self.commit(self.up, "upstream edits the same line", {"codex-rs/a.txt": "one\ntwo, upstream\nthree\n"})

    # ---- the cases

    def test_SY01_a_clean_sync_puts_the_harness_on_top_of_upstream(self):
        """A sync without conflicts moves main to upstream, rebases my-harness on it, keeps the harness's change and tags where it was; a second run is `already up to date`."""
        self.commit(self.up, "upstream adds a file", {"codex-rs/b.txt": "new\n"})
        code, output = self.sync("--no-build")
        self.assertEqual(code, 0, output)
        self.assertEqual(self.missing(), 0)
        self.assertEqual(self.rev("main"), self.rev("upstream/main"))
        self.assertEqual(self.git("branch", "--show-current"), "my-harness")
        self.assertEqual((self.read("codex-rs/a.txt"), self.read("codex-rs/b.txt")), ("one\ntwo, patched\nthree\n", "new\n"))
        self.assertEqual([self.rev(tag) for tag in self.tags()], [self.tip])
        code, output = self.sync("--no-build")
        self.assertEqual(code, 0, output)
        self.assertIn("already up to date", output)

    def test_SY02_a_conflict_undone_is_met_again_by_the_next_sync(self):
        """A conflict stops the sync with exit 1 and a tag of the old tip; after the printed `rebase --abort && reset --hard <tag>` the next run stops on it again instead of calling the old harness up to date."""
        self.upstream_conflicts()
        for run in ("first", "after undoing it"):
            with self.subTest(run=run):
                code, output = self.sync("--no-build")
                self.assertEqual(code, 1, output)
                self.assertIn("Rebase conflict", output)
                self.assertNotIn("already up to date", output)
                tag = output.split("git reset --hard ")[1].split(")")[0].strip()
                self.assertEqual(self.rev(tag), self.tip)
                self.git("rebase", "--abort")
                self.git("reset", "-q", "--hard", tag)
                self.assertEqual(self.missing(), 1)

    def test_SY03_a_rebase_that_never_starts_is_not_a_success(self):
        """When git refuses to start the rebase (here a pre-rebase hook), the sync stops with an error before any build and leaves the harness branch where it was."""
        self.commit(self.up, "upstream adds a file", {"codex-rs/b.txt": "new\n"})
        hook = os.path.join(self.work, ".git", "hooks", "pre-rebase")
        os.makedirs(os.path.dirname(hook), exist_ok=True)
        with open(hook, "w", encoding="utf-8", newline="\n") as f:
            f.write("#!/bin/sh\necho not today >&2\nexit 1\n")
        os.chmod(hook, 0o755)
        code, output = self.sync("--no-build")
        self.assertEqual(code, 1, output)
        self.assertIn("did not start", output)
        self.assertNotIn("harness commits on top of main", output)
        self.assertEqual((self.rev("my-harness"), self.git("branch", "--show-current")), (self.tip, "my-harness"))

    def test_SY04_an_untracked_file_in_the_way_is_named_and_kept(self):
        """An untracked file that upstream has added since stops the sync on the harness branch, with git's message naming it, and the file keeps its content."""
        self.commit(self.up, "upstream adds a file", {"notes.txt": "upstream's\n"})
        with open(os.path.join(self.work, "notes.txt"), "w", encoding="utf-8", newline="\n") as f:
            f.write("mine\n")
        code, output = self.sync("--no-build")
        self.assertEqual(code, 1, output)
        self.assertIn("notes.txt", output)
        self.assertEqual(self.read("notes.txt"), "mine\n")
        self.assertEqual((self.rev("my-harness"), self.git("branch", "--show-current")), (self.tip, "my-harness"))

    def test_SY05_a_generated_file_is_resolved_and_noted(self):
        """A conflict only in a generated file takes upstream's copy, finishes the rebase and lists the file for the build to regenerate."""
        self.commit(self.work, "harness schema", {SCHEMA: '{"base": 1, "ours": 1}\n'})
        self.commit(self.up, "upstream schema", {SCHEMA: '{"base": 2}\n'})
        code, output = self.sync("--no-build")
        self.assertEqual(code, 0, output)
        self.assertEqual(self.missing(), 0)
        self.assertEqual(self.read(SCHEMA), '{"base": 2}\n')
        self.assertEqual(self.read("codex-rs/hcodex.txt"), "ours\n")
        with open(os.path.join(self.work, ".git", "hcodex-regen"), encoding="utf-8") as f:
            self.assertEqual(f.read().split(), [SCHEMA])

    def test_SY06_a_dirty_tree_is_refused(self):
        """Uncommitted changes in a tracked file stop the sync before anything moves; the change stays."""
        self.commit(self.up, "upstream adds a file", {"codex-rs/b.txt": "new\n"})
        with open(os.path.join(self.work, "README.md"), "w", encoding="utf-8", newline="\n") as f:
            f.write("being edited\n")
        main = self.rev("main")
        code, output = self.sync("--no-build")
        self.assertEqual(code, 1, output)
        self.assertIn("uncommitted changes", output)
        self.assertEqual((self.read("README.md"), self.rev("main"), self.rev("my-harness")), ("being edited\n", main, self.tip))
        self.assertEqual(self.tags(), [])

    def test_SY07_check_reports_conflicts_and_changes_nothing(self):
        """`--check` exits 0 when upstream would merge, 2 with the names of the files that would conflict, writes the result to ~/.hcodex/sync-status.txt, and moves no branch."""
        main = self.rev("main")
        self.commit(self.up, "upstream adds a file", {"codex-rs/b.txt": "new\n"})
        code, output = self.sync("--check")
        self.assertEqual(code, 0, output)
        self.assertIn("upstream is 1 commit(s) ahead; 0 file(s) would conflict", output)
        self.upstream_conflicts()
        code, output = self.sync("--check")
        self.assertEqual(code, 2, output)
        self.assertIn("upstream is 2 commit(s) ahead; 1 file(s) would conflict", output)
        self.assertIn("conflict: codex-rs/a.txt", output)
        with open(os.path.join(self.home, ".hcodex", "sync-status.txt"), encoding="utf-8") as f:
            self.assertIn("conflict: codex-rs/a.txt", f.read())
        self.assertEqual((self.rev("main"), self.rev("my-harness"), self.tags()), (main, self.tip, []))

    def test_SY08_a_main_with_commits_of_its_own_is_not_overwritten(self):
        """When main cannot be fast-forwarded to upstream, the sync says so and moves neither branch."""
        self.commit(self.up, "upstream adds a file", {"codex-rs/b.txt": "new\n"})
        self.git("checkout", "-q", "main")
        self.commit(self.work, "a commit made on main by mistake", {"own.txt": "x\n"})
        own = self.rev("main")
        self.git("checkout", "-q", "my-harness")
        code, output = self.sync("--no-build")
        self.assertEqual(code, 1, output)
        self.assertIn("cannot be fast-forwarded", output)
        self.assertEqual((self.rev("main"), self.rev("my-harness")), (own, self.tip))

    def test_SY09_every_snapshot_the_harness_changes_has_a_test_that_writes_it(self):
        """`--snapshot-tests` names a test for each TUI snapshot that carries a harness change (the sync regenerates them by running those), and fails for a file no test writes."""
        folder = os.path.join(REPO, "codex-rs", "tui", "src", "snapshots")
        named = {
            "codex_tui__app__tests__path_backed_agent_picker.snap": "open_agent_picker_selects_path_backed_agent",
            "codex_tui__app__tests__untracked_thread_notifications_agent_picker.snap": "archived_untracked_threads_do_not_appear_in_agent_picker",
        }
        run = lambda *paths: subprocess.run([BASH, SYNC, "--snapshot-tests", *paths], cwd=REPO, env=self.env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=120)  # noqa: E731
        done = run(*(os.path.join(folder, name).replace("\\", "/") for name in named))
        self.assertEqual((done.returncode, done.stdout.split()), (0, list(named.values())), done.stderr)
        nobody = os.path.join(self.box, "codex_tui__nobody.snap").replace("\\", "/")
        with open(nobody, "w", encoding="utf-8") as f:
            f.write("---\nsource: tui/src/app/tests.rs\nexpression: x\n---\n")
        done = run(nobody)
        self.assertEqual((done.returncode, done.stdout), (1, ""))
        self.assertIn("codex_tui__nobody.snap", done.stderr)


if __name__ == "__main__":
    unittest.main()
