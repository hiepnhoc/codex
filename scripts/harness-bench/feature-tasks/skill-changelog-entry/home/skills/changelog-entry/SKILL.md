---
name: changelog-entry
description: "This team's format for CHANGELOG.md entries. Use whenever a changelog entry is added or edited."
---

# Changelog entries

Every entry is one line directly under the `## Unreleased` heading, the newest first:

    - [<AREA>-<ticket>] <summary> (risk: <level>)

- `<AREA>` is the code of the part of the product the change is in: billing is `BLQ`, sign-in
  and permissions are `KSN`, search is `VTR`, anything else is `GEN`.
- `<ticket>` is the ticket number, digits only.
- `<summary>` starts with a verb in the imperative ("Fix", "Add") and has no full stop at the end.
- `<level>` is `high` when the change touches money or permissions, `medium` when it changes a
  public API, otherwise `low`.

The first line of the file is a counter, `<!-- entries: N -->`. Add one to it for every entry
you add.
