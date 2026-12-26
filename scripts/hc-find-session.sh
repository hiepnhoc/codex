#!/usr/bin/env bash
# hcodex: find sessions by content (what /resume cannot do — its search only
# matches the thread name and the first user message).
#
#   scripts/hc-find-session.sh <keyword> [days=30]
#
# <keyword> is plain text, not a pattern; upper and lower case are the same.
# Prints: date  cwd  thread-id  first user message, newest first. Resume with:
#   hcodex resume <thread-id>
set -euo pipefail
kw="${1:?usage: hc-find-session.sh <keyword> [days]}"; days="${2:-30}"
root="${CODEX_HOME:-$HOME/.hcodex}/sessions"
# `python3` on Windows can be the Microsoft Store stub that only prints an install hint.
py=python3; "$py" -c "" >/dev/null 2>&1 || py=python
"$py" -I - "$root" "$kw" "$days" <<'PY'
import json, os, sys, time

root, keyword, days = sys.argv[1], sys.argv[2], float(sys.argv[3])
# On Windows a pipe gets cp1252, which has no Vietnamese letters.
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
needles = {keyword.lower(), json.dumps(keyword, ensure_ascii=False)[1:-1].lower()}  # as typed, as written in JSON

files = []
for folder, _dirs, names in os.walk(root):
    for name in names:
        path = os.path.join(folder, name)
        if name.startswith("rollout-") and name.endswith(".jsonl") and os.path.getmtime(path) > time.time() - days * 86400:
            files.append(path)

def shown(cwd):
    try:
        return os.path.relpath(cwd, os.path.expanduser("~"))
    except ValueError:  # another drive
        return cwd

for path in sorted(files, key=os.path.basename, reverse=True):
    with open(path, encoding="utf-8", errors="replace") as f:
        if not any(needle in line.lower() for line in f for needle in needles):
            continue
        f.seek(0)
        cwd = sid = first = stamp = None
        for line in f:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            p = row.get("payload") or {}
            if row.get("type") == "session_meta":
                cwd, sid = p.get("cwd"), p.get("id")
                stamp = (row.get("timestamp") or p.get("timestamp") or "")[:16]
            elif row.get("type") == "response_item" and p.get("type") == "message" and p.get("role") == "user" and first is None:
                text = " ".join(c.get("text") or "" for c in p.get("content") or [] if isinstance(c, dict)).strip()
                if text and not text.startswith(("<", "# AGENTS.md")) and "<INSTRUCTIONS>" not in text:
                    first = text.replace("\n", " ")[:90]
            if cwd and sid and first:
                break
    print(f"{stamp or '?'}  {shown(cwd) if cwd else '?'}  {sid or '?'}  {first or ''}", flush=True)
PY
