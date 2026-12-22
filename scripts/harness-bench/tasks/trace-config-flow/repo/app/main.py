"""Command line entry: `python -m app.main sync batch`."""

import sys

from .workers.export import run_export
from .workers.sync import run_sync


def main(argv):
    command, profile = argv[1], argv[2] if len(argv) > 2 else "default"
    if command == "sync":
        return run_sync(profile, fetch=lambda: [])
    if command == "export":
        return run_export([], push=lambda batch: None)
    raise SystemExit(f"unknown command {command}")


if __name__ == "__main__":
    main(sys.argv)
