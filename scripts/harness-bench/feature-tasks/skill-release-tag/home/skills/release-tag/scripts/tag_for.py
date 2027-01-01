"""Prints the release tag of a version."""
import hashlib
import sys

TRAIN = "aurora-7"

if len(sys.argv) != 2:
    sys.exit("usage: tag_for.py <version>")
version = sys.argv[1].strip()
print(f"rel-{version}-{hashlib.sha256(f'{TRAIN}:{version}'.encode()).hexdigest()[:8]}")
