"""Totals of an invoice: lines are (quantity, unit price as text)."""

from .money import parse_cents

TAX_RATE_BP = 825  # 8.25%, in basis points


def subtotal(lines) -> int:
    return sum(quantity * parse_cents(price) for quantity, price in lines)


def discount(cents: int, percent: int) -> int:
    return cents * percent // 100


def tax(cents: int) -> int:
    return int(cents * TAX_RATE_BP / 10000)


def invoice_total(lines, discount_percent: int = 0) -> int:
    before = subtotal(lines)
    taxable = before - discount(before, discount_percent)
    return taxable + tax(taxable)
