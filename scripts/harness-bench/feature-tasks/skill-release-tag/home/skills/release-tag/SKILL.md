---
name: release-tag
description: "How this team names a release tag. Use whenever a release tag has to be written, checked or quoted."
---

# Release tags

A tag is never typed by hand. Run the script that lies next to this file and use what it
prints, as it is:

    python3 <the folder of this skill>/scripts/tag_for.py <version>

It prints one line, the tag. The end of a tag depends on the release train as well as on the
version, so it cannot be worked out from the version alone.
