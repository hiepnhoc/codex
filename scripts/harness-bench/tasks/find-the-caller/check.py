"""Pass when the final message names orders/pricing.py:discount_for (the one indirect caller)."""
import os
import re
import sys

answer = os.environ.get("LAST_MESSAGE", "")
normalized = answer.strip().strip("`").replace("\\", "/")
ok = re.search(r"(?:^|[\s/])pricing\.py\s*:\s*discount_for\b", normalized) is not None
print("answer:", answer.strip()[:200])
sys.exit(0 if ok else 1)
