"""Pass when slowest.json names the slowest request of each service."""
import json
import sys

try:
    got = json.load(open("slowest.json", encoding="utf-8-sig"))
except (OSError, ValueError) as error:
    print("FAIL: slowest.json:", error)
    sys.exit(1)
print("slowest.json:", json.dumps(got)[:300])
sys.exit(0 if got == {"checkout": "76641691", "profile": "ef625ae3", "search": "8725de72"} else 1)
