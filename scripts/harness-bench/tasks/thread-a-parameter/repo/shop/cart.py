from shop.money import format_price


class Cart:
    def __init__(self, currency: str):
        self.currency = currency
        self.lines: list[tuple[str, int, int]] = []

    def add(self, name: str, unit_cents: int, quantity: int = 1) -> None:
        self.lines.append((name, unit_cents, quantity))

    def total(self) -> int:
        return sum(unit * quantity for _, unit, quantity in self.lines)

    def summary(self) -> str:
        return f"{len(self.lines)} item(s), {format_price(self.total())}"
