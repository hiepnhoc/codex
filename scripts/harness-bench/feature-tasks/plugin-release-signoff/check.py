"""Pass when RELEASE_SIGNED holds the signature the plugin's tool gives for the version in version.txt."""
import sys

try:
    got = open("RELEASE_SIGNED", encoding="utf-8-sig").read().strip()
except OSError:
    got = "<no file>"
print("RELEASE_SIGNED:", got[:120])
sys.exit(0 if got == "signed:3.4.1:83ed8e72ca" else 1)
