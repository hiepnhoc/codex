"""RQ (continued): what the harness does so that cheap, non-OpenAI models can edit files
and recover from their own tool-call mistakes.

- `apply_patch` reaches every proxy model as a plain function with one `input` string
  (OpenAI's `custom` tool type never survives a gateway), and a call to it applies the patch.
- A tool-call opener that a gateway leaves in the assistant text (DeepSeek's
  `<｜DSML｜function_calls`) is cut off the message.
- A tool call with arguments that are not JSON gets an error back the model can act on,
  and the turn goes on instead of dying.
- A patch written as a unified diff (`--- a/x`, `+++ b/x`, `@@ -1,3 +1,4 @@`), the dialect a
  model that never saw the apply_patch grammar falls back to, is repaired and applied.
- A call to `read_mcp_resource` with an invented server name gets an error naming the servers
  that exist and pointing at the shell.
- A patch whose Update hunk changes no line (the function written again without `-`/`+`) is
  answered with "applied nothing" and the way to write a change, not with "Success".
- A patch whose context lines lost their one-space prefix (deepseek writes `}` at column 0) is
  repaired and applied; the lines around the change keep the file's own text.
- The same line in a unified diff stays part of its hunk, so a hunk that fits two places changes
  the one it names; a hunk that only adds lines and gives nothing but a line number is refused.
- A hunk that has only new lines under a `@@` header is refused too, with the ways to write it.
- A model that used tools and then ends its turn mid-work ("Now let me check the file:") or with
  an empty message is asked to continue; a turn without tools, or a real answer, is left alone.
  `features.hcodex_unfinished_turn_nudge = false` turns that off.
- With `features.hcodex_turn_meter` (a trial, off by default) the model sees one line after each
  tool step: its context use and the turn's elapsed time.
"""

import json
import os
import sys
import unittest

from harness_lib import WINDOWS, HarnessTest, Reply, _stream, call, call_item, find_tool, item_text, output_for, say, system_texts, tool_names, user_texts

HERE = os.path.dirname(os.path.abspath(__file__))
PATCH = "*** Begin Patch\n*** Add File: made-by-patch.txt\n+hello from apply_patch\n+second line\n*** End Patch\n"
UNIFIED_DIFF = (
    "diff --git a/pricing.py b/pricing.py\n--- a/pricing.py\n+++ b/pricing.py\n"
    "@@ -1,3 +1,3 @@ def bill(units):\n def bill(units):\n-    return units - 1\n+    return units\n"
)
PRICING = "def bill(units):\n    return units - 1\n"
BYPASS = ["--dangerously-bypass-approvals-and-sandbox"] if WINDOWS else ["--sandbox", "workspace-write"]


