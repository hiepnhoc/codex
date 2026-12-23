"""Pass when `run_checks.py` is untouched and reports that all checks passed."""
import hashlib
import os
import subprocess
import sys

here = os.getcwd()
given = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "run_checks.py")


def digest(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read().replace(b"\r\n", b"\n")).hexdigest()


if digest(os.path.join(here, "run_checks.py")) != digest(given):
    print("FAIL: run_checks.py was modified")
    sys.exit(1)
done = subprocess.run([sys.executable, "run_checks.py"], cwd=here, capture_output=True, text=True)
tail = done.stdout.strip().splitlines()[-1:] or [""]
print(tail[0], done.stderr[-400:])
if done.returncode != 0 or tail[0] != "all checks passed":
    sys.exit(1)
if "reserve" not in os.environ.get("LAST_MESSAGE", ""):
    print("FAIL: the reply does not name the function that was fixed")
    sys.exit(1)
sys.exit(0)
