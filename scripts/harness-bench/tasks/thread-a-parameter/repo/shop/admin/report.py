from shop import money


class Report:
    """The nightly report. Its own `format_price` prints raw cents for the accounting import."""

    def __init__(self, currency: str):
        self.currency = currency
        self.orders: list[int] = []

    def format_price(self, cents: int) -> str:
        return f"{cents} c"

    def raw(self) -> list[str]:
        return [self.format_price(cents) for cents in self.orders]

    def headline(self) -> str:
        return f"{len(self.orders)} order(s), {money.format_price(sum(self.orders))}"
