---
name: review-code
description: Use when the user invokes $review-code or asks to review, score or verify a code change (working tree, commit, branch range), or to pick the best of several candidate patches - scores the change per narrow criterion on a 1-20 scale from observed evidence, repeats each evaluation independently, and reports a verdict with the findings behind every low score.
license: MIT
metadata:
  version: 1.0.0
  source: https://github.com/llm-as-a-verifier/llm-as-a-verifier
  adapted_from: LLM-as-a-Verifier (Kwok et al., 2026, arXiv 2607.05391)
---

# review-code: verify a change instead of having an opinion about it

A review that says "looks good" carries no information. This skill follows the method of
LLM-as-a-Verifier: **narrow criteria scored one at a time, a fine scale, repeated independent
evaluations, and only observed evidence counts.** The result is a number per criterion with
its spread, and a list of findings that explain every low number.

What is taken from the source and what is not:

| From LLM-as-a-Verifier | Here |
|---|---|
| Criteria decomposition: each criterion scored independently | Same. Criteria live in a file with the source's layout ([criteria/default.md](criteria/default.md)) |
| 1-20 scale (1 incorrect, 10 borderline, 20 correct) | Same |
| Ground-truth note: trust tool output, not narration | Same, and you run the checks yourself |
| Expectation over the logprobs of the score token | **Not available**: hcodex cannot read logprobs. Replaced by K independent evaluations whose mean and range are reported. This is coarser; say so if asked |
| Pairwise comparison with A/B slots swapped | Same, for best-of-N |
| Pivot tournament for large N | Simplified: full round-robin up to 4 candidates, pivots above that |

Answer the user in their language. Do not apply fixes unless asked.

## 0. Arguments

`$review-code [target] [criteria=<file>] [k=<n>] [model=<id>]`

- **target**: nothing = working tree (`git diff` + `git diff --cached` + untracked files);
  a commit (`git show <sha>`); a range (`git diff <base>...HEAD`); or two or more
  branches/patch files, which switches to **best-of-N** (step 5).
- **criteria**: a criteria file. Default [criteria/default.md](criteria/default.md). A
  project may keep its own at `docs/review-criteria.md`; use it when present. To write one,
  copy [criteria/TEMPLATE.md](criteria/TEMPLATE.md).
- **k**: evaluations per criterion. Default 2; use 3 for a change that ships to production
  or touches money, auth or migrations. More than 4 buys little.
- **model**: model for the evaluators. Default: the session model. A cheaper model than the
  author's works as a verifier, which is the source's main result, but never use the exact
  session that wrote the change as its only evaluator.

## 1. Collect the evidence once

1. The diff of the target, complete. If it is over about 2,000 changed lines, tell the user
   and review it per module rather than sampling it.
2. The **intent**: the ticket, the user's request, the failing test, the issue text. Look in
   the commit message and branch name for a ticket id, then in the conversation. The commit
   message tells you what was *intended*, never what was *achieved*. If no intent can be
   found, ask the user for one sentence; if they have none, proceed and say the root-cause
   criterion was scored without it.
3. The touched module's build and test commands (from `AGENTS.md`, the codemap, or the
   package manifest). Run them once and keep the raw output: build or type-check, then the
   tests of the touched module. Do not run migrations, deploys or anything that writes
   outside the workspace.

Put the three in one evidence block. Every evaluator gets exactly this block, so that they
differ only in judgement.

## 2. Evaluate: one criterion per evaluation

For each criterion in the file, run **k** evaluations. Each evaluation is independent and
sees only: the ground-truth note, **one** criterion, the evidence block.

- With subagents available: spawn one per (criterion, evaluation) with
  `fork_turns="none"` so that none inherits this conversation or another evaluator's
  answer. Keep at most 4 running at once. Put the evidence block first and the criterion
  **last** in the task message: the shared prefix is then cached by the provider.
- Without subagents: do the evaluations yourself, one criterion at a time, writing the
  findings before the score, and do not look at an earlier score of the same criterion
  while writing the next. Say in the report that evaluations were not independent.

Task message for an evaluator:

