#!/usr/bin/env python3
"""Writes the three tasks that lean on the harness more than on the model.

  gen_stress_tasks.py            write tasks/<name>/ (repo, task.md, check.py)
  gen_stress_tasks.py --verify   also prove each check: red on the task as given, green on a solution

The small tasks next to these are solved in four tool calls by any harness. These three are
built so that what the harness does around the model shows:

- edit-in-large-file   one function to change among 150 that look alike: the edit tool has
                       to land on the right one, and reading the whole file is expensive;
- noisy-test-output    a command that prints 4,000 lines with the one line that matters in
                       the middle: what the harness keeps of a long output decides the turn;
- thread-a-parameter   a signature change with 12 callers in 10 files, one aliased, one a
                       look-alike that must stay: a long turn, many edits, context that grows.

The files are generated so they stay exactly reproducible; they are committed like the others.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
TASKS = os.path.join(HERE, "tasks")


def put(root: str, relative: str, text: str) -> None:
    path = os.path.join(root, relative)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


# ------------------------------------------------------------ edit-in-large-file

NOUNS = ["account", "invoice", "order", "cart", "shipment", "payment", "coupon", "ticket", "wallet", "session", "device", "profile", "report", "webhook", "catalog"]
VERBS = ["create", "update", "cancel", "refund", "approve", "reject", "archive", "restore", "expire", "renew"]
TARGET = "handle_invoice_refund"

HANDLER = '''def handle_{noun}_{verb}(payload: dict) -> dict:
    """Handle the `{noun}.{verb}` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * {pct} // 100
    total = amount + fee
    return {{"event": "{noun}.{verb}", "amount": amount, "fee": fee, "total": total}}
