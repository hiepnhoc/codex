"""Runs 4,000 checks against the library and prints one line per check.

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
