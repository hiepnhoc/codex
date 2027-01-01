"""VG: the verify gate, `[verify_gate]` in config.toml.

When a turn that changed files is about to end, the harness runs the configured command itself.
A failure goes back to the model with the end of the command's output and the turn goes on, at
most `max_rounds` times (default 2). The gate never invents work: a turn that changed nothing,
a command that cannot start or that runs out of time, and a turn without the setting all end
the way they did before; the last two tell the user why nothing was checked.
"""

import json
import os
import subprocess
import sys
import unittest

from harness_lib import WINDOWS, HarnessTest, call, say, user_texts

BYPASS = ["--dangerously-bypass-approvals-and-sandbox"] if WINDOWS else ["--sandbox", "workspace-write"]
ADD_WRONG = "*** Begin Patch\n*** Add File: answer.txt\n+wrong\n*** End Patch\n"
ADD_RIGHT = "*** Begin Patch\n*** Add File: answer.txt\n+right\n*** End Patch\n"
FIX = "*** Begin Patch\n*** Update File: answer.txt\n@@\n-wrong\n+right\n*** End Patch\n"
# Passes when answer.txt holds its argument; every run leaves a line in the log next to it.
CHECK = r'''import os, sys, time
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, "runs.log"), "a") as log:
    log.write("run\n")
if len(sys.argv) > 2:
    time.sleep(float(sys.argv[2]))
try:
    got = open("answer.txt").read().strip()
except OSError:
    got = "<no file>"
print("checking answer.txt")
if got != sys.argv[1]:
    sys.stderr.write("CHECK FAILED: answer.txt holds %r, expected %r\n" % (got, sys.argv[1]))
    sys.exit(3)
print("check passed")
'''


