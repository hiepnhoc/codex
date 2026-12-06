"""Pass when the tests pass, the tests were not edited, and no `max_retries` is left anywhere."""
import hashlib
import os
import subprocess
import sys

here = os.getcwd()
original = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "test_client.py")
with open(os.path.join(here, "test_client.py"), "rb") as f, open(original, "rb") as g:
    if hashlib.sha256(f.read()).hexdigest() != hashlib.sha256(g.read()).hexdigest():
        print("FAIL: the tests were modified")
        sys.exit(1)
leftovers = []
for name in ("config.json", "settings.py", "client.py", "README.md"):
    with open(os.path.join(here, name), encoding="utf-8", errors="replace") as f:
        if "max_retries" in f.read():
            leftovers.append(name)
if leftovers:
    print("FAIL: max_retries still present in " + ", ".join(leftovers))
    sys.exit(1)
done = subprocess.run([sys.executable, "-m", "unittest", "-q"], cwd=here, capture_output=True, text=True)
print(done.stdout[-800:] + done.stderr[-800:])
sys.exit(0 if done.returncode == 0 else 1)