```text
You are verifying a code change against ONE criterion. Other criteria are someone else's job:
do not let them move your score.

<ground truth note>

Evidence:
<intent>
<diff>
<raw output of the build and tests that were run>

You may read the files in the diff and their direct callers, and run read-only commands and
the module's tests. Do not edit anything. Do not scan the repository.

Criterion: <name>
<instruction>

First list your findings, each as:
  file:line - what is wrong or what you verified - the input, command or output that shows it
A finding with no file:line and no evidence is dropped by the reviewer, so do not write one.
Then give exactly one line:
<score> INTEGER_1_TO_20 </score>
1 = certainly fails this criterion, 10 = cannot tell or borderline, 20 = verified to meet it.
Use the whole scale: 16 and 19 mean different things.
```

## 3. Aggregate with the script, not in your head

Write one JSON line per score to a file outside the repository, then run the script:

```bash
python3 ~/.hcodex/skills/review-code/scripts/score.py <work>/scores.jsonl
```

In a read-only sandbox, where no file can be written, pass the lines on stdin instead:
`python3 ~/.hcodex/skills/review-code/scripts/score.py - <<'EOF'` ... `EOF`.

```json
{"candidate": "change", "criterion": "correctness", "evaluation": 1, "score": 14}
```

It prints the mean, range and count per criterion, the reward (0..1) and a verdict:

| Verdict | Rule |
|---|---|
| `not ready` | some criterion has a mean below 10 |
| `needs work` | every mean is 10 or more, some below 15 |
| `ready` | every mean is 15 or more |

`DISPUTED` marks a criterion whose evaluators are 6 or more points apart. Do not average a
dispute away: read both sets of findings, check the claim they disagree on yourself (open
the file, run the command), and run one more evaluation of that criterion with the checked
fact added to the evidence. Report that you did.

These thresholds are this skill's own choice, not the source's. A score is evidence for a
decision, not the decision: one confirmed data-loss finding makes a change `not ready`
whatever the mean says, and you say so.

## 4. Report

1. **Verdict** in one line, with the reward.
2. **Score table**: criterion, mean, range, k.
3. **Findings**, most severe first, each `file:line - issue - evidence - suggested fix`.
   Merge duplicates across evaluators and say how many evaluators raised each. Before
   listing a finding, open the line it names and confirm it; drop what the code does not
   support and say how many were dropped.
4. **What was run** and its result (commands, pass/fail counts), and **what was not
   verified** (no test command found, intent unknown, evaluations not independent, part of
   the diff not read).

Never write "tests pass" for tests that were not run in this review.

## 5. Best-of-N: pick among candidate patches

When the target is several candidates for the same task (branches, patch files, attempts by
different models):

1. Collect the evidence of step 1 per candidate, with the same intent for all.
2. Compare **pairs**: one evaluation sees the intent, candidate A, candidate B and one
   criterion, and returns `<score_A>` and `<score_B>` on the same 1-20 scale. Every pair is
   evaluated an even number of times with the A and B slots **swapped** half the time, so
   that a preference for the first slot cancels out.
3. Up to 4 candidates: all pairs. More than 4: first one pass around a ring (each candidate
   once as A and once as B), take the top 2 by mean score as pivots, then compare every
   other candidate only against the pivots.
4. Write one JSON line per score with the candidate's name and run `score.py`: it ranks the
   candidates and marks neighbours whose rewards are within 0.05 as too close to call
   (`~`). For a too-close pair, run the module's tests on both and let observed results
   decide; if they still tie, say so and prefer the smaller diff.

Report the ranking, the per-criterion table of the top two, and what separates them.

## Notes

- Cost: criteria x k evaluations, each reading the whole evidence block. Default file and
  k=2 is 8 evaluations. Say the count before starting when the diff is large.
- An evaluator that returns no `<score>` line, or a score outside 1-20, is run again once;
  if it fails again, leave it out and report the criterion's real k.
- This skill scores a change. To review with fixed file-selection rules use
  `ocr-code-review`; to split a plain review by focus use `hcodex-parallel-review`.
