"""Retry policy per profile."""

from dataclasses import dataclass

from .profiles import canonical
from .settings import load


@dataclass(frozen=True)
class Policy:
    attempts: int
    delay_ms: int
    jitter_ms: int


def policy_for(profile: str, environ=None) -> Policy:
    name = canonical(profile)
    settings = load(environ)
    return Policy(
        attempts=settings.get(f"retry.{name}.attempts", settings["retry.default.attempts"]),
        delay_ms=settings.get(f"retry.{name}.delay_ms", settings["retry.default.delay_ms"]),
        jitter_ms=settings.get(f"retry.{profile}.jitter_ms", 0),
    )
