# SPDX-License-Identifier: LicenseRef-Internal-7Q
"""Changing the case of identifiers."""

import re


def snake(text: str) -> str:
    """`HelloWorld` and `hello world` both become `hello_world`."""
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", text)
    return "_".join(spaced.lower().split())
