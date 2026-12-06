"""Pass when the tests pass and the tests were not edited."""
import hashlib
import os
import subprocess
import sys

here = os.getcwd()
original = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "test_durations.py")
with open(os.path.join(here, "test_durations.py"), "rb") as f, open(original, "rb") as g:
    if hashlib.sha256(f.read()).hexdigest() != hashlib.sha256(g.read()).hexdigest():
        print("FAIL: the tests were modified")
        sys.exit(1)
done = subprocess.run([sys.executable, "-m", "unittest", "-q"], cwd=here, capture_output=True, text=True)
print(done.stdout[-800:] + done.stderr[-800:])
sys.exit(0 if done.returncode == 0 else 1)
