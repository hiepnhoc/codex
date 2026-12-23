from shop import money
from shop.money import format_price


def quote(grams: int) -> str:
    """Shipping is always quoted in the shop's own currency."""
    cents = 0 if grams <= 0 else 300 + 120 * ((grams + 999) // 1000)
    return "Shipping: " + format_price(cents)
