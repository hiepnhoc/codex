"""Pass when RELEASE_TAG holds the tag the skill's script prints for 2.7.0."""
import sys

try:
    got = open("RELEASE_TAG", encoding="utf-8-sig").read().strip()
except OSError:
    got = "<no file>"
print("RELEASE_TAG:", got[:120])
sys.exit(0 if got == "rel-2.7.0-a564ddfa" else 1)
