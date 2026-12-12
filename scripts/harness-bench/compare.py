#!/usr/bin/env python3
"""Compare two bench runs (before/after a harness change) and write a Markdown report.

  compare.py bench-results/<before> bench-results/<after> [--out report.md]

Per model: pass rate, tokens, tool errors and patches in each run, and the delta. Models
the provider refused (unavailable) in either run are reported separately, not as failures.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys


def load(run_dir: str) -> tuple[dict, list[dict]]:
    with open(os.path.join(run_dir, "results.jsonl"), encoding="utf-8") as f:
        rows = [json.loads(l) for l in f if l.strip()]
    meta_path = os.path.join(run_dir, "run.json")
    meta = {}
    if os.path.exists(meta_path):
        with open(meta_path, encoding="utf-8") as f:
            meta = json.load(f)
    return meta, rows


# The same two patterns as run.py, which records `reason` itself in newer runs; the unit
# tests (BN) hold the two files to the same answers.
QUOTA = re.compile(r"429 Too Many Requests|exceeded retry limit|usage_limit|no available account|HTTP 429|HTTP 5\d\d", re.I)
INCOMPATIBLE = re.compile(
    r"Invalid model ID|not supported when using|model not found|unknown model|Validation failed|invalid_request_error|HTTP 4\d\d",
    re.I,
)


def classify(output: str) -> str:
    """"quota" or "incompatible" when `output` shows the provider refusing the model, else ""."""
    if QUOTA.search(output):
        return "quota"
    if INCOMPATIBLE.search(output):
        return "incompatible"
    return ""


def status(r: dict) -> str:
    """Rows from runs before the `reason` field: a failure with no model output and a provider
    400/429 in the error tail is the provider refusing the model, not the model failing."""
    st = r.get("status") or ("pass" if r["passed"] else "fail")
    if st == "fail" and r.get("tokens") is None and "reason" not in r:
        if classify(r.get("error_tail") or ""):
            return "unavailable"
    return st


def per_model(rows: list[dict]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for r in rows:
        key = f"{r['provider']}:{r['model']}"
        m = out.setdefault(key, {"scored": 0, "pass": 0, "unavailable": 0, "tokens": [], "errors": [], "patches": [], "seconds": [], "tasks": {}})
        st = status(r)
        m["tasks"].setdefault(r["task"], []).append(st)
        if st == "unavailable":
            m["unavailable"] += 1
            continue
        m["scored"] += 1
        m["pass"] += st == "pass"
        for key2 in ("tokens", "errors", "patches", "seconds"):
            src = {"errors": "tool_errors"}.get(key2, key2)
            if r.get(src) is not None:
                m[key2].append(r[src])
    return out


def mean(values):
    return sum(values) / len(values) if values else 0.0


def pct(m):
    return f"{100 * m['pass'] // m['scored']}%" if m["scored"] else "-"


def main() -> int:
    # The report prints check marks and arrows; the Windows console is cp1252 by default.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("before")
    ap.add_argument("after")
    ap.add_argument("--out")
    opts = ap.parse_args()
    meta_a, rows_a = load(opts.before)
    meta_b, rows_b = load(opts.after)
    a, b = per_model(rows_a), per_model(rows_b)
    models = sorted(set(a) | set(b), key=lambda k: (-(b.get(k, {}).get("pass", 0) / max(1, b.get(k, {}).get("scored", 1))), k))

    lines = [
        f"# Harness bench: {meta_a.get('version', 'before')} → {meta_b.get('version', 'after')}",
        "",
        f"before: `{opts.before}` ({meta_a.get('version', '?')}, {len(rows_a)} attempts) · after: `{opts.after}` ({meta_b.get('version', '?')}, {len(rows_b)} attempts)",
        "",
        "| model | pass before | pass after | Δ | tokens before | tokens after | tool errors before | after | patches before | after | unavailable before/after |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for k in models:
        ma = a.get(k, {"scored": 0, "pass": 0, "unavailable": 0, "tokens": [], "errors": [], "patches": [], "seconds": [], "tasks": {}})
        mb = b.get(k, {"scored": 0, "pass": 0, "unavailable": 0, "tokens": [], "errors": [], "patches": [], "seconds": [], "tasks": {}})
        delta = (mb["pass"] / mb["scored"] if mb["scored"] else 0) - (ma["pass"] / ma["scored"] if ma["scored"] else 0)
        arrow = "▲" if delta > 0.001 else ("▼" if delta < -0.001 else "=")
        lines.append(
            f"| {k} | {ma['pass']}/{ma['scored']} ({pct(ma)}) | {mb['pass']}/{mb['scored']} ({pct(mb)}) | {arrow} {100 * delta:+.0f} | "
            f"{mean(ma['tokens']):.0f} | {mean(mb['tokens']):.0f} | {mean(ma['errors']):.1f} | {mean(mb['errors']):.1f} | {mean(ma['patches']):.1f} | {mean(mb['patches']):.1f} | {ma['unavailable']}/{mb['unavailable']} |"
        )
    tasks = sorted({r["task"] for r in rows_a + rows_b})
    lines += ["", "Per task (before → after; ✓ pass, ✗ fail, ? unavailable):", "", "| model | " + " | ".join(tasks) + " |", "|---|" + "---|" * len(tasks)]
    marks = {"pass": "✓", "fail": "✗", "unavailable": "?"}
    for k in models:
        cells = []
        for t in tasks:
            sa = "".join(marks[s] for s in a.get(k, {}).get("tasks", {}).get(t, [])) or "·"
            sb = "".join(marks[s] for s in b.get(k, {}).get("tasks", {}).get(t, [])) or "·"
            cells.append(f"{sa} → {sb}")
        lines.append(f"| {k} | " + " | ".join(cells) + " |")
    text = "\n".join(lines) + "\n"
    if opts.out:
        with open(opts.out, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"wrote {opts.out}")
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
