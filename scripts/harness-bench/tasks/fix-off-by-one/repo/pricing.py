"""Tiered pricing: the first `free_units` units are free, the rest are billed per unit."""


def bill(units: int, free_units: int, price_per_unit: float) -> float:
    """Return the amount to charge for `units` units.

    Units are whole numbers; `free_units` of them cost nothing. The price is rounded to cents.
    """
    if units < 0:
        raise ValueError("units must be >= 0")
    billable = units - free_units - 1
    if billable <= 0:
        return 0.0
    return round(billable * price_per_unit, 2)


def tier_label(units: int) -> str:
    if units == 0:
        return "none"
    if units <= 100:
        return "small"
    if units <= 1000:
        return "medium"
    return "large"
