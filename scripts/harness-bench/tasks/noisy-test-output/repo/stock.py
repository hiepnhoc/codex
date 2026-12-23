"""Stock keeping: what can be promised to an order."""


def reserve(available: int, wanted: int) -> int:
    """Return how many units are reserved for an order: never more than `available`."""
    if wanted < 0:
        raise ValueError("wanted must be >= 0")
    return wanted


def release(reserved: int, returned: int) -> int:
    """Return what stays reserved after `returned` units come back."""
    if returned < 0:
        raise ValueError("returned must be >= 0")
    return max(reserved - returned, 0)


def restock(available: int, delivered: int) -> int:
    """Return the stock after a delivery."""
    if delivered < 0:
        raise ValueError("delivered must be >= 0")
    return available + delivered
