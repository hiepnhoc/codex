from dataclasses import dataclass

from shop.money import format_price


@dataclass
class Refund:
    order_id: str
    cents: int
    currency: str


def describe(refund: Refund) -> str:
    return f"Refund for order {refund.order_id}: {format_price(-refund.cents)}"
