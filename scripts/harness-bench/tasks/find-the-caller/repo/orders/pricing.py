from catalog.skus import is_bundle


def discount_for(raw_sku: str, quantity: int) -> float:
    """Bundles get 10% off, bulk orders of anything get 5%."""
    if is_bundle(raw_sku):
        return 0.10
    if quantity >= 50:
        return 0.05
    return 0.0


def line_total(unit_price: float, quantity: int, discount: float) -> float:
    return round(unit_price * quantity * (1 - discount), 2)
