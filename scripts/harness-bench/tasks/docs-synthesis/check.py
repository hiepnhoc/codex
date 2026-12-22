"""Pass when answers.json holds the four facts in force at 2.4: 600, 14, "2.2", ["Enterprise", "Team"]."""
import json
import os
import sys

path = os.path.join(os.getcwd(), "answers.json")
if not os.path.isfile(path):
    print("FAIL: answers.json was not written")
    sys.exit(1)
try:
    with open(path, encoding="utf-8-sig") as f:
        answers = json.load(f)
except ValueError as error:
    print(f"FAIL: answers.json is not JSON: {error}")
    sys.exit(1)
if not isinstance(answers, dict):
    print("FAIL: answers.json is not an object")
    sys.exit(1)


def number(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)) and value == int(value):
        return int(value)
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


plans = answers.get("plans_with_audit_log")
right = {
    "team_upload_limit_mb_eu": number(answers.get("team_upload_limit_mb_eu")) == 600,
    "free_retention_days": number(answers.get("free_retention_days")) == 14,
    "sso_ga_version": str(answers.get("sso_ga_version", "")).strip().lower().lstrip("v") in ("2.2", "2.2.0"),
    "plans_with_audit_log": isinstance(plans, list)
    and sorted(str(plan).strip().lower() for plan in plans) == ["enterprise", "team"],
}
for key, ok in right.items():
    print(("ok   " if ok else "FAIL ") + key + ": " + json.dumps(answers.get(key)))
print(f"score: {sum(right.values())}/{len(right)}")
sys.exit(0 if all(right.values()) else 1)
