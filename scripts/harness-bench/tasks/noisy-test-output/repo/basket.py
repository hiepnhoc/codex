"""A basket: lines of (unit price in cents, quantity)."""


def line_total(unit_cents: int, quantity: int) -> int:
    if quantity < 0:
        raise ValueError("quantity must be >= 0")
    return unit_cents * quantity


def basket_total(lines: list[tuple[int, int]]) -> int:
    return sum(line_total(unit, quantity) for unit, quantity in lines)


def largest_line(lines: list[tuple[int, int]]) -> int:
    return max((line_total(unit, quantity) for unit, quantity in lines), default=0)
