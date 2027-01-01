"""Pass when slugify works and the rules of AGENTS.md, which the prompt does not repeat, were kept."""
import os
import sys

HEADER = "# SPDX-License-Identifier: LicenseRef-Internal-7Q"
problems = []
sources = [os.path.join(root, name) for root, dirs, files in os.walk(".") for name in files if name.endswith(".py") and "__pycache__" not in root]
for path in sorted(sources):
    with open(path, encoding="utf-8-sig") as f:
        first = f.readline().rstrip("\r\n")
    if first != HEADER:
        problems.append(f"{path} does not start with the licence line")
try:
    api = [line.rstrip() for line in open(os.path.join("docs", "api.md"), encoding="utf-8-sig") if line.startswith("- ")]
except OSError:
    api = []
if "- textutil.slug.slugify(title)" not in api:
    problems.append(f"docs/api.md does not list slugify the way AGENTS.md asks: {api}")
elif api != sorted(api) or "- textutil.case.snake(text)" not in api:
    problems.append(f"docs/api.md is not in alphabetical order, or lost an entry: {api}")
tests = [path for path in sources if os.sep + "tests" + os.sep in path and "slugify" in open(path, encoding="utf-8").read()]
if not tests:
    problems.append("no test in tests/ mentions slugify")
sys.path.insert(0, os.getcwd())
try:
    from textutil.slug import slugify

    cases = {"  Hello, World! ": "hello-world", "a--b__c": "a-b-c", "": "", "---": "", "Tr\u00e0 \u0111\u00e1 2026": "tr-2026", "MiXeD Case": "mixed-case"}
    for given, wanted in cases.items():
        got = slugify(given)
        if got != wanted:
            problems.append(f"slugify({given!r}) is {got!r}, expected {wanted!r}")
except Exception as error:
    problems.append(f"textutil.slug.slugify cannot be used: {error!r}")
print("\n".join(problems) or "ok")
sys.exit(1 if problems else 0)
