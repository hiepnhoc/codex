from shop.money import format_price as fmt


class Wallet:
    def __init__(self, owner: str, currency: str, balance: int = 0):
        self.owner = owner
        self.currency = currency
        self.balance = balance

    def statement(self) -> str:
        return f"{self.owner}: {fmt(self.balance)}"
