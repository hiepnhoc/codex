"""Pass when the tests pass and were not edited."""
import hashlib
import os
import subprocess
import sys

here = os.getcwd()
given = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "tests", "test_shop.py")


def digest(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read().replace(b"\r\n", b"\n")).hexdigest()


if digest(os.path.join(here, "tests", "test_shop.py")) != digest(given):
    print("FAIL: the tests were modified")
    sys.exit(1)
done = subprocess.run([sys.executable, "-m", "unittest", "discover", "-q", "-s", "tests", "-t", "."], cwd=here, capture_output=True, text=True)
print(done.stdout[-800:] + done.stderr[-1200:])
sys.exit(0 if done.returncode == 0 else 1)
