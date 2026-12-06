"""Pass when the tests pass and the tests were not edited."""
import hashlib
import os
import subprocess
import sys

EXPECTED_TEST_SHA = "test_pricing.py must be untouched"

here = os.getcwd()
with open(os.path.join(here, "test_pricing.py"), "rb") as f:
    test_sha = hashlib.sha256(f.read()).hexdigest()
original = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "test_pricing.py")
with open(original, "rb") as f:
    if hashlib.sha256(f.read()).hexdigest() != test_sha:
        print("FAIL: the tests were modified")
        sys.exit(1)
done = subprocess.run([sys.executable, "-m", "unittest", "-q"], cwd=here, capture_output=True, text=True)
print(done.stdout[-800:] + done.stderr[-800:])
sys.exit(0 if done.returncode == 0 else 1)
