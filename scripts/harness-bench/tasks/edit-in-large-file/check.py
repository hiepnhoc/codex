"""Pass when the tests pass, they were not edited, and only `handle_invoice_refund` changed."""
import hashlib
import os
import re
import subprocess
import sys

here = os.getcwd()
given = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo")


def read(folder, name):
    with open(os.path.join(folder, name), encoding="utf-8", errors="replace") as f:
        return f.read().replace("\r\n", "\n")


def functions(text):
    """Each top-level `def` with its body, and what is left around them."""
    parts = re.split(r"(?m)^(?=def |HANDLERS = )", text)
    named = {}
    for part in parts:
        m = re.match(r"def (\w+)", part)
        named[m.group(1) if m else part[:12]] = part.rstrip()
    return named


if hashlib.sha256(read(here, "test_handlers.py").encode()).hexdigest() != hashlib.sha256(read(given, "test_handlers.py").encode()).hexdigest():
    print("FAIL: the tests were modified")
    sys.exit(1)
before, after = functions(read(given, "handlers.py")), functions(read(here, "handlers.py"))
changed = sorted(name for name in set(before) | set(after) if before.get(name) != after.get(name))
if changed != ["handle_invoice_refund"]:
    print("FAIL: changed besides or instead of handle_invoice_refund: " + ", ".join(changed[:8]))
    sys.exit(1)
done = subprocess.run([sys.executable, "-m", "unittest", "-q"], cwd=here, capture_output=True, text=True)
print(done.stdout[-800:] + done.stderr[-800:])
sys.exit(0 if done.returncode == 0 else 1)
