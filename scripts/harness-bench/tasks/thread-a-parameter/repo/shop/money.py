"""Money: amounts are whole cents everywhere; this turns them into text for people."""

DEFAULT_CURRENCY = "USD"


def format_price(cents: int) -> str:
    """Render an amount of cents, e.g. 1234 -> "$12.34"."""
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    return f"{sign}${cents // 100}.{cents % 100:02d}"
