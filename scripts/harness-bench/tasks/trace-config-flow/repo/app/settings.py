"""The effective settings: defaults, then the environment on top."""

import os

from .defaults import DEFAULTS
from .env_overrides import ENV_KEYS


def load(environ=None) -> dict:
    environ = os.environ if environ is None else environ
    merged = dict(DEFAULTS)
    for variable, key in ENV_KEYS.items():
        if variable in environ:
            merged[key] = int(environ[variable])
    return merged
