"""RQ (continued): what the harness does so that cheap, non-OpenAI models can edit files
and recover from their own tool-call mistakes.

- `apply_patch` reaches every proxy model as a plain function with one `input` string
  (OpenAI's `custom` tool type never survives a gateway), and a call to it applies the patch.
- A tool-call opener that a gateway leaves in the assistant text (DeepSeek's
  `<｜DSML｜function_calls`) is cut off the message.
- A tool call with arguments that are not JSON gets an error back the model can act on,
  and the turn goes on instead of dying.
"""

import os
import unittest

from harness_lib import WINDOWS, HarnessTest, Reply, _stream, call, call_item, find_tool, output_for, say, tool_names

PATCH = "*** Begin Patch\n*** Add File: made-by-patch.txt\n+hello from apply_patch\n+second line\n*** End Patch\n"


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

    def test_RQ11_leaked_tool_call_marker_is_cut_from_the_answer(self):
        """Text ending in a native tool-call opener (DeepSeek's `<|DSML|function_calls`) loses that tail; the words before it stay."""
        provider, sandbox = self.single(replies=[say("I will look at the folder first.\n\n<｜DSML｜function_calls")])
        result = sandbox.exec("go")
        self.assertEqual(result.last_message.strip(), "I will look at the folder first.", result.output[-600:])
        self.assertNotIn("DSML", result.output)
        self.assertEqual(len(provider.turns()), 1)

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
