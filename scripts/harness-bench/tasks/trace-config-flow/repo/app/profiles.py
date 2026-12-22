"""Profile names as callers write them, and the name the settings use."""

ALIASES = {
    "batch": "bulk",
    "nightly": "bulk",
    "interactive": "default",
    "ui": "default",
    "tail": "stream",
}


def canonical(profile: str) -> str:
    name = profile.strip().lower()
    return ALIASES.get(name, name)
