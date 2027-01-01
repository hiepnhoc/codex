# Working in this repository

- Every Python file starts with this exact first line: `# SPDX-License-Identifier: LicenseRef-Internal-7Q`
- Every public function is listed in `docs/api.md`, one line each, in the form
  `- package.module.function(arguments)`, in alphabetical order.
- Tests live in `tests/` and are run with `python3 -m unittest discover -s tests -t .`.
