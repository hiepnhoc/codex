import json
import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    base_url: str
    timeout_seconds: int
    max_retries: int


def load(path: str | None = None) -> Settings:
    path = path or os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
    with open(path, encoding="utf-8") as f:
        raw = json.load(f)
    return Settings(
        base_url=raw["base_url"],
        timeout_seconds=int(raw.get("timeout_seconds", 30)),
        max_retries=int(raw.get("max_retries", 0)),
    )
