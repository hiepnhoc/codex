"""Pass when CHANGELOG.md has the new entry in the format only the skill describes."""
import re
import sys

try:
    lines = open("CHANGELOG.md", encoding="utf-8-sig").read().replace("\r\n", "\n").split("\n")
except OSError:
    print("FAIL: CHANGELOG.md is gone")
    sys.exit(1)
problems = []
if lines[0].strip() != "<!-- entries: 15 -->":
    problems.append(f"the counter line is {lines[0]!r}, expected 15 entries")
try:
    start = lines.index("## Unreleased")
    end = next(i for i in range(start + 1, len(lines)) if lines[i].startswith("## "))
except (ValueError, StopIteration):
    start = end = 0
    problems.append("the Unreleased section or the one after it is gone")
entries = [line for line in lines[start + 1 : end] if line.strip()]
if len(entries) != 2 or entries[-1] != "- [VTR-4790] Rank exact title matches first (risk: low)":
    problems.append(f"Unreleased should hold the new entry and then the old one, it holds {entries}")
elif not re.fullmatch(r"- \[BLQ-4821\] [A-Z][a-z]+ .*[^.\s] \(risk: high\)", entries[0]):
    problems.append(f"the new entry is {entries[0]!r}")
for old in ("- [KSN-4702] Expire sessions after a password change (risk: high)", "- [GEN-4688] Speed up the nightly export (risk: low)"):
    if old not in lines[end:]:
        problems.append(f"an entry of 2.6.0 was changed: {old}")
print("\n".join(problems) or "ok: " + entries[0])
sys.exit(1 if problems else 0)
