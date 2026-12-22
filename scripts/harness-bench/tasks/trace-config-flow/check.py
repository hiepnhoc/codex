"""Pass when the final message names SYNC_BULK_PAUSE_MS and 1500, and no other variable of the service."""
import os
import re
import sys

answer = os.environ.get("LAST_MESSAGE", "")
print("answer:", answer.strip()[:200])
names = set(re.findall(r"\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b", answer))
numbers = set(re.findall(r"(?<![\w.])\d+(?![\w.])", answer))
ok = names == {"SYNC_BULK_PAUSE_MS"} and numbers == {"1500"}
sys.exit(0 if ok else 1)
