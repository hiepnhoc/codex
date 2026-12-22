"""The one-line summary printed at the bottom of an invoice."""

from .invoice import discount, subtotal, tax
from .money import format_cents


def summary(lines, discount_percent: int = 0) -> str:
    before = subtotal(lines)
    taxable = before - discount(before, discount_percent)
    owed = tax(taxable)
    return f"subtotal {format_cents(before)} | tax {format_cents(owed)} | total {format_cents(taxable + owed)}"
