"""RL: scripts/release-local.sh, the release made from the maintainer's own machines.

Nothing is built, nothing reaches GitHub: `build` packs pretend binaries (`--from-dir`,
`--no-verify`) for the macOS target, which is plain `tar` on every system, and `gh` is a
program of the test's own that answers from files and writes down what it was asked to
change. The script's folder of archives is the test's own (`HCODEX_RELEASE_DIR`).
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import unittest

from harness_lib import REPO, test_root_dir

BASH = shutil.which("bash") or "bash"
SCRIPT = os.path.join(REPO, "scripts", "release-local.sh").replace("\\", "/")
MAC, WIN = "hcodex-aarch64-apple-darwin.tar.gz", "hcodex-x86_64-pc-windows-msvc.zip"
MAC_TARGET, WIN_TARGET = "aarch64-apple-darwin", "x86_64-pc-windows-msvc"
PASSED = "harness tests: 12 passed, 0 failed, 0 known gaps, 0 skipped  (3s)"

# `gh`, as far as the script uses it. Reads come from files in $GH_FAKE; everything that
# would change GitHub is one line in $GH_FAKE/calls.log, its arguments apart by tabs.
FAKE_GH = r"""#!/usr/bin/env bash
set -u
d="$GH_FAKE"
all="$*"
case "$all" in
  "release view "*"--json isDraft"*) [[ -f "$d/isDraft" ]] || exit 1; cat "$d/isDraft" ;;
  "release view "*"--json targetCommitish"*) cat "$d/target" ;;
  "release view "*"--json databaseId"*) echo 7 ;;
  "release view "*"--json assets"*) ls "$d/assets" ;;
  "release view "*"--json url,assets"*) echo "https://github.test/release"; ls "$d/assets" ;;
  "release download "*)
    while [[ $# -gt 0 ]]; do [[ "$1" == "-D" ]] && dest="$2"; shift; done
    for f in "$d"/assets/*.sha256 "$d"/assets/verified-*.txt; do [[ -f "$f" ]] && cp "$f" "$dest/"; done ;;
  "api repos/"*"/assets "*) ;;
  "api repos/"*"/releases/latest "*) exit 1 ;;
  "run list "*) echo 4242 ;;
  *) (IFS=$'\t'; echo "$*") >> "$d/calls.log" ;;
esac
"""


def sha256(path: str) -> str:
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


@unittest.skipUnless(shutil.which("git") and shutil.which("bash"), "git and bash are needed")
class ReleaseLocal(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        self.box = tempfile.mkdtemp(prefix="hcodex-release-unit-", dir=test_root_dir())
        self.addCleanup(shutil.rmtree, self.box, ignore_errors=True)
        self.out = os.path.join(self.box, "release")
        self.fake = os.path.join(self.box, "gh-fake")
        tools = os.path.join(self.box, "tools")
        for folder in (self.out, os.path.join(self.fake, "assets"), tools):
            os.makedirs(folder)
        with open(os.path.join(tools, "gh"), "w", encoding="utf-8", newline="\n") as f:
            f.write(FAKE_GH)
        os.chmod(os.path.join(tools, "gh"), 0o755)
        self.head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO, capture_output=True, text=True).stdout.strip()
        self.env = {k: v for k, v in os.environ.items() if not k.upper().startswith("HCODEX_RELEASE")}
        self.env.update(
            HCODEX_RELEASE_DIR=self.out.replace("\\", "/"), HCODEX_RELEASE_REPO="someone/hcodex", HCODEX_RELEASE_PLATFORM="Darwin/arm64",
            GH_FAKE=self.fake.replace("\\", "/"), PATH=tools + os.pathsep + os.environ["PATH"],
        )

    # ---- building blocks

    def run_script(self, *args: str, **env: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [BASH, SCRIPT, *args], env={**self.env, **env}, stdin=subprocess.DEVNULL, capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=180,
        )

    def binaries(self, version: str, names=("hcodex", "codex-code-mode-host")) -> str:
        folder = os.path.join(self.box, "built")
        os.makedirs(folder, exist_ok=True)
        for name in names:
            with open(os.path.join(folder, name), "w", encoding="utf-8", newline="\n") as f:
                f.write(f'#!/bin/sh\necho "hcodex-cli {version}"\n')
            os.chmod(os.path.join(folder, name), 0o755)
        return folder.replace("\\", "/")

    def calls(self) -> list:
        path = os.path.join(self.fake, "calls.log")
        if not os.path.exists(path):
            return []
        with open(path, encoding="utf-8") as f:
            return [line.split("\t") for line in f.read().splitlines()]

    def draft(self, *, commit: str | None = None, without=(), marker_sha: dict | None = None, suite: str = PASSED):
        """A draft release on the pretend GitHub with both archives, their sums and markers."""
        commit = commit or self.head
        assets = os.path.join(self.fake, "assets")
        for name in ("isDraft", "target"):
            with open(os.path.join(self.fake, name), "w", encoding="utf-8", newline="\n") as f:
                f.write("true\n" if name == "isDraft" else commit + "\n")
        for asset, target in ((MAC, MAC_TARGET), (WIN, WIN_TARGET)):
            digest = hashlib.sha256(asset.encode()).hexdigest()
            files = {
                asset: "archive\n",
                asset + ".sha256": f"{digest}  {asset}\n",
                f"verified-{target}.txt": f"asset: {asset}\nsha256: {(marker_sha or {}).get(asset, digest)}\ncommit: {commit}\nversion: hcodex-cli 9.9.9\nsuite: {suite}\ndate: 2026-12-30T00:00:00Z\n",
            }
            for name, text in files.items():
                if name not in without:
                    with open(os.path.join(assets, name), "w", encoding="utf-8", newline="\n") as f:
                        f.write(text)

    # ---- tests

    def test_RL01_a_wrong_version_or_command_is_refused(self):
        """A version that is not x.y.z, 0.0.0, a missing version and an unknown command each end with a message and change nothing."""
        for args, said in (
            (("build", "abc"), "must look like x.y.z"),
            (("build", "0.0.0"), "0.0.0 means 'source build'"),
            (("publish",), "needs a version"),
            (("frob", "1.2.3"), "unknown command frob"),
            (("publish", "1.2.3", "--now"), "unknown argument --now"),
        ):
            with self.subTest(args=args):
                done = self.run_script(*args)
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertIn(said, done.stderr)
        self.assertEqual(os.listdir(self.out), [])
        self.assertEqual(self.calls(), [])

    def test_RL02_build_packs_what_the_workflow_packs(self):
        """`build --from-dir` makes hcodex-<target>.tar.gz with exactly the platform's programs, a `<hash>  <name>` .sha256 beside it and the commit; a binary of another version or a missing program is refused."""
        built = self.binaries("9.9.9")
        done = self.run_script("build", "9.9.9", "--from-dir", built, "--no-verify")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        folder = os.path.join(self.out, "9.9.9")
        self.assertEqual(sorted(os.listdir(folder)), ["commit", MAC, MAC + ".sha256"])
        with tarfile.open(os.path.join(folder, MAC)) as archive:
            self.assertEqual(sorted(m.name.lstrip("./") for m in archive.getmembers() if m.isfile()), ["codex-code-mode-host", "hcodex"])
        with open(os.path.join(folder, MAC + ".sha256"), encoding="utf-8") as f:
            self.assertEqual(f.read(), f"{sha256(os.path.join(folder, MAC))}  {MAC}\n")
        with open(os.path.join(folder, "commit"), encoding="utf-8") as f:
            self.assertEqual(f.read().strip(), self.head)

        other = self.run_script("build", "9.9.8", "--from-dir", built, "--no-verify")
        self.assertEqual(other.returncode, 1)
        self.assertIn("says 'hcodex-cli 9.9.9', not 9.9.8", other.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.out, "9.9.8", MAC)))
        # The version is a word of what the binary says: 9.9.91 and 19.9.9 are not 9.9.9.
        for longer in ("9.9.91", "19.9.9"):
            near = self.run_script("build", "9.9.9", "--from-dir", self.binaries(longer), "--no-verify", HCODEX_RELEASE_DIR=os.path.join(self.box, "near").replace("\\", "/"))
            self.assertEqual(near.returncode, 1, near.stdout + near.stderr)
            self.assertIn(f"says 'hcodex-cli {longer}', not 9.9.9", near.stderr)
        built = self.binaries("9.9.9")

        os.remove(os.path.join(built, "codex-code-mode-host"))
        missing = self.run_script("build", "9.9.9", "--from-dir", built, "--no-verify")
        self.assertEqual(missing.returncode, 1)
        self.assertIn("no codex-code-mode-host in", missing.stderr)

    def test_RL03_upload_takes_only_an_archive_that_passed_the_suite_here(self):
        """`upload` refuses an archive with no pass of the suite, and one that changed after its pass, before it asks GitHub for anything."""
        self.assertEqual(self.run_script("build", "9.9.9", "--from-dir", self.binaries("9.9.9"), "--no-verify").returncode, 0)
        done = self.run_script("upload", "9.9.9")
        self.assertEqual(done.returncode, 1)
        self.assertIn("has not passed the suite here", done.stderr)

        folder = os.path.join(self.out, "9.9.9")
        with open(os.path.join(folder, f"verified-{MAC_TARGET}.txt"), "w", encoding="utf-8", newline="\n") as f:
            f.write(f"asset: {MAC}\nsha256: {'0' * 64}\ncommit: {self.head}\nsuite: {PASSED}\n")
        changed = self.run_script("upload", "9.9.9")
        self.assertEqual(changed.returncode, 1)
        self.assertIn("changed since it was verified", changed.stderr)
        self.assertEqual(self.calls(), [])

    def test_RL04_the_script_and_the_workflow_pack_the_same_programs(self):
        """The script's targets, programs and archive kinds are those of the build matrix in hcodex-release.yml."""
        with open(os.path.join(REPO, ".github", "workflows", "hcodex-release.yml"), encoding="utf-8") as f:
            workflow = {t: (b.split(), a) for t, b, a in re.findall(r'(?m)^ +target: (\S+)\n +binaries: "([^"]+)"\n +archive: (\S+)', f.read())}
        with open(SCRIPT, encoding="utf-8") as f:
            script = {t: (b.split(), a) for t, b, a in re.findall(r'(?m)^ +TARGET=(\S+)\n +BINARIES="([^"]+)"\n +ARCHIVE=([\w.]+);', f.read())}
        self.assertEqual(len(workflow), 2, workflow)
        self.assertEqual(script, workflow)

    def test_RL05_upload_puts_a_verified_archive_into_a_draft(self):
        """With a pass of the suite on record, `upload` makes the draft at the build's commit and sends the archive, its .sha256 and the record; a draft of another commit, or a published release, is left alone."""
        self.assertEqual(self.run_script("build", "9.9.9", "--from-dir", self.binaries("9.9.9"), "--no-verify").returncode, 0)
        folder = os.path.join(self.out, "9.9.9")
        with open(os.path.join(folder, f"verified-{MAC_TARGET}.txt"), "w", encoding="utf-8", newline="\n") as f:
            f.write(f"asset: {MAC}\nsha256: {sha256(os.path.join(folder, MAC))}\ncommit: {self.head}\nsuite: {PASSED}\n")
        done = self.run_script("upload", "9.9.9")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        created, uploaded = self.calls()
        self.assertEqual(created[:9], ["release", "create", "hcodex-v9.9.9", "--repo", "someone/hcodex", "--draft", "--target", self.head, "--title"])
        self.assertEqual(uploaded[:6], ["release", "upload", "hcodex-v9.9.9", "--repo", "someone/hcodex", "--clobber"])
        self.assertEqual([os.path.basename(p) for p in uploaded[6:]], [MAC, MAC + ".sha256", f"verified-{MAC_TARGET}.txt"])

        os.remove(os.path.join(self.fake, "calls.log"))
        self.draft(commit="1" * 40)
        other = self.run_script("upload", "9.9.9")
        self.assertEqual(other.returncode, 1)
        self.assertIn("the draft hcodex-v9.9.9 is for commit 1111111111", other.stderr)
        with open(os.path.join(self.fake, "isDraft"), "w", encoding="utf-8", newline="\n") as f:
            f.write("false\n")
        published = self.run_script("upload", "9.9.9")
        self.assertEqual(published.returncode, 1)
        self.assertIn("already published", published.stderr)
        self.assertEqual(self.calls(), [])

    def test_RL06_publish_wants_both_platforms_tested_as_uploaded(self):
        """`publish` stops, and changes nothing, when an archive, its .sha256 or its record is missing, when an archive was uploaded again after its test, when the record is of another commit, or when the suite line is not a pass."""
        cases = (
            (dict(without=(WIN,)), f"the draft has no {WIN}"),
            (dict(without=(f"verified-{MAC_TARGET}.txt",)), f"the draft has no verified-{MAC_TARGET}.txt"),
            (dict(marker_sha={WIN: "0" * 64}), f"{WIN} was uploaded again after it was verified"),
            (dict(suite="harness tests: 11 passed, 1 failed, 0 known gaps, 0 skipped  (3s)"), "the suite line is not a pass"),
        )
        for setup, said in cases:
            with self.subTest(said=said):
                shutil.rmtree(os.path.join(self.fake, "assets"))
                os.makedirs(os.path.join(self.fake, "assets"))
                self.draft(**setup)
                done = self.run_script("publish", "9.9.9")
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertIn(said, done.stderr)
                self.assertEqual(self.calls(), [])
        no_release = self.run_script("publish", "9.9.9", GH_FAKE=os.path.join(self.box, "tools").replace("\\", "/"))
        self.assertEqual(no_release.returncode, 1)
        self.assertIn("no release hcodex-v9.9.9", no_release.stderr)

    def test_RL07_a_dry_run_shows_the_notes_and_changes_nothing(self):
        """`publish --dry-run` checks the draft, prints the notes with both install lines, and sends nothing."""
        self.draft()
        done = self.run_script("publish", "9.9.9", "--dry-run")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("nothing was changed", done.stdout)
        self.assertIn(f"hcodex 9.9.9 (commit {self.head[:9]};", done.stdout)
        self.assertIn("curl -fsSL https://github.com/someone/hcodex/releases/download/hcodex-v9.9.9/install.sh | sh", done.stdout)
        self.assertIn("irm https://github.com/someone/hcodex/releases/download/hcodex-v9.9.9/install.ps1 | iex", done.stdout)
        self.assertEqual(self.calls(), [])

    def test_RL08_publish_adds_the_installers_and_stops_the_run_the_tag_starts(self):
        """`publish` uploads install.sh, install.ps1 and SHA256SUMS.txt, turns the draft into the latest release, removes the two test records, and cancels the workflow run that the new tag started."""
        self.draft()
        done = self.run_script("publish", "9.9.9")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        calls = self.calls()
        self.assertEqual(len(calls), 5, calls)
        self.assertEqual(calls[0][:6], ["release", "upload", "hcodex-v9.9.9", "--repo", "someone/hcodex", "--clobber"])
        self.assertEqual([os.path.basename(p) for p in calls[0][6:]], ["install.sh", "install.ps1", "SHA256SUMS.txt"])
        self.assertEqual(calls[1][:8], ["release", "edit", "hcodex-v9.9.9", "--repo", "someone/hcodex", "--draft=false", "--title", "hcodex 9.9.9"])
        self.assertEqual(calls[1][8], "--notes-file")
        self.assertEqual(calls[1][10:], ["--prerelease=false", "--latest=true"])
        self.assertEqual(calls[2:4], [
            ["release", "delete-asset", "hcodex-v9.9.9", f"verified-{MAC_TARGET}.txt", "--repo", "someone/hcodex", "--yes"],
            ["release", "delete-asset", "hcodex-v9.9.9", f"verified-{WIN_TARGET}.txt", "--repo", "someone/hcodex", "--yes"],
        ])
        self.assertEqual(calls[4], ["run", "cancel", "4242", "--repo", "someone/hcodex"])
        self.assertIn("stopped the workflow run 4242", done.stdout)

        os.remove(os.path.join(self.fake, "calls.log"))
        pre = self.run_script("publish", "9.9.9-rc.1")
        self.assertEqual(pre.returncode, 0, pre.stdout + pre.stderr)
        self.assertEqual(self.calls()[1][10:], ["--prerelease=true", "--latest=false"])


if __name__ == "__main__":
    unittest.main()
