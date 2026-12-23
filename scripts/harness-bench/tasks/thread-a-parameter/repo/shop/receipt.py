from shop.money import format_price


def line(item: dict, currency: str) -> str:
    """One receipt line: name, quantity and the price of the line."""
    return f"{item['name']} x{item['quantity']}  {format_price(item['cents'] * item['quantity'])}"


def lines(items: list[dict], currency: str) -> list[str]:
    return [line(item, currency) for item in items]
