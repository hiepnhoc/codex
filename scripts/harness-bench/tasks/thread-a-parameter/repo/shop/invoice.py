from shop.money import format_price


def render(invoice: dict) -> list[str]:
    """The lines printed at the bottom of an invoice."""
    subtotal = sum(invoice["lines"])
    tax = subtotal * invoice["tax_percent"] // 100
    return [
        "Subtotal: " + format_price(subtotal),
        "Total: " + format_price(subtotal + tax),
    ]
