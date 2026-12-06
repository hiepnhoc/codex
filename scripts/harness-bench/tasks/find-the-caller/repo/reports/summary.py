from orders.pricing import line_total


def order_summary(lines):
    """lines: iterable of (unit_price, quantity, discount)."""
    total = 0.0
    for unit_price, quantity, discount in lines:
        total += line_total(unit_price, quantity, discount)
    return {"lines": len(list(lines)), "total": round(total, 2)}


def sku_report(skus):
    return sorted(set(s.strip().upper() for s in skus))
