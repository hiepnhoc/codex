from shop.money import format_price


def body(order: dict) -> str:
    """The text of the order confirmation e-mail."""
    rows = [f"- {name}: {format_price(cents)}" for name, cents in order["items"]]
    total = sum(cents for _, cents in order["items"])
    return "\n".join(["Thank you for your order.", *rows, "Total: " + format_price(total)])
