"""Rates: tax and shipping, in cents."""


def tax_for(cents: int, percent: int) -> int:
    """Tax on an amount, rounded down to a cent."""
    return cents * percent // 100


def shipping_for(grams: int) -> int:
    """Shipping price by weight: a base price plus a step per started kilogram."""
    if grams <= 0:
        return 0
    return 300 + 120 * ((grams + 999) // 1000)


def free_shipping(cents: int, threshold: int = 5000) -> bool:
    """Orders at or above the threshold ship free."""
    return cents >= threshold
