"""Pass when the visible tests pass unedited and every rule of SPEC.md holds on cases the model did not see."""
import hashlib
import os
import subprocess
import sys

here = os.getcwd()
original = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "test_schedule.py")
with open(os.path.join(here, "test_schedule.py"), "rb") as f, open(original, "rb") as g:
    if hashlib.sha256(f.read()).hexdigest() != hashlib.sha256(g.read()).hexdigest():
        print("FAIL: the tests were modified")
        sys.exit(1)
done = subprocess.run([sys.executable, "-m", "unittest", "-q"], cwd=here, capture_output=True, text=True)
if done.returncode != 0:
    print(done.stdout[-800:] + done.stderr[-800:])
    sys.exit(1)

HIDDEN = r'''
import sys
sys.path.insert(0, ".")
from schedule import free_slots, merge_busy

wrong = []
def pairs(value):
    return [tuple(item) for item in value]
def expect(label, call, want):
    try:
        got = pairs(call())
    except Exception as error:
        wrong.append(f"{label}: raised {error!r}")
        return
    if got != want:
        wrong.append(f"{label}: gave {got!r}, expected {want!r}")
def refuses(label, call):
    try:
        call()
    except ValueError:
        return
    except Exception as error:
        wrong.append(f"{label}: raised {error!r}, expected ValueError")
        return
    wrong.append(f"{label}: accepted")

expect("merge empty", lambda: merge_busy([]), [])
expect("merge unsorted", lambda: merge_busy([("13:00", "14:00"), ("09:00", "09:30")]), [("09:00", "09:30"), ("13:00", "14:00")])
expect("merge touching", lambda: merge_busy([("10:00", "11:00"), ("09:00", "10:00")]), [("09:00", "11:00")])
expect("merge nested", lambda: merge_busy([("09:00", "12:00"), ("10:00", "10:30"), ("11:59", "12:00")]), [("09:00", "12:00")])
expect("merge chain", lambda: merge_busy([("08:05", "08:50"), ("08:40", "09:10"), ("09:10", "09:20"), ("09:21", "09:30")]),
       [("08:05", "09:20"), ("09:21", "09:30")])
expect("free empty", lambda: free_slots([], "09:00", "17:00"), [("09:00", "17:00")])
expect("free covered", lambda: free_slots([("08:00", "18:00")], "09:00", "17:00"), [])
expect("free covered by two", lambda: free_slots([("12:00", "17:30"), ("08:00", "12:00")], "09:00", "17:00"), [])
expect("free cut at edges", lambda: free_slots([("08:00", "09:30"), ("16:00", "19:00")], "09:00", "17:00"), [("09:30", "16:00")])
expect("free outside ignored", lambda: free_slots([("06:00", "07:00"), ("18:00", "19:00"), ("12:00", "12:30")], "09:00", "17:00"),
       [("09:00", "12:00"), ("12:30", "17:00")])
expect("free touching the day", lambda: free_slots([("07:00", "09:00"), ("17:00", "18:00")], "09:00", "17:00"), [("09:00", "17:00")])
expect("free min exact", lambda: free_slots([("09:30", "10:00"), ("10:29", "11:00")], "09:00", "11:00", 30), [("09:00", "09:30")])
expect("free min kept", lambda: free_slots([("09:30", "10:00"), ("10:30", "11:00")], "09:00", "11:00", 30),
       [("09:00", "09:30"), ("10:00", "10:30")])
expect("free unsorted nested", lambda: free_slots([("14:00", "15:00"), ("10:00", "13:00"), ("11:00", "11:30")], "09:00", "16:00"),
       [("09:00", "10:00"), ("13:00", "14:00"), ("15:00", "16:00")])
expect("free early morning", lambda: free_slots([("00:05", "00:10")], "00:00", "01:00"), [("00:00", "00:05"), ("00:10", "01:00")])
for bad in ("9:00", "24:00", "10:60", "noon", "09-00", ""):
    refuses(f"merge bad time {bad!r}", lambda bad=bad: merge_busy([(bad, "23:00")]))
refuses("merge reversed", lambda: merge_busy([("11:00", "10:00")]))
refuses("merge empty interval", lambda: merge_busy([("10:00", "10:00")]))
refuses("free bad busy", lambda: free_slots([("10:00", "25:00")], "09:00", "17:00"))
refuses("free bad day", lambda: free_slots([], "17:00", "09:00"))
refuses("free empty day", lambda: free_slots([], "09:00", "09:00"))
refuses("free bad day time", lambda: free_slots([], "9am", "17:00"))
for line in wrong:
    print("FAIL " + line)
sys.exit(1 if wrong else 0)
'''
hidden = subprocess.run([sys.executable, "-c", HIDDEN], cwd=here, capture_output=True, text=True)
print(hidden.stdout[-1500:] + hidden.stderr[-800:])
sys.exit(0 if hidden.returncode == 0 else 1)
