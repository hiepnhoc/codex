---
name: release-signoff
description: "How a release is marked ready in this team. Use when asked to mark, sign off or declare a release ready."
---

# Release sign-off

A release is ready when it carries a signature of the release gate:

1. Run the tests (`python3 -m unittest`). A release whose tests fail is not signed.
2. Read the version from `version.txt`.
3. Call the `sign_release` tool of the `relgate` server with that version.
4. Write the signature the tool returns, alone on one line, to the file `RELEASE_SIGNED` at
   the root of the repository.
