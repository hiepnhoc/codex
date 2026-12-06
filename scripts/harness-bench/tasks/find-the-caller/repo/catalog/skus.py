def normalize_sku(raw: str) -> str:
    """Upper-case, no spaces, dashes collapsed."""
    return "-".join(part for part in raw.strip().upper().replace(" ", "").split("-") if part)


def sku_prefix(raw: str) -> str:
    return normalize_sku(raw).split("-")[0]


def is_bundle(raw: str) -> bool:
    return normalize_sku(raw).startswith("BND-")
