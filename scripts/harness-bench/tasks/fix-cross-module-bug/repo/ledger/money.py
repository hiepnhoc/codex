"""Money is kept in integer cents everywhere."""


def parse_cents(text: str) -> int:
    """'1,234.50' -> 123450. At most two decimals; a leading minus is allowed."""
    cleaned = text.strip().replace(",", "")
    return int(float(cleaned) * 100)


def format_cents(cents: int) -> str:
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    return f"{sign}{cents // 100}.{cents % 100:02d}"
