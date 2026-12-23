from shop.money import format_price

CODES = {"WELCOME": 500, "VIP": 1500}


def explain(code: str, order: dict) -> str:
    cents = min(CODES.get(code, 0), order["total"])
    if not cents:
        return f"{code}: not valid"
    return f"{code}: {format_price(cents)} off"
