"""Human-readable durations.

`parse_duration("2m30s") == 150`. See test_durations.py for the exact contract.
"""


def parse_duration(text: str) -> int:
    raise NotImplementedError("parse_duration is not written yet")


def format_duration(seconds: int) -> str:
    """Inverse of parse_duration for whole seconds: 150 -> "2m30s"."""
    if seconds < 0:
        raise ValueError("seconds must be >= 0")
    hours, rest = divmod(seconds, 3600)
    minutes, secs = divmod(rest, 60)
    parts = []
    if hours:
        parts.append(f"{hours}h")
    if minutes:
        parts.append(f"{minutes}m")
    if secs or not parts:
        parts.append(f"{secs}s")
    return "".join(parts)
