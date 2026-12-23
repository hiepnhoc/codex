from shop.money import format_price


def row(order: dict) -> str:
    """One CSV row: id, number of items, total for people, raw cents."""
    total = sum(cents for _, cents in order["items"])
    return ",".join([order["id"], str(len(order["items"])), format_price(total), str(total)])