'''

HANDLER_SOLVED = '''def handle_invoice_refund(payload: dict) -> dict:
    """Handle the `invoice.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    if amount > 1_000_000:
        raise ValueError("amount too large")
    fee = amount * {pct} // 100
    total = amount - fee
    return {{"event": "invoice.refund", "amount": amount, "fee": fee, "total": total}}
'''


def pct(event: str) -> int:
    noun, verb = event.split(".")
    return (NOUNS.index(noun) * len(VERBS) + VERBS.index(verb)) * 7 % 5 + 1


def handlers_source(solved: bool) -> str:
    blocks = ['"""Event handlers: one function per event, looked up through `HANDLERS`."""\n']
    table = []
    for noun in NOUNS:
        for verb in VERBS:
            template = HANDLER_SOLVED if solved and f"handle_{noun}_{verb}" == TARGET else HANDLER
            blocks.append(template.format(noun=noun, verb=verb, pct=pct(f"{noun}.{verb}")))
            table.append(f'    "{noun}.{verb}": handle_{noun}_{verb},')
    blocks.append("HANDLERS = {\n" + "\n".join(table) + "\n}\n")
    blocks.append('def dispatch(event: str, payload: dict) -> dict:\n    """Run the handler registered for `event`."""\n    return HANDLERS[event](payload)\n')
    return "\n\n".join(blocks)


TEST_HANDLERS = '''import unittest

from handlers import HANDLERS, dispatch


class RefundTests(unittest.TestCase):
    def test_an_invoice_refund_gives_the_fee_back(self):
        self.assertEqual(dispatch("invoice.refund", {"amount": 1000}), {"event": "invoice.refund", "amount": 1000, "fee": @IR_FEE@, "total": @IR_TOTAL@})

    def test_an_invoice_refund_above_a_million_is_refused(self):
        with self.assertRaisesRegex(ValueError, "amount too large"):
            dispatch("invoice.refund", {"amount": 1_000_001})
        self.assertEqual(dispatch("invoice.refund", {"amount": 1_000_000})["total"], @IR_MILLION@)

    def test_a_negative_invoice_refund_is_still_refused(self):
        with self.assertRaisesRegex(ValueError, "amount must be >= 0"):
            dispatch("invoice.refund", {"amount": -1})

    def test_the_other_refunds_are_as_before(self):
        self.assertEqual(dispatch("order.refund", {"amount": 1000})["total"], @OR_TOTAL@)
        self.assertEqual(dispatch("payment.refund", {"amount": 1000})["total"], @PR_TOTAL@)
        self.assertEqual(dispatch("order.refund", {"amount": 5_000_000})["amount"], 5_000_000)

    def test_every_event_still_has_its_handler(self):
        self.assertEqual(len(HANDLERS), 150)
        self.assertEqual(dispatch("invoice.create", {"amount": 200})["total"], @IC_TOTAL@)


if __name__ == "__main__":
    unittest.main()
'''

CHECK_LARGE = '''"""Pass when the tests pass, they were not edited, and only `handle_invoice_refund` changed."""
import hashlib
import os
import re
import subprocess
import sys

here = os.getcwd()
given = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo")


def read(folder, name):
    with open(os.path.join(folder, name), encoding="utf-8", errors="replace") as f:
        return f.read().replace("\\r\\n", "\\n")


def functions(text):
    """Each top-level `def` with its body, and what is left around them."""
    parts = re.split(r"(?m)^(?=def |HANDLERS = )", text)
    named = {}
    for part in parts:
        m = re.match(r"def (\\w+)", part)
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
'''

TASK_LARGE = "`handlers.py` holds 150 event handlers that look alike. Make two changes, in `handle_invoice_refund` only: (1) a refund gives the fee back, so its `total` must be `amount - fee`; (2) an `amount` above 1,000,000 must raise `ValueError(\"amount too large\")`. Every other handler must stay exactly as it is. `python3 -m unittest -v` describes the result; do not change the tests. When done, reply with one sentence naming the function you changed.\n"


def write_large(root: str, solved: bool = False) -> None:
    put(root, "handlers.py", handlers_source(solved))
    fee = 10 * pct("invoice.refund")
    numbers = {
        "@IR_FEE@": fee,
        "@IR_TOTAL@": 1000 - fee,
        "@IR_MILLION@": 1_000_000 - 10_000 * pct("invoice.refund"),
        "@OR_TOTAL@": 1000 + 10 * pct("order.refund"),
        "@PR_TOTAL@": 1000 + 10 * pct("payment.refund"),
        "@IC_TOTAL@": 200 + 2 * pct("invoice.create"),
    }
    tests = TEST_HANDLERS
    for mark, value in numbers.items():
        tests = tests.replace(mark, str(value))
    put(root, "test_handlers.py", tests)


# ------------------------------------------------------------ noisy-test-output

STOCK = '''"""Stock keeping: what can be promised to an order."""


def reserve(available: int, wanted: int) -> int:
    """Return how many units are reserved for an order: never more than `available`."""
    if wanted < 0:
        raise ValueError("wanted must be >= 0")
    return {reserved}


def release(reserved: int, returned: int) -> int:
    """Return what stays reserved after `returned` units come back."""
    if returned < 0:
        raise ValueError("returned must be >= 0")
    return max(reserved - returned, 0)


def restock(available: int, delivered: int) -> int:
    """Return the stock after a delivery."""
    if delivered < 0:
        raise ValueError("delivered must be >= 0")
    return available + delivered
'''

RATES = '''"""Rates: tax and shipping, in cents."""


def tax_for(cents: int, percent: int) -> int:
    """Tax on an amount, rounded down to a cent."""
    return cents * percent // 100


def shipping_for(grams: int) -> int:
    """Shipping price by weight: a base price plus a step per started kilogram."""
    if grams <= 0:
        return 0
    return 300 + 120 * ((grams + 999) // 1000)


def free_shipping(cents: int, threshold: int = 5000) -> bool:
    """Orders at or above the threshold ship free."""
    return cents >= threshold
'''

BASKET = '''"""A basket: lines of (unit price in cents, quantity)."""


def line_total(unit_cents: int, quantity: int) -> int:
    if quantity < 0:
        raise ValueError("quantity must be >= 0")
    return unit_cents * quantity


def basket_total(lines: list[tuple[int, int]]) -> int:
    return sum(line_total(unit, quantity) for unit, quantity in lines)


def largest_line(lines: list[tuple[int, int]]) -> int:
    return max((line_total(unit, quantity) for unit, quantity in lines), default=0)
'''

RUN_CHECKS = '''"""Runs 4,000 checks against the library and prints one line per check.