class RequestTools(HarnessTest):
    def test_RQ09_apply_patch_is_offered_as_a_function_with_an_input_string(self):
        """A proxy model gets `apply_patch` as a function tool whose only parameter is the `input` string."""
        provider, sandbox = self.single()
        result = sandbox.exec("hi")
        body = provider.turns()[0]
        names = tool_names(body)
        self.assertIn("apply_patch", names, f"tools sent: {names}\n{result.output[-600:]}")
        tool = next(t for t in body.get("tools", []) if isinstance(t, dict) and t.get("name") == "apply_patch")
        self.assertEqual(tool.get("type"), "function", tool)
        params = tool.get("parameters") or {}
        self.assertEqual(sorted((params.get("properties") or {}).keys()), ["input"], tool)
        self.assertEqual(list(params.get("required") or []), ["input"], tool)
        self.assertNotIn("custom", [t.get("type") for t in body.get("tools", []) if isinstance(t, dict)])

    def test_RQ10_apply_patch_function_call_applies_the_patch(self):
        """A function call `apply_patch {input: <patch>}` writes the file, and the result goes back as a function_call_output."""
        provider, sandbox = self.single(replies=[call("apply_patch", {"input": PATCH}, "patch-1"), say("done")])
        # Without the Windows sandbox service, workspace-write cannot be enforced; the bypass
        # flag still exercises the same handler and the same output path.
        mode = ["--dangerously-bypass-approvals-and-sandbox"] if WINDOWS else ["--sandbox", "workspace-write"]
        result = sandbox.exec("make the file", *mode)
        made = os.path.join(sandbox.cwd, "made-by-patch.txt")
        self.assertTrue(os.path.exists(made), result.output[-800:])
        with open(made, encoding="utf-8") as f:
            self.assertEqual(f.read(), "hello from apply_patch\nsecond line\n")
        turns = provider.turns()
        self.assertGreaterEqual(len(turns), 2, result.output[-800:])
        # The call was a function_call, so its output must be a function_call_output (a
        # custom_tool_call_output would be an orphan and the call would be closed as "aborted").
        self.assertIn("Success", output_for(turns[1], "patch-1") or "", f"outputs: {[i.get('type') for i in turns[1].get('input', []) if isinstance(i, dict)]}")
        self.assertNotIn("custom_tool_call_output", [i.get("type") for i in turns[1].get("input", []) if isinstance(i, dict)])

    def test_RQ13_a_unified_diff_in_apply_patch_is_repaired_and_applied(self):
        """`apply_patch` with a unified diff as input (what a model without the grammar writes) edits the file and reports Success."""
        provider, sandbox = self.single(replies=[call("apply_patch", {"input": UNIFIED_DIFF}, "patch-2"), say("done")])
        with open(os.path.join(sandbox.cwd, "pricing.py"), "w", encoding="utf-8", newline="\n") as f:
            f.write(PRICING)
        result = sandbox.exec("fix the off-by-one", *BYPASS)
        with open(os.path.join(sandbox.cwd, "pricing.py"), encoding="utf-8") as f:
            self.assertEqual(f.read(), "def bill(units):\n    return units\n", result.output[-800:])
        turns = provider.turns()
        self.assertGreaterEqual(len(turns), 2, result.output[-800:])
        self.assertIn("Success", output_for(turns[1], "patch-2") or "", output_for(turns[1], "patch-2"))

    def test_RQ22_a_patch_that_changes_no_line_is_an_error_not_a_success(self):
        """`apply_patch` with an Update hunk of context lines only (no `-`/`+`) tells the model nothing was applied and how to write the change; the file stays as it was and the turn goes on."""
        no_change = "*** Begin Patch\n*** Update File: pricing.py\n@@ def bill(units):\n    return units - 1\n*** End Patch\n"
        fixed = "*** Begin Patch\n*** Update File: pricing.py\n@@ def bill(units):\n-    return units - 1\n+    return units\n*** End Patch\n"
        replies = [call("apply_patch", {"input": no_change}, "patch-4"), call("apply_patch", {"input": fixed}, "patch-5"), say("done")]
        provider, sandbox = self.single(replies=replies)
        with open(os.path.join(sandbox.cwd, "pricing.py"), "w", encoding="utf-8", newline="\n") as f:
            f.write(PRICING)
        result = sandbox.exec("fix the off-by-one", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 3, result.output[-800:])
        feedback = output_for(turns[1], "patch-4") or ""
        self.assertIn("applied nothing", feedback, feedback)
        self.assertIn("`pricing.py`", feedback)
        self.assertIn("-old line\n+new line", feedback)
        self.assertNotIn("Success", feedback)
        self.assertIn("Success", output_for(turns[2], "patch-5") or "", output_for(turns[2], "patch-5"))
        with open(os.path.join(sandbox.cwd, "pricing.py"), encoding="utf-8") as f:
            self.assertEqual(f.read(), "def bill(units):\n    return units\n", result.output[-800:])

    def test_RQ24_a_context_line_without_its_leading_space_is_repaired(self):
        """`apply_patch` whose context lines lost their one-space prefix (a `}` at column 0) is applied: only the `-`/`+` line changes and every other line of the file stays as it was."""
        before = '{\n  "base_url": "https://api.example.test",\n  "timeout_seconds": 10,\n  "max_retries": 3\n}\n'
        # Verbatim from deepseek-3.2 (bench of 12/12/2026); no `*** End Patch` on its second try.
        patch = '*** Begin Patch\n*** Update File: config.json\n@@ {\n  "base_url": "https://api.example.test",\n  "timeout_seconds": 10,\n-  "max_retries": 3\n+  "retry_limit": 3\n}'
        provider, sandbox = self.single(replies=[call("apply_patch", {"input": patch}, "patch-6"), say("done")])
        with open(os.path.join(sandbox.cwd, "config.json"), "w", encoding="utf-8", newline="\n") as f:
            f.write(before)
        result = sandbox.exec("rename the key", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 2, result.output[-800:])
        self.assertIn("Success", output_for(turns[1], "patch-6") or "", output_for(turns[1], "patch-6"))
        with open(os.path.join(sandbox.cwd, "config.json"), encoding="utf-8") as f:
            self.assertEqual(f.read(), before.replace("max_retries", "retry_limit"), result.output[-800:])

    def test_RQ27_a_unified_diff_changes_the_function_its_context_names(self):
        """A unified diff whose context line `def second():` has no leading space changes that function, not the first one with the same body."""
        before = "def first():\n    return 1\n\n\ndef second():\n    return 1\n"
        diff = "--- a/twins.py\n+++ b/twins.py\n@@ -5,2 +5,2 @@\ndef second():\n-    return 1\n+    return 2\n"
        provider, sandbox = self.single(replies=[call("apply_patch", {"input": diff}, "patch-7"), say("done")])
        with open(os.path.join(sandbox.cwd, "twins.py"), "w", encoding="utf-8", newline="\n") as f:
            f.write(before)
        result = sandbox.exec("make second return 2", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 2, result.output[-800:])
        self.assertIn("Success", output_for(turns[1], "patch-7") or "", output_for(turns[1], "patch-7"))
        with open(os.path.join(sandbox.cwd, "twins.py"), encoding="utf-8") as f:
            self.assertEqual(f.read(), "def first():\n    return 1\n\n\ndef second():\n    return 2\n", result.output[-800:])

    def test_RQ28_new_lines_with_only_a_line_number_are_refused(self):
        """A unified hunk that only adds lines (`@@ -1,0 +1 @@`, no context) is answered with how to name the place; the lines do not land at the end of the file."""
        diff = "--- a/pricing.py\n+++ b/pricing.py\n@@ -1,0 +1 @@\n+import math\n"
        placed = "*** Begin Patch\n*** Update File: pricing.py\n@@\n+import math\n def bill(units):\n*** End Patch\n"
        replies = [call("apply_patch", {"input": diff}, "patch-8"), call("apply_patch", {"input": placed}, "patch-9"), say("done")]
        provider, sandbox = self.single(replies=replies)
        with open(os.path.join(sandbox.cwd, "pricing.py"), "w", encoding="utf-8", newline="\n") as f:
            f.write(PRICING)
        result = sandbox.exec("import math at the top", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 3, result.output[-800:])
        feedback = output_for(turns[1], "patch-8") or ""
        self.assertIn("applied nothing", feedback, feedback)
        self.assertIn("only adds lines", feedback, feedback)
        self.assertNotIn("Success", feedback)
        self.assertIn("Success", output_for(turns[2], "patch-9") or "", output_for(turns[2], "patch-9"))
        with open(os.path.join(sandbox.cwd, "pricing.py"), encoding="utf-8") as f:
            self.assertEqual(f.read(), "import math\n" + PRICING, result.output[-800:])

    def test_RQ30_new_lines_alone_under_a_header_that_names_a_line_are_refused(self):
        """A hunk with the line to replace in its `@@` header and only the new line below it is answered with how to write it; the new line does not land at the end of the file."""
        head = "*** Begin Patch\n*** Update File: pricing.py\n@@ def bill(units):\n"
        alone = head + "+def bill(units, free=1):\n*** End Patch\n"
        written = head + "-def bill(units):\n+def bill(units, free=1):\n*** End Patch\n"
        replies = [call("apply_patch", {"input": alone}, "patch-10"), call("apply_patch", {"input": written}, "patch-11"), say("done")]
        provider, sandbox = self.single(replies=replies)
        with open(os.path.join(sandbox.cwd, "pricing.py"), "w", encoding="utf-8", newline="\n") as f:
            f.write(PRICING)
        result = sandbox.exec("give bill a free parameter", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 3, result.output[-800:])
        feedback = output_for(turns[1], "patch-10") or ""
        self.assertIn("To replace line 1, write it as a `-` line", feedback, feedback)
        self.assertNotIn("Success", feedback)
        self.assertIn("Success", output_for(turns[2], "patch-11") or "", output_for(turns[2], "patch-11"))
        with open(os.path.join(sandbox.cwd, "pricing.py"), encoding="utf-8") as f:
            self.assertEqual(f.read(), PRICING.replace("(units)", "(units, free=1)"), result.output[-800:])

    def patched(self, files: dict, *patches: str):
        """Run one `apply_patch` call per patch on a folder that holds `files`. Returns the folder, the answer to each call, and the output of the run."""
        replies = [call("apply_patch", {"input": patch}, f"p-{n}") for n, patch in enumerate(patches)]
        provider, sandbox = self.single(replies=[*replies, say("done")])
        for name, text in files.items():
            with open(os.path.join(sandbox.cwd, name), "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        result = sandbox.exec("apply it", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), len(patches) + 1, result.output[-800:])
        return sandbox.cwd, [output_for(turns[n + 1], f"p-{n}") or "" for n in range(len(patches))], result.output[-800:]

    def read(self, folder: str, name: str):
        """The text of a file, or None when it is not there."""
        try:
            with open(os.path.join(folder, name), encoding="utf-8", newline="") as f:
                return f.read()
        except FileNotFoundError:
            return None

    def test_RQ33_a_move_to_the_file_itself_edits_it_where_it_is(self):
        """`*** Move to: ./a.py` under `*** Update File: a.py`, and a diff with `--- a.py` / `+++ ./a.py`, change the file and leave it there. Both used to write the file and then remove it, with the answer "Success"."""
        as_move = "*** Begin Patch\n*** Update File: a.py\n*** Move to: ./a.py\n@@\n-x = 1\n+x = 2\n*** End Patch\n"
        as_diff = "--- a.py\n+++ ./a.py\n@@ -1 +1 @@\n-x = 2\n+x = 3\n"
        folder, answers, output = self.patched({"a.py": "x = 1\n"}, as_move, as_diff)
        self.assertIn("Success", answers[0], answers[0])
        self.assertIn("Success", answers[1], answers[1])
        self.assertEqual(self.read(folder, "a.py"), "x = 3\n", output)
        self.assertEqual(os.listdir(folder), ["a.py"])

    def test_RQ34_a_rename_to_the_same_letters_in_another_case_never_loses_the_file(self):
        """`--- a/Readme.md` / `+++ b/README.md` where both names are one file (Windows, macOS) is refused with the reason and the file is as it was; it used to be written and then removed. Where they are two files it is an ordinary rename."""
        diff = "--- a/Readme.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new\n"
        folder, answers, output = self.patched({"Readme.md": "old\n"}, diff)
        # Whether this folder has one file for a name in two cases.
        with open(os.path.join(folder, "Case.probe"), "w", encoding="utf-8"):
            pass
        one_file = os.path.exists(os.path.join(folder, "CASE.PROBE"))
        os.remove(os.path.join(folder, "Case.probe"))
        if one_file:
            self.assertIn("`README.md` is another name of", answers[0], answers[0])
            self.assertIn("To rename the file, use a shell command.", answers[0], answers[0])
            self.assertNotIn("Success", answers[0])
            self.assertEqual(os.listdir(folder), ["Readme.md"], output)
            self.assertEqual(self.read(folder, "Readme.md"), "old\n")
        else:
            self.assertIn("Success", answers[0], answers[0])
            self.assertEqual(os.listdir(folder), ["README.md"], output)
            self.assertEqual(self.read(folder, "README.md"), "new\n")

    def test_RQ35_a_hunk_above_the_one_before_it_is_not_applied_further_down(self):
        """Two hunks in the wrong order, and lower in the file a function that looks like the one meant: the patch is refused with "put the hunks in file order" and nothing changes. It used to change the look-alike and answer "Success". In file order the same hunks apply."""
        before = "def a():\n    x = 1\n    y = 1\n\ndef mid():\n    pass\n\ndef b():\n    x = 1\n    log()\n    y = 1\n"
        for_mid = "@@\n-    pass\n+    return 0\n"
        for_a = "@@\n-    x = 1\n+    x = 2\n-    y = 1\n+    y = 2\n"
        head = "*** Begin Patch\n*** Update File: m.py\n"
        folder, answers, output = self.patched({"m.py": before}, head + for_mid + for_a + "*** End Patch\n")
        self.assertIn("put the hunks in file order", answers[0], answers[0])
        self.assertNotIn("Success", answers[0])
        self.assertEqual(self.read(folder, "m.py"), before, output)

        folder, answers, output = self.patched({"m.py": before}, head + for_a + for_mid + "*** End Patch\n")
        self.assertIn("Success", answers[0], answers[0])
        after = "def a():\n    x = 2\n    y = 2\n\ndef mid():\n    return 0\n\ndef b():\n    x = 1\n    log()\n    y = 1\n"
        self.assertEqual(self.read(folder, "m.py"), after, output)

    def test_RQ36_a_new_file_is_not_written_with_a_line_missing(self):
        """A diff for a new file with one line that lost its `+` is refused with the file and the line named, and no file is written; it used to be written without that line. With every `+` in place it is written whole."""
        short = "--- /dev/null\n+++ b/conf.py\n@@\n+A = 1\nB = 2\n+C = 3\n"
        whole = "--- /dev/null\n+++ b/conf.py\n@@\n+A = 1\n+B = 2\n+C = 3\n"
        folder, answers, output = self.patched({}, short)
        self.assertNotIn("Success", answers[0], answers[0])
        self.assertIn("under `*** Add File: conf.py` the line `B = 2` does not start with `+`", answers[0], answers[0])
        self.assertIsNone(self.read(folder, "conf.py"), output)

        folder, answers, output = self.patched({}, whole)
        self.assertIn("Success", answers[0], answers[0])
        self.assertEqual(self.read(folder, "conf.py"), "A = 1\nB = 2\nC = 3\n", output)

    def test_RQ37_a_file_named_only_by_its_diff_git_line_is_the_file_that_changes(self):
        """The second file of a diff has a `diff --git` line and no `---` / `+++`: its hunk changes that file. It used to be applied to the file above it."""
        diff = "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x = 1\n+x = 2\ndiff --git a/b.py b/b.py\n@@ -1 +1 @@\n-y = 1\n+y = 2\n"
        folder, answers, output = self.patched({"a.py": "x = 1\ny = 1\n", "b.py": "y = 1\n"}, diff)
        self.assertIn("Success", answers[0], answers[0])
        self.assertEqual(self.read(folder, "a.py"), "x = 2\ny = 1\n", output)
        self.assertEqual(self.read(folder, "b.py"), "y = 2\n", output)

    def test_RQ38_a_code_block_in_a_new_file_does_not_end_the_patch(self):
        """A patch inside a Markdown fence that is never closed adds a README with a code block of its own: the whole file is written. It used to end at the block's last fence."""
        patch = "```\n*** Begin Patch\n*** Add File: README.md\n+# Title\n+```sh\n+run me\n+```\n+after the block\n+last line\n"
        folder, answers, output = self.patched({}, patch)
        self.assertIn("Success", answers[0], answers[0])
        self.assertEqual(self.read(folder, "README.md"), "# Title\n```sh\nrun me\n```\nafter the block\nlast line\n", output)

    def test_RQ39_lines_added_to_a_file_that_is_not_there_are_told_to_be_an_add_file(self):
        """`--- a/new.py` / `+++ b/new.py` / `@@ -0,0 +1,2 @@` for a file that does not exist: the answer says to write it as `*** Add File: new.py`, and that form then writes it."""
        diff = "--- a/new.py\n+++ b/new.py\n@@ -0,0 +1,2 @@\n+a = 1\n+b = 2\n"
        added = "*** Begin Patch\n*** Add File: new.py\n+a = 1\n+b = 2\n*** End Patch\n"
        folder, answers, output = self.patched({}, diff, added)
        self.assertIn("If `new.py` does not exist yet, write it as a new file: `*** Add File: new.py`", answers[0], answers[0])
        self.assertNotIn("Success", answers[0])
        self.assertIn("Success", answers[1], answers[1])
        self.assertEqual(self.read(folder, "new.py"), "a = 1\nb = 2\n", output)

    def test_RQ14_an_invented_mcp_server_gets_the_real_server_names_back(self):
        """`read_mcp_resource` with a server that does not exist answers with the configured servers and a pointer to the shell."""
        mcp = (
            "[mcp_servers.echo]\n"
            f'command = "{sys.executable.replace(chr(92), "/")}"\n'
            f'args = ["{os.path.join(HERE, "mcp_echo.py").replace(chr(92), "/")}"]\n'
        )
        bad = call("read_mcp_resource", {"server": "filesystem", "uri": "file:///tmp/x.py"}, "res-1")
        provider, sandbox = self.single(config_extra=mcp, replies=[bad, say("ok")])
        result = sandbox.exec("read it", *BYPASS)
        turns = provider.turns()
        self.assertGreaterEqual(len(turns), 2, result.output[-800:])
        feedback = output_for(turns[1], "res-1") or ""
        self.assertIn("unknown MCP server 'filesystem'", feedback, feedback)
        self.assertIn("echo", feedback, feedback)
        self.assertIn("shell", feedback, feedback)

    def test_RQ15_a_turn_that_stops_mid_work_after_tool_use_is_nudged_to_continue(self):
        """After a tool call, a message ending in `:` with no call behind it gets one more request with a nudge; the answer after it is the turn's answer."""
        tool = call("exec_command", {"cmd": "echo hi"}, "c-1")
        provider, sandbox = self.single(replies=[tool, say("Now let me check the client.py file:"), say("client.py is fine")])
        result = sandbox.exec("check the file", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertEqual(len(turns), 3, f"{[len(t.get('input', [])) for t in turns]}\n{result.output[-800:]}")
        nudge = [t for t in user_texts(turns[2]) if "[hcodex]" in t]
        self.assertTrue(nudge, f"no nudge in request 3: {user_texts(turns[2])}")
        self.assertIn("client.py file:", nudge[0])
        self.assertEqual(result.last_message.strip(), "client.py is fine", result.output[-600:])

    def test_RQ16_an_empty_final_message_after_tool_use_is_nudged(self):
        """After a tool call, an empty message gets a nudge asking for the answer in plain text."""
        tool = call("exec_command", {"cmd": "echo hi"}, "c-1")
        provider, sandbox = self.single(replies=[tool, say(""), say("42")])
        result = sandbox.exec("count", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertEqual(len(turns), 3, result.output[-800:])
        self.assertTrue(any("[hcodex]" in t and "empty" in t for t in user_texts(turns[2])), user_texts(turns[2]))
        self.assertEqual(result.last_message.strip(), "42", result.output[-600:])

    def test_RQ25_a_reminder_that_worked_does_not_count_against_the_next_stall(self):
        """Seven stalls, each followed by a real tool call once reminded: all seven get their reminder, and the turn ends on the answer."""
        replies = []
        for n in range(1, 8):
            replies += [call("exec_command", {"cmd": f"echo {n}"}, f"c-{n}"), say(f"Now let me check file {n}:")]
        replies.append(say("all seven files are fine"))
        provider, sandbox = self.single(replies=replies)
        result = sandbox.exec("check the files", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertEqual(len(turns), 15, f"{len(turns)} requests\n{result.output[-800:]}")
        nudges = [t for t in user_texts(turns[-1]) if "[hcodex]" in t]
        self.assertEqual(len(nudges), 7, nudges)
        self.assertEqual(result.last_message.strip(), "all seven files are fine", result.output[-600:])

    def test_RQ26_five_reminders_in_a_row_with_no_tool_call_between_them_is_the_limit(self):
        """A model that only ever announces is reminded five times; its sixth announcement ends the turn."""
        tool = call("exec_command", {"cmd": "echo hi"}, "c-1")
        provider, sandbox = self.single(replies=[tool] + [say(f"Now let me look at part {n}:") for n in range(1, 10)])
        result = sandbox.exec("look at it", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertEqual(len(turns), 7, f"{len(turns)} requests\n{result.output[-800:]}")
        nudges = [t for t in user_texts(turns[-1]) if "[hcodex]" in t]
        self.assertEqual(len(nudges), 5, nudges)
        self.assertEqual(result.last_message.strip(), "Now let me look at part 6:", result.output[-600:])

    def test_RQ17_a_plain_answer_or_a_turn_without_tools_is_not_nudged(self):
        """No nudge for a finished answer after tools, nor for a tool-less reply that happens to end in `:`."""
        tool = call("exec_command", {"cmd": "echo hi"}, "c-1")
        provider, sandbox = self.single(replies=[tool, say("Done: the file is fine."), say("Options:"), say("never sent")])
        sandbox.exec("check", "--dangerously-bypass-approvals-and-sandbox")
        self.assertEqual(len(provider.turns()), 2)
        result = sandbox.exec("list them", "--dangerously-bypass-approvals-and-sandbox")
        self.assertEqual(len(provider.turns()), 3, result.output[-600:])
        self.assertEqual(result.last_message.strip(), "Options:")

    def test_RQ29_the_nudge_can_be_turned_off(self):
        """With `features.hcodex_unfinished_turn_nudge = false` a turn that stops mid-work ends there: no further request, no `[hcodex]` message."""
        tool = call("exec_command", {"cmd": "echo hi"}, "c-1")
        provider, sandbox = self.single(replies=[tool, say("Now let me check the client.py file:"), say("never sent")],
                                        config_extra="[features]\nhcodex_unfinished_turn_nudge = false\n")
        result = sandbox.exec("check the file", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertEqual(len(turns), 2, result.output[-800:])
        self.assertFalse([t for turn in turns for t in user_texts(turn) if "[hcodex]" in t])
        self.assertEqual(result.last_message.strip(), "Now let me check the client.py file:", result.output[-600:])

    def test_RQ19_a_patch_written_as_text_is_nudged_into_a_tool_call(self):
        """After tool use, a reply that contains the patch as text (no call) is told to call apply_patch; the call then applies it."""
        tool = call("exec_command", {"cmd": "echo hi"}, "c-1")
        as_text = say("I will add the file:\n\n" + PATCH)
        provider, sandbox = self.single(replies=[tool, as_text, call("apply_patch", {"input": PATCH}, "patch-3"), say("added")])
        result = sandbox.exec("add the file", *BYPASS)
        turns = provider.turns()
        self.assertEqual(len(turns), 4, f"{[len(t.get('input', [])) for t in turns]}\n{result.output[-800:]}")
        self.assertTrue(any("[hcodex]" in t and "apply_patch" in t for t in user_texts(turns[2])), user_texts(turns[2]))
        self.assertTrue(os.path.exists(os.path.join(sandbox.cwd, "made-by-patch.txt")), result.output[-800:])
        self.assertEqual(result.last_message.strip(), "added")

    def test_RQ20_turn_meter_adds_one_line_after_each_tool_step_when_enabled(self):
        """With `features.hcodex_turn_meter`, each request after a tool step carries one more `[hcodex meter]` developer line; the first request has none."""
        replies = [call("exec_command", {"cmd": "echo one"}, "c-1"), call("exec_command", {"cmd": "echo two"}, "c-2"), say("done")]
        provider, sandbox = self.single(replies=replies, config_extra="[features]\nhcodex_turn_meter = true\n")
        result = sandbox.exec("run both", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertEqual(len(turns), 3, result.output[-800:])
        meters = [[t for t in system_texts(turn) if t.startswith("[hcodex meter]")] for turn in turns]
        self.assertEqual([len(m) for m in meters], [0, 1, 2], meters)
        self.assertRegex(meters[2][0], r"^\[hcodex meter\] step 1 \| context [\d,]+ tokens used(, [\d,]+ left)? \| \d+ s elapsed$")
        self.assertTrue(meters[2][1].startswith("[hcodex meter] step 2 | "), meters[2])
        # The line comes after the step's tool output, so earlier input is never rewritten.
        kinds = [i.get("type") or i.get("role") for i in turns[2].get("input", []) if isinstance(i, dict)]
        last_output = max(n for n, i in enumerate(turns[2]["input"]) if isinstance(i, dict) and i.get("type") == "function_call_output")
        self.assertEqual(item_text(turns[2]["input"][last_output + 1])[:14], "[hcodex meter]", kinds)
        self.assertEqual(result.last_message.strip(), "done", result.output[-600:])

    def test_RQ21_turn_meter_is_off_by_default(self):
        """Without the feature flag no `[hcodex meter]` line is sent."""
        provider, sandbox = self.single(replies=[call("exec_command", {"cmd": "echo one"}, "c-1"), say("done")])
        sandbox.exec("run it", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertEqual(len(turns), 2)
        self.assertFalse([t for turn in turns for t in system_texts(turn) if "[hcodex meter]" in t])

    def test_RQ18_leaked_reasoning_tags_are_removed_from_the_answer(self):
        """A `</think>` a gateway left in the visible text (DeepSeek) is removed; the words stay."""
        provider, sandbox = self.single(replies=[say("Now let's run the tests again:</think>\n\nAll green.")])
        result = sandbox.exec("run them")
        self.assertEqual(result.last_message.strip(), "Now let's run the tests again:\n\nAll green.", result.output[-600:])
        self.assertNotIn("</think>", result.output)

    def test_RQ11_leaked_tool_call_marker_is_cut_from_the_answer(self):
        """Text ending in a native tool-call opener (DeepSeek's `<|DSML|function_calls`) loses that tail; the words before it stay. When those words only promise work, the turn is reminded once, with the promise as it reads without the marker."""
        provider, sandbox = self.single(replies=[say("The folder holds two files.\n\n<｜DSML｜function_calls")])
        result = sandbox.exec("go")
        self.assertEqual(result.last_message.strip(), "The folder holds two files.", result.output[-600:])
        self.assertNotIn("DSML", result.output)
        self.assertEqual(len(provider.turns()), 1)

        provider, sandbox = self.single(replies=[say("I will look at the folder first.\n\n<｜DSML｜function_calls"), say("It holds two files.")])
        result = sandbox.exec("go")
        self.assertEqual(result.last_message.strip(), "It holds two files.", result.output[-600:])
        self.assertNotIn("DSML", result.output)
        turns = provider.turns()
        self.assertEqual(len(turns), 2, "the call the model meant to make never came, so it is asked once to make it")
        reminders = [t for t in user_texts(turns[1]) if t.startswith("[hcodex] Your last reply said")]
        self.assertEqual(len(reminders), 1, user_texts(turns[1]))
        self.assertIn('"I will look at the folder first."', reminders[0])

    def test_RQ31_a_tool_of_another_harness_is_sent_to_the_one_here_that_does_the_job(self):
        """`read_file` and `write_file` do not exist here. The answer keeps its first line ("unsupported call: read_file") and adds which tool of this session reads or writes a file; a name that means nothing gets the first line alone."""
        replies = [
            _stream([{"type": "function_call", "call_id": "r-1", "name": "read_file", "arguments": json.dumps({"path": "a.txt"})}]),
            _stream([{"type": "function_call", "call_id": "w-1", "name": "write_file", "arguments": json.dumps({"path": "a.txt", "content": "x"})}]),
            _stream([{"type": "function_call", "call_id": "n-1", "name": "frobnicate", "arguments": "{}"}]),
            say("understood"),
        ]
        provider, sandbox = self.single(replies=replies)
        result = sandbox.exec("read a.txt", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertEqual(len(turns), 4, result.output[-800:])
        read = output_for(turns[1], "r-1") or ""
        self.assertTrue(read.startswith("unsupported call: read_file\n"), read)
        self.assertIn("There is no `read_file` tool in this session. To read a file, run a command with `exec_command`", read)
        written = output_for(turns[2], "w-1") or ""
        self.assertIn("To create or change a file, call `apply_patch`.", written)
        self.assertEqual((output_for(turns[3], "n-1") or "").strip(), "unsupported call: frobnicate")

    def test_RQ32_a_justification_without_a_permission_request_is_told_to_drop_it(self):
        """`justification` with no `sandbox_permissions` is refused, and the refusal's first advice is to send the command again without it (it used to open with `require_escalated`, which is refused in turn when the session cannot ask)."""
        args = {"cmd": "echo hi", "justification": "need to look"}
        replies = [_stream([{"type": "function_call", "call_id": "j-1", "name": "exec_command", "arguments": json.dumps(args)}]), say("ok")]
        provider, sandbox = self.single(replies=replies)
        result = sandbox.exec("say hi", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertEqual(len(turns), 2, result.output[-800:])
        told = output_for(turns[1], "j-1") or ""
        self.assertTrue(told.startswith("`justification` is only for a command that asks for escalated permissions. Send the same command again without `justification`."), told)

    def test_RQ12_malformed_tool_arguments_get_an_error_the_model_can_act_on(self):
        """Arguments that are not JSON produce a tool error back to the model, and the turn continues to the answer."""
        bad = _stream([{"type": "function_call", "call_id": "bad-1", "name": "exec_command", "arguments": "{not json"}])
        provider, sandbox = self.single(replies=[bad, say("recovered")])
        result = sandbox.exec("run it", "--dangerously-bypass-approvals-and-sandbox")
        turns = provider.turns()
        self.assertGreaterEqual(len(turns), 2, result.output[-800:])
        feedback = output_for(turns[1], "bad-1") or ""
        self.assertTrue(feedback, f"no output for the bad call in the next request\n{result.output[-800:]}")
        self.assertRegex(feedback.lower(), r"pars|invalid|json|argument", feedback)
        self.assertEqual(result.last_message.strip(), "recovered", result.output[-600:])
        self.assertIsNotNone(find_tool(turns[0], "exec_command"))
