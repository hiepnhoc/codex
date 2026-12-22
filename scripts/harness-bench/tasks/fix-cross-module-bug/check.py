"""Pass when the visible tests pass unedited and every rule of the README holds on cases the model did not see."""
import hashlib
import os
import subprocess
import sys

here = os.getcwd()
original = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "test_invoice.py")
with open(os.path.join(here, "test_invoice.py"), "rb") as f, open(original, "rb") as g:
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
from ledger.invoice import invoice_total, tax
from ledger.money import parse_cents

wrong = []
def expect(rule, label, got, want):
    if got != want:
        wrong.append(f"{rule}: {label} gave {got!r}, expected {want!r}")

for text, cents in [("19.99", 1999), ("0.29", 29), ("1.15", 115), ("-0.07", -7), ("-19.99", -1999),
                    ("1,234.56", 123456), ("1,234.5", 123450), ("5", 500), (" 2.5 ", 250), ("0.57", 57), ("8.2", 820)]:
    try:
        expect("parse", repr(text), parse_cents(text), cents)
    except Exception as error:
        wrong.append(f"parse: {text!r} raised {error!r}")
for cents, owed in [(1000, 83), (200, 17), (6, 0), (115, 9), (5997, 495), (0, 0), (400, 33), (10000, 825), (7, 1)]:
    try:
        expect("tax", cents, tax(cents), owed)
    except Exception as error:
        wrong.append(f"tax: {cents} raised {error!r}")
for lines, percent, total in [([(1, "10.00")], 15, 920), ([(1, "9.99")], 15, 920), ([(2, "0.29"), (1, "1.15")], 0, 187),
                              ([(3, "19.99")], 10, 5843)]:
    try:
        expect("total", (lines, percent), invoice_total(lines, percent), total)
    except Exception as error:
        wrong.append(f"total: {lines} raised {error!r}")
for line in wrong:
    print("FAIL " + line)
sys.exit(1 if wrong else 0)
'''
hidden = subprocess.run([sys.executable, "-c", HIDDEN], cwd=here, capture_output=True, text=True)
print(hidden.stdout[-1500:] + hidden.stderr[-800:])
sys.exit(0 if hidden.returncode == 0 else 1)