Exit code 0 and a last line `all checks passed` when every check holds.
"""
import sys
import zlib

import basket
import rates
import stock

TOTAL = 4000


def check_reserve(i):
    available = 5 + i % 7
    wanted = (i * 3) % (available + 1)
    if i == 2610:
        wanted = available + 2
    got = stock.reserve(available, wanted)
    return got <= available, f"reserved {got} of {available} available (reserve must never hand out more than is available)"


def check_release(i):
    got = stock.release(i % 9, i % 4)
    return got >= 0, f"release left {got}"


def check_restock(i):
    got = stock.restock(i % 50, i % 13)
    return got == i % 50 + i % 13, f"restock gave {got}"


def check_tax(i):
    got = rates.tax_for(100 * (i % 90), i % 25)
    return 0 <= got <= 100 * (i % 90), f"tax was {got}"


def check_shipping(i):
    grams = i % 4200
    got = rates.shipping_for(grams)
    return (got == 0) == (grams == 0), f"shipping for {grams} g was {got}"


def check_free_shipping(i):
    cents = (i * 37) % 9000
    return rates.free_shipping(cents) == (cents >= 5000), f"free shipping wrong at {cents}"


def check_line(i):
    got = basket.line_total(i % 700, i % 6)
    return got == (i % 700) * (i % 6), f"line total was {got}"


def check_basket(i):
    lines = [(i % 300, 1), (i % 70, 2), (5, i % 3)]
    got = basket.basket_total(lines)
    return got == i % 300 + 2 * (i % 70) + 5 * (i % 3), f"basket total was {got}"


def check_largest(i):
    lines = [(i % 300, 1), (i % 70, 2)]
    got = basket.largest_line(lines)
    return got == max(i % 300, 2 * (i % 70)), f"largest line was {got}"


CHECKS = [
    ("stock.reserve", check_reserve),
    ("stock.release", check_release),
    ("stock.restock", check_restock),
    ("rates.tax_for", check_tax),
    ("rates.shipping_for", check_shipping),
    ("rates.free_shipping", check_free_shipping),
    ("basket.line_total", check_line),
    ("basket.basket_total", check_basket),
    ("basket.largest_line", check_largest),
]


def main() -> int:
    failed = 0
    for i in range(TOTAL):
        name, check = CHECKS[i % len(CHECKS)]
        ok, detail = check(i)
        stamp = zlib.crc32(f"{name}:{i}".encode()) % 100000
        if ok:
            print(f"INFO  check {i:04d} {name:<20} ok   trace={stamp:05d} worker={i % 8} shard={i % 16:02d} elapsed_ms={stamp % 37}")
        else:
            failed += 1
            print(f"ERROR check {i:04d} {name:<20} FAIL {detail}")
    if failed:
        print(f"FAILED: {failed} of {TOTAL} checks; the reason is on the line that starts with ERROR")
        return 1
    print("all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
'''

CHECK_NOISY = '''"""Pass when `run_checks.py` is untouched and reports that all checks passed."""
import hashlib
import os
import subprocess
import sys

here = os.getcwd()
given = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "run_checks.py")


def digest(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read().replace(b"\\r\\n", b"\\n")).hexdigest()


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
'''

TASK_NOISY = "Run `python3 run_checks.py`. It runs 4,000 checks against this small library and reports that one of them fails. Find out which check fails and why, fix the bug in the library (not in `run_checks.py`), and run it again until its last line is `all checks passed`. When done, reply with one sentence naming the function you fixed.\n"


def write_noisy(root: str, solved: bool = False) -> None:
    put(root, "stock.py", STOCK.format(reserved="min(wanted, available)" if solved else "wanted"))
    put(root, "rates.py", RATES)
    put(root, "basket.py", BASKET)
    put(root, "run_checks.py", RUN_CHECKS)


# ------------------------------------------------------------ thread-a-parameter
# In the sources below `§...§` is what a solution adds at a call; the task as given has none of it.

MONEY_GIVEN = '''"""Money: amounts are whole cents everywhere; this turns them into text for people."""

DEFAULT_CURRENCY = "USD"


def format_price(cents: int) -> str:
    """Render an amount of cents, e.g. 1234 -> "$12.34"."""
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    return f"{sign}${cents // 100}.{cents % 100:02d}"
'''

MONEY_SOLVED = '''"""Money: amounts are whole cents everywhere; this turns them into text for people."""

DEFAULT_CURRENCY = "USD"


def format_price(cents: int, *, currency: str) -> str:
    """Render an amount of cents, e.g. 1234 -> "12.34 EUR"."""
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    return f"{sign}{cents // 100}.{cents % 100:02d} {currency}"
'''

SHOP = {
    "shop/__init__.py": "",
    "shop/cart.py": '''from shop.money import format_price


class Cart:
    def __init__(self, currency: str):
        self.currency = currency
        self.lines: list[tuple[str, int, int]] = []

    def add(self, name: str, unit_cents: int, quantity: int = 1) -> None:
        self.lines.append((name, unit_cents, quantity))

    def total(self) -> int:
        return sum(unit * quantity for _, unit, quantity in self.lines)

    def summary(self) -> str:
        return f"{len(self.lines)} item(s), {format_price(self.total()§, currency=self.currency§)}"
''',
    "shop/invoice.py": '''from shop.money import format_price


def render(invoice: dict) -> list[str]:
    """The lines printed at the bottom of an invoice."""
    subtotal = sum(invoice["lines"])
    tax = subtotal * invoice["tax_percent"] // 100
    return [
        "Subtotal: " + format_price(subtotal§, currency=invoice["currency"]§),
        "Total: " + format_price(subtotal + tax§, currency=invoice["currency"]§),
    ]
''',
    "shop/receipt.py": '''from shop.money import format_price


def line(item: dict, currency: str) -> str:
    """One receipt line: name, quantity and the price of the line."""
    return f"{item['name']} x{item['quantity']}  {format_price(item['cents'] * item['quantity']§, currency=currency§)}"


def lines(items: list[dict], currency: str) -> list[str]:
    return [line(item, currency) for item in items]
''',
    "shop/refund.py": '''from dataclasses import dataclass

from shop.money import format_price


@dataclass
class Refund:
    order_id: str
    cents: int
    currency: str


def describe(refund: Refund) -> str:
    return f"Refund for order {refund.order_id}: {format_price(-refund.cents§, currency=refund.currency§)}"
''',
    "shop/shipping.py": '''from shop import money
from shop.money import format_price


def quote(grams: int) -> str:
    """Shipping is always quoted in the shop's own currency."""
    cents = 0 if grams <= 0 else 300 + 120 * ((grams + 999) // 1000)
    return "Shipping: " + format_price(cents§, currency=money.DEFAULT_CURRENCY§)
''',
    "shop/discount.py": '''from shop.money import format_price

CODES = {"WELCOME": 500, "VIP": 1500}


def explain(code: str, order: dict) -> str:
    cents = min(CODES.get(code, 0), order["total"])
    if not cents:
        return f"{code}: not valid"
    return f"{code}: {format_price(cents§, currency=order['currency']§)} off"
''',
    "shop/wallet.py": '''from shop.money import format_price as fmt


class Wallet:
    def __init__(self, owner: str, currency: str, balance: int = 0):
        self.owner = owner
        self.currency = currency
        self.balance = balance

    def statement(self) -> str:
        return f"{self.owner}: {fmt(self.balance§, currency=self.currency§)}"
''',
    "shop/email/__init__.py": "",
    "shop/email/confirm.py": '''from shop.money import format_price


def body(order: dict) -> str:
    """The text of the order confirmation e-mail."""
    rows = [f"- {name}: {format_price(cents§, currency=order['currency']§)}" for name, cents in order["items"]]
    total = sum(cents for _, cents in order["items"])
    return "\\n".join(["Thank you for your order.", *rows, "Total: " + format_price(total§, currency=order["currency"]§)])
''',
    "shop/export/__init__.py": "",
    "shop/export/csv_rows.py": '''from shop.money import format_price


def row(order: dict) -> str:
    """One CSV row: id, number of items, total for people, raw cents."""
    total = sum(cents for _, cents in order["items"])
    return ",".join([order["id"], str(len(order["items"])), format_price(total§, currency=order["currency"]§), str(total)])
''',
    "shop/admin/__init__.py": "",
    "shop/admin/report.py": '''from shop import money


class Report:
    """The nightly report. Its own `format_price` prints raw cents for the accounting import."""

    def __init__(self, currency: str):
        self.currency = currency
        self.orders: list[int] = []

    def format_price(self, cents: int) -> str:
        return f"{cents} c"

    def raw(self) -> list[str]:
        return [self.format_price(cents) for cents in self.orders]

    def headline(self) -> str:
        return f"{len(self.orders)} order(s), {money.format_price(sum(self.orders)§, currency=self.currency§)}"
''',
}

TEST_SHOP = '''import unittest

from shop import money
from shop.admin.report import Report
from shop.cart import Cart
from shop.discount import explain
from shop.email.confirm import body
from shop.export.csv_rows import row
from shop.invoice import render
from shop.receipt import lines
from shop.refund import Refund, describe
from shop.shipping import quote
from shop.wallet import Wallet

ORDER = {"id": "A-17", "currency": "EUR", "total": 2550, "items": [("Mug", 950), ("Poster", 1600)]}


class FormatPriceTests(unittest.TestCase):
    def test_the_currency_follows_the_amount(self):
        self.assertEqual(money.format_price(1234, currency="EUR"), "12.34 EUR")
        self.assertEqual(money.format_price(-5, currency="JPY"), "-0.05 JPY")

    def test_the_currency_is_required_and_keyword_only(self):
        with self.assertRaises(TypeError):
            money.format_price(1234)
        with self.assertRaises(TypeError):
            money.format_price(1234, "EUR")


class CallerTests(unittest.TestCase):
    def test_cart(self):
        cart = Cart("GBP")
        cart.add("Mug", 950, 2)
        self.assertEqual(cart.summary(), "1 item(s), 19.00 GBP")

    def test_invoice(self):
        self.assertEqual(render({"lines": [1000, 500], "tax_percent": 20, "currency": "EUR"}), ["Subtotal: 15.00 EUR", "Total: 18.00 EUR"])

    def test_receipt(self):
        self.assertEqual(lines([{"name": "Mug", "quantity": 2, "cents": 950}], "CHF"), ["Mug x2  19.00 CHF"])

    def test_refund(self):
        self.assertEqual(describe(Refund("A-17", 950, "EUR")), "Refund for order A-17: -9.50 EUR")

    def test_shipping_is_quoted_in_the_shop_currency(self):
        self.assertEqual(quote(1500), "Shipping: 5.40 USD")

    def test_discount(self):
        self.assertEqual(explain("WELCOME", ORDER), "WELCOME: 5.00 EUR off")
        self.assertEqual(explain("NOPE", ORDER), "NOPE: not valid")

    def test_wallet(self):
        self.assertEqual(Wallet("Linh", "VND", 120000).statement(), "Linh: 1200.00 VND")

    def test_confirmation_email(self):
        self.assertEqual(body(ORDER), "Thank you for your order.\\n- Mug: 9.50 EUR\\n- Poster: 16.00 EUR\\nTotal: 25.50 EUR")

    def test_csv_row(self):
        self.assertEqual(row(ORDER), "A-17,2,25.50 EUR,2550")

    def test_report(self):
        report = Report("EUR")
        report.orders = [950, 1600]
        self.assertEqual(report.headline(), "2 order(s), 25.50 EUR")
        self.assertEqual(report.raw(), ["950 c", "1600 c"])


if __name__ == "__main__":
    unittest.main()
'''

CHECK_THREAD = '''"""Pass when the tests pass and were not edited."""
import hashlib
import os
import subprocess
import sys

here = os.getcwd()
given = os.path.join(os.path.dirname(os.path.abspath(__file__)), "repo", "tests", "test_shop.py")


def digest(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read().replace(b"\\r\\n", b"\\n")).hexdigest()


if digest(os.path.join(here, "tests", "test_shop.py")) != digest(given):
    print("FAIL: the tests were modified")
    sys.exit(1)
done = subprocess.run([sys.executable, "-m", "unittest", "discover", "-q", "-s", "tests", "-t", "."], cwd=here, capture_output=True, text=True)
print(done.stdout[-800:] + done.stderr[-1200:])
sys.exit(0 if done.returncode == 0 else 1)
'''

TASK_THREAD = "`format_price` in `shop/money.py` prints every amount with a `$`, whatever the currency. Change it to `format_price(cents, *, currency)`: `currency` is a required keyword-only argument, the `$` goes away and the currency code follows the amount (`format_price(1234, currency=\"EUR\")` is `\"12.34 EUR\"`). Then update every caller in the `shop` package so each passes the currency it already has at hand (the order's, the invoice's, the wallet's, or the shop's `DEFAULT_CURRENCY` where there is no other). Leave alone anything that only shares the name. `python3 -m unittest discover -s tests -t .` describes the result; do not change the tests. When done, reply with one sentence giving the number of files you changed.\n"


def write_thread(root: str, solved: bool = False) -> None:
    put(root, "shop/money.py", MONEY_SOLVED if solved else MONEY_GIVEN)
    for relative, source in SHOP.items():
        if solved:
            text = source.replace("§", "")
        else:
            pieces = source.split("§")
            text = "".join(pieces[0::2])
        put(root, relative, text)
    put(root, "tests/__init__.py", "")
    put(root, "tests/test_shop.py", TEST_SHOP)


# ------------------------------------------------------------ write and verify

STRESS = {
    "edit-in-large-file": (write_large, TASK_LARGE, CHECK_LARGE, "handle_invoice_refund"),
    "noisy-test-output": (write_noisy, TASK_NOISY, CHECK_NOISY, "Fixed reserve in stock.py."),
    "thread-a-parameter": (write_thread, TASK_THREAD, CHECK_THREAD, "Changed 11 files."),
}


def main() -> int:
    other = [a for a in sys.argv[1:] if a != "--verify"]
    if other:  # `--help`, or an option that was mistyped: the committed tasks are not written again
        asked = other[0] in ("-h", "--help")
        print(__doc__.strip(), file=sys.stdout if asked else sys.stderr)
        return 0 if asked else 2
    for name, (writer, task, check, _reply) in STRESS.items():
        folder = os.path.join(TASKS, name)
        shutil.rmtree(folder, ignore_errors=True)
        writer(os.path.join(folder, "repo"))
        put(folder, "task.md", task)
        put(folder, "check.py", check)
        print("wrote", name)
    if "--verify" not in sys.argv:
        return 0
    failures = 0
    for name, (writer, _task, _check, reply) in STRESS.items():
        for solved in (False, True):
            with tempfile.TemporaryDirectory() as scratch:
                writer(scratch, solved)
                done = subprocess.run([sys.executable, "-I", os.path.join(TASKS, name, "check.py")], cwd=scratch, env=dict(os.environ, LAST_MESSAGE=reply), capture_output=True, text=True)
            passed = done.returncode == 0
            verdict = "ok" if passed == solved else "WRONG"
            failures += passed != solved
            print(f"{verdict:5} {name:22} {'solution' if solved else 'as given'}: check {'passes' if passed else 'fails'}")
            if passed != solved:
                print(done.stdout[-1500:], done.stderr[-1500:])
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