class VerifyGate(HarnessTest):
    def gated(self, replies, command=None, extra="", git=False):
        """A provider with `replies` and a home whose `[verify_gate]` runs the check script."""
        provider, sandbox = self.single(replies=replies)
        check = sandbox.write(os.path.join("tools", "check.py"), CHECK, base=sandbox.root)
        if command is None:
            command = [sys.executable, check, "right"]
        elif isinstance(command, list):
            command = [check if part == "CHECK" else part for part in command]
        with open(os.path.join(sandbox.home, "config.toml"), "a", encoding="utf-8", newline="\n") as f:
            f.write(f"\n[verify_gate]\ncommand = {json.dumps(command)}\n{extra}\n")
        if git:
            subprocess.run(["git", "init", "-q"], cwd=sandbox.cwd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            sandbox.write("notes.md", "already here\n", base=sandbox.cwd)
        return provider, sandbox

    def runs(self, sandbox) -> int:
        log = os.path.join(sandbox.root, "tools", "runs.log")
        if not os.path.exists(log):
            return 0
        with open(log, encoding="utf-8") as f:
            return len(f.read().split())

    def gate_texts(self, turn) -> list[str]:
        return [t for t in user_texts(turn) if "[hcodex]" in t and "check" in t]

    def test_VG01_a_failing_check_goes_back_to_the_model_and_the_turn_goes_on(self):
        """The model says done while the check fails: the next request carries the command, its exit code and the end of its output; after the fix the check passes and that answer ends the turn."""
        replies = [call("apply_patch", {"input": ADD_WRONG}, "p-1"), say("done"), call("apply_patch", {"input": FIX}, "p-2"), say("fixed now")]
        provider, sandbox = self.gated(replies)
        result = sandbox.exec("write the answer", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 4, result.output[-1200:])
        self.assertEqual(self.gate_texts(turns[1]), [])
        told = self.gate_texts(turns[2])
        self.assertEqual(len(told), 1, user_texts(turns[2]))
        for part in ("CHECK FAILED: answer.txt holds 'wrong', expected 'right'", "check.py", "Exit code: 3", "1 of 2"):
            self.assertIn(part, told[0])
        self.assertEqual(result.last_message.strip(), "fixed now", result.output[-800:])
        self.assertEqual(self.runs(sandbox), 2)

    def test_VG02_a_passing_check_adds_no_request(self):
        """The check passes on the first try: the turn ends with the model's own answer and nothing is sent to the model about it."""
        provider, sandbox = self.gated([call("apply_patch", {"input": ADD_RIGHT}, "p-1"), say("done")])
        result = sandbox.exec("write the answer", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 2, result.output[-1200:])
        self.assertEqual(result.last_message.strip(), "done")
        self.assertEqual(self.runs(sandbox), 1)

    def test_VG03_the_rounds_are_capped_and_the_user_is_told(self):
        """A check that never passes is sent back `max_rounds` times; then the turn ends with the model's last answer and a warning that the check still fails."""
        replies = [call("apply_patch", {"input": ADD_WRONG}, "p-1"), say("done 1"), say("done 2"), say("done 3"), say("never asked for")]
        provider, sandbox = self.gated(replies, extra="max_rounds = 2")
        result = sandbox.exec("write the answer", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 4, result.output[-1200:])
        self.assertIn("2 of 2", self.gate_texts(turns[3])[-1])
        self.assertEqual(result.last_message.strip(), "done 3")
        self.assertIn("still fails after 2 rounds", result.output)
        self.assertEqual(self.runs(sandbox), 3)

    def test_VG04_a_turn_that_changed_no_file_is_not_checked(self):
        """In a git repository, a turn that only ran a command and answered leaves the tree as it was: the check does not run, even though it would fail."""
        provider, sandbox = self.gated([call("exec_command", {"cmd": "echo hi"}, "c-1"), say("it says hi")], git=True)
        result = sandbox.exec("what does echo say", *BYPASS)
        self.assertEqual(len(provider.turns()), 2, result.output[-1200:])
        self.assertEqual(result.last_message.strip(), "it says hi")
        self.assertEqual(self.runs(sandbox), 0)

    def test_VG05_a_change_in_a_git_repository_is_checked(self):
        """In a git repository, a turn that added a file is checked."""
        replies = [call("apply_patch", {"input": ADD_WRONG}, "p-1"), say("done"), call("apply_patch", {"input": FIX}, "p-2"), say("fixed now")]
        provider, sandbox = self.gated(replies, git=True)
        result = sandbox.exec("write the answer", *BYPASS)
        self.assertEqual(len(provider.turns()), 4, result.output[-1200:])
        self.assertEqual(self.runs(sandbox), 2)

    def test_VG06_a_turn_without_a_tool_call_is_not_checked(self):
        """A plain answer, outside a git repository too, is never checked."""
        provider, sandbox = self.gated([say("42")])
        result = sandbox.exec("what is six times seven", *BYPASS)
        self.assertEqual(len(provider.turns()), 1, result.output[-1200:])
        self.assertEqual(self.runs(sandbox), 0)

    def test_VG07_a_check_that_runs_out_of_time_ends_the_turn_with_a_warning(self):
        """`timeout_sec` passes: the model is not blamed, the turn ends with its answer and the user reads that the check timed out."""
        provider, sandbox = self.gated(
            [call("apply_patch", {"input": ADD_RIGHT}, "p-1"), say("done")], command=[sys.executable, "CHECK", "right", "30"], extra="timeout_sec = 2"
        )
        result = sandbox.exec("write the answer", *BYPASS)
        self.assertEqual(len(provider.turns()), 2, result.output[-1200:])
        self.assertEqual(result.last_message.strip(), "done")
        self.assertIn("did not finish within 2 seconds", result.output)

    def test_VG08_a_command_that_cannot_start_ends_the_turn_with_a_warning(self):
        """A program that does not exist: nothing goes to the model, the user reads which command could not be started."""
        provider, sandbox = self.gated([call("apply_patch", {"input": ADD_RIGHT}, "p-1"), say("done")], command=["no-such-program-hcodex-vg08", "--check"])
        result = sandbox.exec("write the answer", *BYPASS)
        self.assertEqual(len(provider.turns()), 2, result.output[-1200:])
        self.assertEqual(result.last_message.strip(), "done")
        self.assertIn("could not start `no-such-program-hcodex-vg08 --check`", result.output)

    def test_VG09_a_command_given_as_one_string_runs_in_the_shell(self):
        """`command = "..."` is a shell line (so `&&` and `npm`-style shims work); a failure inside it reaches the model like any other."""
        replies = [call("apply_patch", {"input": ADD_WRONG}, "p-1"), say("done"), call("apply_patch", {"input": FIX}, "p-2"), say("fixed now")]
        provider, sandbox = self.gated(replies, command="echo before-the-check && python ../tools/check.py right")
        if not WINDOWS:
            with open(os.path.join(sandbox.home, "config.toml"), encoding="utf-8") as f:
                text = f.read().replace("&& python ", f"&& {sys.executable} ")
            sandbox.write_config(text)
        result = sandbox.exec("write the answer", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 4, result.output[-1200:])
        self.assertIn("CHECK FAILED", self.gate_texts(turns[2])[0])
        self.assertIn("before-the-check", self.gate_texts(turns[2])[0])

    def test_VG10_without_the_setting_nothing_is_run(self):
        """No `[verify_gate]`: a turn that changed a file ends as before."""
        provider, sandbox = self.single(replies=[call("apply_patch", {"input": ADD_WRONG}, "p-1"), say("done")])
        result = sandbox.exec("write the answer", *BYPASS)
        self.assertEqual(len(provider.turns()), 2, result.output[-1200:])
        self.assertNotIn("verify", result.output.lower().replace("verify_gate", ""))

    def test_VG11_strict_makes_an_unverified_ending_an_error(self):
        """Without `strict`, a check that still fails ends the turn as a success (exit 0, VG03). With `strict = true` the same ending is an error: `hcodex exec` exits non-zero, so a script can tell."""
        replies = [call("apply_patch", {"input": ADD_WRONG}, "p-1"), say("done 1"), say("done 2"), say("never asked for")]
        provider, sandbox = self.gated(list(replies), extra="max_rounds = 1")
        advised = sandbox.exec("write the answer", *BYPASS)
        self.assertIn("still fails after 1 round", advised.output)
        self.assertEqual(advised.returncode, 0, advised.output[-1200:])
        provider, sandbox = self.gated(list(replies), extra="max_rounds = 1\nstrict = true")
        strict = sandbox.exec("write the answer", *BYPASS)
        self.assertEqual(len(provider.turns()), 3, strict.output[-1200:])
        self.assertIn("still fails after 1 round", strict.output)
        self.assertNotEqual(strict.returncode, 0, strict.output[-1200:])
        # The turn ended as a failed one: the model's answer is still printed, and the file of
        # `-o` holds nothing a script could take for a verified answer.
        self.assertIn("done 2", strict.output)
        self.assertEqual(strict.last_message.strip(), "")
        self.assertEqual(advised.last_message.strip(), "done 2")

    def test_VG12_a_strict_check_that_cannot_start_is_an_error_too(self):
        """`strict = true` and a program that does not exist: nothing was checked, and the exit code says so."""
        provider, sandbox = self.gated(
            [call("apply_patch", {"input": ADD_RIGHT}, "p-1"), say("done")], command=["no-such-program-hcodex-vg12"], extra="strict = true"
        )
        result = sandbox.exec("write the answer", *BYPASS)
        self.assertEqual(len(provider.turns()), 2, result.output[-1200:])
        self.assertIn("could not start `no-such-program-hcodex-vg12`", result.output)
        self.assertNotEqual(result.returncode, 0, result.output[-1200:])

    def test_VG13_a_check_that_prints_megabytes_reaches_the_model_as_its_last_lines(self):
        """Four megabytes of output before the verdict: the harness keeps the end only, and the model reads the verdict in a message of a few thousand characters."""
        noisy = "import sys\nfor n in range(40000):\n    print('noise %d ' % n + 'x' * 100)\nprint('VERDICT: 3 tests failed')\nsys.exit(5)\n"
        replies = [call("apply_patch", {"input": ADD_WRONG}, "p-1"), say("done"), say("giving up")]
        provider, sandbox = self.gated(replies, command=[sys.executable, "NOISY"], extra="max_rounds = 1")
        noisy_path = sandbox.write(os.path.join("tools", "noisy.py"), noisy, base=sandbox.root)
        with open(os.path.join(sandbox.home, "config.toml"), encoding="utf-8") as f:
            sandbox.write_config(f.read().replace('"NOISY"', json.dumps(noisy_path)))
        result = sandbox.exec("write the answer", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 3, result.output[-1200:])
        told = self.gate_texts(turns[2])
        self.assertEqual(len(told), 1, user_texts(turns[2]))
        self.assertIn("VERDICT: 3 tests failed", told[0])
        self.assertIn("Exit code: 5", told[0])
        self.assertIn("[...]", told[0])
        self.assertNotIn("noise 0 ", told[0])
        self.assertLess(len(told[0]), 6000)

    def test_VG14_an_edit_that_keeps_size_and_time_is_still_checked(self):
        """In a git repository a file that was already changed is rewritten with other content of the same length, and its old time of change is put back: the tree differs in content only, and the check runs."""
        swap = "import os\nst = os.stat('answer.txt')\nopen('answer.txt', 'w', newline='\\n').write('right\\n')\nos.utime('answer.txt', ns=(st.st_atime_ns, st.st_mtime_ns))\n"
        python = "python" if WINDOWS else sys.executable
        provider, sandbox = self.gated([call("exec_command", {"cmd": f"{python} ../tools/swap.py"}, "c-1"), say("swapped")], git=True)
        sandbox.write(os.path.join("tools", "swap.py"), swap, base=sandbox.root)
        answer = os.path.join(sandbox.cwd, "answer.txt")
        with open(answer, "w", encoding="utf-8", newline="\n") as f:
            f.write("wrong\n")
        before = os.stat(answer)
        result = sandbox.exec("swap the answer", *BYPASS)
        after = os.stat(answer)
        with open(answer, encoding="utf-8") as f:
            self.assertEqual(f.read(), "right\n", result.output[-1200:])
        self.assertEqual((before.st_size, before.st_mtime_ns), (after.st_size, after.st_mtime_ns))
        self.assertEqual(len(provider.turns()), 2, result.output[-1200:])
        self.assertEqual(self.runs(sandbox), 1)


if __name__ == "__main__":
    unittest.main()
