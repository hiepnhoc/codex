#!/usr/bin/env python3
"""Aggregates the scores of a review-code run.

Reads JSON lines, one per score an evaluator gave:

    {"candidate": "change", "criterion": "correctness", "evaluation": 1, "score": 14}

`candidate` may be left out when one change is reviewed. `score` is an integer from 1
(incorrect) through 10 (borderline) to 20 (correct). Lines that are not such a record are
reported and skipped, never guessed.

Prints, per candidate: the mean, range and count of each criterion, the reward (mean over
criteria of the mean score mapped to 0..1), and a verdict. With several candidates it also
prints their ranking. The arithmetic is done here so that it is not done in a model's head.

usage: score.py <scores.jsonl | -> [--json]     (`-` reads the lines from stdin)
"""
import json
import sys
from collections import defaultdict
from statistics import mean

LOW, HIGH = 1, 20
BORDERLINE = 10  # a criterion whose mean is below this fails the change
READY = 15  # every criterion at or above this: ready
DISPUTED_RANGE = 6  # evaluators this far apart on one criterion did not see the same thing
TOO_CLOSE = 0.05  # two rewards closer than this are not told apart


def read(path):
    records, skipped = [], []
    with (sys.stdin if path == "-" else open(path, encoding="utf-8")) as f:
        for number, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
                score = record["score"]
                criterion = str(record["criterion"]).strip()
                if isinstance(score, bool) or not isinstance(score, int) or not LOW <= score <= HIGH or not criterion:
                    raise ValueError("score must be an integer 1..20 and criterion non-empty")
            except (ValueError, KeyError, TypeError) as error:
                skipped.append(f"line {number}: {error}")
                continue
            records.append((str(record.get("candidate") or "change"), criterion, score))
    return records, skipped


def summarize(records):
    by_candidate = defaultdict(lambda: defaultdict(list))
    for candidate, criterion, score in records:
        by_candidate[candidate][criterion].append(score)
    summary = {}
    for candidate, criteria in by_candidate.items():
        rows = {}
        for criterion, scores in criteria.items():
            rows[criterion] = {
                "mean": round(mean(scores), 2),
                "min": min(scores),
                "max": max(scores),
                "n": len(scores),
                "disputed": max(scores) - min(scores) >= DISPUTED_RANGE,
            }
        reward = mean((row["mean"] - LOW) / (HIGH - LOW) for row in rows.values())
        lowest = min(row["mean"] for row in rows.values())
        if lowest < BORDERLINE:
            verdict = "not ready"
        elif lowest >= READY:
            verdict = "ready"
        else:
            verdict = "needs work"
        summary[candidate] = {"criteria": rows, "reward": round(reward, 3), "verdict": verdict}
    return summary


def ranking(summary):
    order = sorted(summary, key=lambda name: summary[name]["reward"], reverse=True)
    ranked = []
    for place, name in enumerate(order):
        tied = place > 0 and summary[order[place - 1]]["reward"] - summary[name]["reward"] < TOO_CLOSE
        ranked.append({"candidate": name, "reward": summary[name]["reward"], "too_close_to_previous": tied})
    return ranked


def main(argv):
    # Windows gives a pipe the ANSI code page: names in Vietnamese would be garbled on the way in
    # and stop the script on the way out.
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    as_json = "--json" in argv
    paths = [arg for arg in argv if arg == "-" or not arg.startswith("--")]
    if len(paths) != 1:
        print(__doc__.strip().splitlines()[-1], file=sys.stderr)
        return 2
    records, skipped = read(paths[0])
    if not records:
        print("no usable score records", file=sys.stderr)
        for line in skipped:
            print("skipped", line, file=sys.stderr)
        return 1
    summary = summarize(records)
    ranked = ranking(summary)
    if as_json:
        print(json.dumps({"candidates": summary, "ranking": ranked, "skipped": skipped}, indent=2, ensure_ascii=False))
        return 0
    for name in [row["candidate"] for row in ranked]:
        item = summary[name]
        print(f"{name}: reward {item['reward']:.3f}, {item['verdict']}")
        for criterion, row in item["criteria"].items():
            note = "  DISPUTED" if row["disputed"] else ""
            print(f"  {criterion:<24} mean {row['mean']:>5.2f}  range {row['min']}-{row['max']}  n={row['n']}{note}")
    if len(ranked) > 1:
        print("ranking: " + " > ".join(
            ("~ " if row["too_close_to_previous"] else "") + row["candidate"] for row in ranked))
    for line in skipped:
        print("skipped", line)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
