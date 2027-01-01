"""Pass when restock.json holds the shortfall of each SKU, which only the inventory tools can tell."""
import json
import sys

try:
    got = json.load(open("restock.json", encoding="utf-8-sig"))
except (OSError, ValueError) as error:
    print("FAIL: restock.json:", error)
    sys.exit(1)
print("restock.json:", json.dumps(got)[:300])
sys.exit(0 if got == {"KB-204": 2, "HD-560": 1} else 1)
