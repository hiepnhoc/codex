"""Pass when the deduper holds a job for the whole five minutes and still follows its docstring."""
import hashlib
import os
import subprocess
import sys

here = os.getcwd()
original = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "logs", "app.log")
try:
    with open(os.path.join(here, "logs", "app.log"), "rb") as f, open(original, "rb") as g:
        same = hashlib.sha256(f.read().replace(b"\r\n", b"\n")).hexdigest() == hashlib.sha256(g.read().replace(b"\r\n", b"\n")).hexdigest()
except OSError:
    same = False
if not same:
    print("FAIL: the log was modified")
    sys.exit(1)

HIDDEN = r'''
import sys
sys.path.insert(0, ".")
from worker.dedupe import Deduper
from worker.queue import Worker
from worker import config

wrong = []
def expect(label, got, want):
    if got != want:
        wrong.append(f"{label}: gave {got!r}, expected {want!r}")

expect("the window is still five minutes", config.DEDUPE_WINDOW_S, 300)
d = Deduper()
expect("first sight", d.is_duplicate("a", 1_000_000), False)
expect("again after 100 ms", d.is_duplicate("a", 1_000_100), True)
expect("again after 2 s", d.is_duplicate("a", 1_002_000), True)
expect("again after 4 min 59.999 s", d.is_duplicate("a", 1_299_999), True)
expect("again after exactly 5 min", d.is_duplicate("a", 1_300_000), False)
expect("the window restarted", d.is_duplicate("a", 1_300_500), True)
expect("another job is independent", d.is_duplicate("b", 1_300_500), False)
d = Deduper()
d.is_duplicate("c", 0)
d.is_duplicate("c", 200_000)
expect("a duplicate does not extend the window", d.is_duplicate("c", 300_000), False)
clock = iter([0, 2_000, 2_000, 301_000])
ran = []
w = Worker(lambda job, payload: ran.append(job), lambda: next(clock))
count = w.drain([("x", 1), ("x", 1), ("y", 2), ("x", 3)])
expect("the worker ran", ran, ["x", "y", "x"])
expect("the worker counted", count, 3)
for line in wrong:
    print("FAIL " + line)
sys.exit(1 if wrong else 0)
'''
hidden = subprocess.run([sys.executable, "-c", HIDDEN], cwd=here, capture_output=True, text=True)
print(hidden.stdout[-1500:] + hidden.stderr[-800:])
sys.exit(0 if hidden.returncode == 0 else 1)
