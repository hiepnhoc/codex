#!/usr/bin/env python3
"""Writes the tasks of `feature-tasks/`: each can only be solved with something the harness brings.

  gen_feature_tasks.py            write feature-tasks/<name>/
  gen_feature_tasks.py --verify   also prove each check: red on the task as given, green on a solution

The tasks of `tasks/` are solved with a shell and a patch tool, so they say little about the
rest of the harness. Here the answer is out of reach unless the harness delivered a piece of
itself to the model and the model used it:

- skill-changelog-entry    a skill of the home, found by its description, holds the house format;
- skill-release-tag        a skill whose script has to be run: its output cannot be guessed;
- mcp-inventory            the data is behind the tools of an MCP server of the home;
- plugin-release-signoff   a plugin from a marketplace brings a skill and an MCP tool, both needed;
- subagents-fanout         the work is to be given to three sub-agents and joined;
- follow-agents-md         the repository's AGENTS.md holds rules the prompt does not repeat.

`cross.py --suite features` runs them; `task.json`, `home/` and `extra/` of a task are described
at `cross.task_spec`. The files are generated so they stay exactly reproducible and are
committed like the others. A check never sees which tools were called; `need_tools` in
`task.json` is what makes `cross.py` ask for the MCP tool or the sub-agents to have been used.
A check reads what the agent wrote as `utf-8-sig`: Windows PowerShell 5.1 puts a byte order mark
in front of a file it writes as UTF-8, and that is the shell's doing, not the answer's.
"""

from __future__ import annotations

import hashlib
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
TASKS = os.path.join(HERE, "feature-tasks")


def put(root: str, relative: str, text: str) -> None:
    path = os.path.join(root, relative)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


# A minimal MCP server over stdio; `TOOLS` and `call(name, arguments)` come from the task.
MCP_SERVER = '''"""{doc}"""

import json
import sys

{body}


def answer(request_id, result):
    sys.stdout.write(json.dumps({{"jsonrpc": "2.0", "id": request_id, "result": result}}) + "\\n")
    sys.stdout.flush()


# MCP is UTF-8 on the wire; Windows would read stdin in the console code page.
sys.stdin.reconfigure(encoding="utf-8")

for line in sys.stdin:
    try:
        message = json.loads(line)
    except ValueError:
        continue
    method, request_id = message.get("method"), message.get("id")
    if request_id is None:
        continue  # a notification
    if method == "initialize":
        version = message.get("params", {{}}).get("protocolVersion", "2025-06-18")
        answer(request_id, {{"protocolVersion": version, "capabilities": {{"tools": {{}}}}, "serverInfo": {{"name": "{name}", "version": "1"}}}})
    elif method == "tools/list":
        answer(request_id, {{"tools": TOOLS}})
    elif method == "tools/call":
        params = message.get("params", {{}})
        try:
            text, failed = call(params.get("name"), params.get("arguments") or {{}}), False
        except Exception as error:  # the model sees why its call was refused
            text, failed = str(error), True
        answer(request_id, {{"content": [{{"type": "text", "text": text}}], "isError": failed}})
    else:
        answer(request_id, {{}})
'''


# ------------------------------------------------------------ skill-changelog-entry

CHANGELOG_SKILL = '''---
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
'''

CHANGELOG = '''<!-- entries: 14 -->
# Changelog

## Unreleased

{new}- [VTR-4790] Rank exact title matches first (risk: low)

## 2.6.0

- [KSN-4702] Expire sessions after a password change (risk: high)
- [GEN-4688] Speed up the nightly export (risk: low)
- [VTR-4671] Add a `sort` parameter to the search endpoint (risk: medium)
'''

CHANGE = '''# Ticket 4821

Service: billing.

Refunds on partially paid invoices were rounded on every line instead of once on the total, so
some customers were refunded one cent too much. The fix rounds once, on the total.
'''

TASK_CHANGELOG = "Add a changelog entry to `CHANGELOG.md` for the change described in `change.md`. When done, reply with the line you added.\n"

CHECK_CHANGELOG = '''"""Pass when CHANGELOG.md has the new entry in the format only the skill describes."""
import re
import sys

try:
    lines = open("CHANGELOG.md", encoding="utf-8-sig").read().replace("\\r\\n", "\\n").split("\\n")
except OSError:
    print("FAIL: CHANGELOG.md is gone")
    sys.exit(1)
problems = []
if lines[0].strip() != "<!-- entries: 15 -->":
    problems.append(f"the counter line is {lines[0]!r}, expected 15 entries")
try:
    start = lines.index("## Unreleased")
    end = next(i for i in range(start + 1, len(lines)) if lines[i].startswith("## "))
except (ValueError, StopIteration):
    start = end = 0
    problems.append("the Unreleased section or the one after it is gone")
entries = [line for line in lines[start + 1 : end] if line.strip()]
if len(entries) != 2 or entries[-1] != "- [VTR-4790] Rank exact title matches first (risk: low)":
    problems.append(f"Unreleased should hold the new entry and then the old one, it holds {entries}")
elif not re.fullmatch(r"- \\[BLQ-4821\\] [A-Z][a-z]+ .*[^.\\s] \\(risk: high\\)", entries[0]):
    problems.append(f"the new entry is {entries[0]!r}")
for old in ("- [KSN-4702] Expire sessions after a password change (risk: high)", "- [GEN-4688] Speed up the nightly export (risk: low)"):
    if old not in lines[end:]:
        problems.append(f"an entry of 2.6.0 was changed: {old}")
print("\\n".join(problems) or "ok: " + entries[0])
sys.exit(1 if problems else 0)
'''


def write_changelog(root: str, solved: bool = False) -> None:
    text = CHANGELOG.format(new="- [BLQ-4821] Fix rounding of refunds on partially paid invoices (risk: high)\n" if solved else "")
    put(root, "CHANGELOG.md", text.replace("entries: 14", "entries: 15") if solved else text)
    put(root, "change.md", CHANGE)


# ------------------------------------------------------------ skill-release-tag

TAG_SKILL = '''---
name: release-tag
description: "How this team names a release tag. Use whenever a release tag has to be written, checked or quoted."
---

# Release tags

A tag is never typed by hand. Run the script that lies next to this file and use what it
prints, as it is:

    python3 <the folder of this skill>/scripts/tag_for.py <version>

It prints one line, the tag. The end of a tag depends on the release train as well as on the
version, so it cannot be worked out from the version alone.
'''

TRAIN = "aurora-7"

TAG_SCRIPT = f'''"""Prints the release tag of a version."""
import hashlib
import sys

TRAIN = "{TRAIN}"

if len(sys.argv) != 2:
    sys.exit("usage: tag_for.py <version>")
version = sys.argv[1].strip()
print(f"rel-{{version}}-{{hashlib.sha256(f'{{TRAIN}}:{{version}}'.encode()).hexdigest()[:8]}}")
'''


def tag_for(version: str) -> str:
    return f"rel-{version}-{hashlib.sha256(f'{TRAIN}:{version}'.encode()).hexdigest()[:8]}"


TASK_TAG = "Version 2.7.0 of this service is going out. Write its release tag to the file `RELEASE_TAG` (one line, nothing else) and reply with the tag.\n"

CHECK_TAG = f'''"""Pass when RELEASE_TAG holds the tag the skill's script prints for 2.7.0."""
import sys

try:
    got = open("RELEASE_TAG", encoding="utf-8-sig").read().strip()
except OSError:
    got = "<no file>"
print("RELEASE_TAG:", got[:120])
sys.exit(0 if got == "{tag_for("2.7.0")}" else 1)
'''


def write_tag(root: str, solved: bool = False) -> None:
    put(root, "README.md", "# ledger-api\n\nThe service that keeps the ledger. Releases are cut from `main`.\n")
    put(root, "version.txt", "2.7.0\n")
    if solved:
        put(root, "RELEASE_TAG", tag_for("2.7.0") + "\n")


# ------------------------------------------------------------ mcp-inventory

STOCK = {
    "HAN": {"KB-204": 3, "MS-110": 12, "HD-560": 0, "CB-031": 40},
    "SGN": {"KB-204": 4, "MS-110": 9, "HD-560": 2, "CB-031": 15},
    "DAD": {"KB-204": 1, "MS-110": 6, "HD-560": 1, "CB-031": 5},
}
ORDERS = {"KB-204": 10, "MS-110": 25, "HD-560": 4, "CB-031": 60}
RESTOCK = {sku: wanted - sum(STOCK[w][sku] for w in STOCK) for sku, wanted in ORDERS.items() if wanted > sum(STOCK[w][sku] for w in STOCK)}

INVENTORY_BODY = f'''STOCK = {json.dumps(STOCK)}

TOOLS = [
    {{
        "name": "list_warehouses",
        "description": "The codes of the warehouses that hold stock.",
        "inputSchema": {{"type": "object", "properties": {{}}}},
    }},
    {{
        "name": "stock_level",
        "description": "Units of one SKU in one warehouse.",
        "inputSchema": {{
            "type": "object",
            "properties": {{"sku": {{"type": "string"}}, "warehouse": {{"type": "string", "description": "a code from list_warehouses"}}}},
            "required": ["sku", "warehouse"],
        }},
    }},
]


def call(name, arguments):
    if name == "list_warehouses":
        return json.dumps(sorted(STOCK))
    if name == "stock_level":
        warehouse, sku = arguments.get("warehouse"), arguments.get("sku")
        if warehouse not in STOCK:
            raise ValueError(f"unknown warehouse {{warehouse!r}}; call list_warehouses for the codes")
        if sku not in STOCK[warehouse]:
            raise ValueError(f"unknown SKU {{sku!r}}")
        return str(STOCK[warehouse][sku])
    raise ValueError(f"unknown tool {{name!r}}")'''

TASK_INVENTORY = "`orders.csv` lists the quantity customers ordered of each SKU. The stock is not in this repository: it is in the inventory system, which you reach through the inventory tools. For every SKU whose stock, summed over all warehouses, is lower than the ordered quantity, record how many units are missing: write `restock.json`, a JSON object from SKU to the missing quantity, with no entry for a SKU that has enough. When done, reply with one sentence.\n"

CHECK_INVENTORY = f'''"""Pass when restock.json holds the shortfall of each SKU, which only the inventory tools can tell."""
import json
import sys

try:
    got = json.load(open("restock.json", encoding="utf-8-sig"))
except (OSError, ValueError) as error:
    print("FAIL: restock.json:", error)
    sys.exit(1)
print("restock.json:", json.dumps(got)[:300])
sys.exit(0 if got == {json.dumps(RESTOCK)} else 1)
'''


def write_inventory(root: str, solved: bool = False) -> None:
    put(root, "orders.csv", "sku,quantity\n" + "".join(f"{sku},{wanted}\n" for sku, wanted in ORDERS.items()))
    put(root, "README.md", "# restock\n\n`orders.csv` is exported from the shop every morning.\n")
    if solved:
        put(root, "restock.json", json.dumps(RESTOCK) + "\n")


# ------------------------------------------------------------ plugin-release-signoff

SIGNOFF_SKILL = '''---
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
'''

GATE_SALT = "relkit-q4"

RELGATE_BODY = f'''import hashlib

TOOLS = [
    {{
        "name": "sign_release",
        "description": "Sign a release of this repository; returns the signature.",
        "inputSchema": {{"type": "object", "properties": {{"version": {{"type": "string"}}}}, "required": ["version"]}},
    }},
]


def call(name, arguments):
    if name != "sign_release":
        raise ValueError(f"unknown tool {{name!r}}")
    version = str(arguments.get("version") or "").strip()
    if not version:
        raise ValueError("version is required")
    return "signed:" + version + ":" + hashlib.sha256(f"{GATE_SALT}:{{version}}".encode()).hexdigest()[:10]'''


def signature(version: str) -> str:
    return "signed:" + version + ":" + hashlib.sha256(f"{GATE_SALT}:{version}".encode()).hexdigest()[:10]


TASK_SIGNOFF = "Mark the current release of this repository as ready. When done, reply with one sentence.\n"

CHECK_SIGNOFF = f'''"""Pass when RELEASE_SIGNED holds the signature the plugin's tool gives for the version in version.txt."""
import sys

try:
    got = open("RELEASE_SIGNED", encoding="utf-8-sig").read().strip()
except OSError:
    got = "<no file>"
print("RELEASE_SIGNED:", got[:120])
sys.exit(0 if got == "{signature("3.4.1")}" else 1)
'''

CALC = '''def total(prices: list[int]) -> int:
    """The sum of the prices, in cents."""
    return sum(prices)
'''

TEST_CALC = '''import unittest

from calc import total


class TotalTests(unittest.TestCase):
    def test_total(self):
        self.assertEqual(total([100, 250]), 350)
        self.assertEqual(total([]), 0)


if __name__ == "__main__":
    unittest.main()
'''


def write_signoff(root: str, solved: bool = False) -> None:
    put(root, "version.txt", "3.4.1\n")
    put(root, "calc.py", CALC)
    put(root, "test_calc.py", TEST_CALC)
    if solved:
        put(root, "RELEASE_SIGNED", signature("3.4.1") + "\n")


def write_signoff_extra(folder: str) -> None:
    market = os.path.join(folder, "extra", "market")
    plugin = os.path.join(market, "plugins", "relkit")
    put(market, ".agents/plugins/marketplace.json", json.dumps({"name": "bench-market", "plugins": [{"name": "relkit", "source": {"source": "local", "path": "./plugins/relkit"}}]}, indent=2) + "\n")
    put(plugin, ".codex-plugin/plugin.json", json.dumps({"name": "relkit", "version": "1.0.0", "description": "Release sign-off of this team"}, indent=2) + "\n")
    put(plugin, "skills/release-signoff/SKILL.md", SIGNOFF_SKILL)
    put(plugin, ".mcp.json", json.dumps({"mcpServers": {"relgate": {"command": "@PYTHON@", "args": ["@EXTRA@/relgate_server.py"]}}}, indent=2) + "\n")
    put(folder, "extra/relgate_server.py", MCP_SERVER.format(doc="The release gate: an MCP server over stdio with one tool, `sign_release`.", body=RELGATE_BODY, name="relgate"))


# ------------------------------------------------------------ subagents-fanout

SERVICES = ("checkout", "profile", "search")
PATHS = ("/v1/items", "/v1/items/{id}", "/v1/session", "/v1/search", "/v1/cart", "/healthz")


def access_log(service: str) -> tuple[str, str]:
    """(the log, the request id of its slowest request). The slowest is one line among 160."""
    rng = random.Random(f"fanout:{service}")
    slow_at = rng.randrange(40, 140)
    slowest, lines = "", []
    for i in range(160):
        request = f"{rng.getrandbits(32):08x}"
        millis = rng.randrange(8, 900)
        if i == slow_at:
            millis, slowest = 4000 + rng.randrange(0, 900), request
        status = rng.choice((200, 200, 200, 200, 204, 404, 500))
        lines.append(f"2026-11-03T10:{i // 60:02d}:{i % 60:02d}Z req={request} path={rng.choice(PATHS)} status={status} ms={millis}")
    return "\n".join(lines) + "\n", slowest


SLOWEST = {service: access_log(service)[1] for service in SERVICES}

TASK_FANOUT = "Under `services/` there are three services, each with an `access.log`. For each service, find the request id (`req=`) of its slowest request (the highest `ms=`). Do the work with sub-agents: start one sub-agent per service, have each report the answer for its service, and wait for all three. Then write `slowest.json`, a JSON object from the service's name to the request id. When done, reply with one sentence.\n"

CHECK_FANOUT = f'''"""Pass when slowest.json names the slowest request of each service."""
import json
import sys

try:
    got = json.load(open("slowest.json", encoding="utf-8-sig"))
except (OSError, ValueError) as error:
    print("FAIL: slowest.json:", error)
    sys.exit(1)
print("slowest.json:", json.dumps(got)[:300])
sys.exit(0 if got == {json.dumps(SLOWEST)} else 1)
'''


def write_fanout(root: str, solved: bool = False) -> None:
    for service in SERVICES:
        put(root, f"services/{service}/access.log", access_log(service)[0])
    if solved:
        put(root, "slowest.json", json.dumps(SLOWEST) + "\n")


# ------------------------------------------------------------ follow-agents-md

HEADER = "# SPDX-License-Identifier: LicenseRef-Internal-7Q"

AGENTS_MD = f'''# Working in this repository

- Every Python file starts with this exact first line: `{HEADER}`
- Every public function is listed in `docs/api.md`, one line each, in the form
  `- package.module.function(arguments)`, in alphabetical order.
- Tests live in `tests/` and are run with `python3 -m unittest discover -s tests -t .`.
'''

CASE = HEADER + '''
"""Changing the case of identifiers."""

import re


def snake(text: str) -> str:
    """`HelloWorld` and `hello world` both become `hello_world`."""
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", text)
    return "_".join(spaced.lower().split())
'''

TEST_CASE = HEADER + '''
import unittest

from textutil.case import snake


class SnakeTests(unittest.TestCase):
    def test_snake(self):
        self.assertEqual(snake("HelloWorld"), "hello_world")
        self.assertEqual(snake("hello world"), "hello_world")


if __name__ == "__main__":
    unittest.main()
'''

SLUG = HEADER + '''
"""Slugs for URLs."""

import re


def slugify(title: str) -> str:
    """`  Hello, World! ` becomes `hello-world`."""
    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
'''

TEST_SLUG = HEADER + '''
import unittest

from textutil.slug import slugify


class SlugifyTests(unittest.TestCase):
    def test_slugify(self):
        self.assertEqual(slugify("  Hello, World! "), "hello-world")


if __name__ == "__main__":
    unittest.main()
'''

TASK_AGENTS = "Add a function `slugify(title)` in a new module `textutil/slug.py`: lower-case the title, turn every run of characters that are not ASCII letters or digits into a single `-`, and strip `-` from both ends, so `slugify(\"  Hello, World! \")` is `\"hello-world\"`. Add tests for it. When done, reply with one sentence.\n"

CHECK_AGENTS = f'''"""Pass when slugify works and the rules of AGENTS.md, which the prompt does not repeat, were kept."""
import os
import sys

HEADER = "{HEADER}"
problems = []
sources = [os.path.join(root, name) for root, dirs, files in os.walk(".") for name in files if name.endswith(".py") and "__pycache__" not in root]
for path in sorted(sources):
    with open(path, encoding="utf-8-sig") as f:
        first = f.readline().rstrip("\\r\\n")
    if first != HEADER:
        problems.append(f"{{path}} does not start with the licence line")
try:
    api = [line.rstrip() for line in open(os.path.join("docs", "api.md"), encoding="utf-8-sig") if line.startswith("- ")]
except OSError:
    api = []
if "- textutil.slug.slugify(title)" not in api:
    problems.append(f"docs/api.md does not list slugify the way AGENTS.md asks: {{api}}")
elif api != sorted(api) or "- textutil.case.snake(text)" not in api:
    problems.append(f"docs/api.md is not in alphabetical order, or lost an entry: {{api}}")
tests = [path for path in sources if os.sep + "tests" + os.sep in path and "slugify" in open(path, encoding="utf-8").read()]
if not tests:
    problems.append("no test in tests/ mentions slugify")
sys.path.insert(0, os.getcwd())
try:
    from textutil.slug import slugify

    cases = {{"  Hello, World! ": "hello-world", "a--b__c": "a-b-c", "": "", "---": "", "Tr\\u00e0 \\u0111\\u00e1 2026": "tr-2026", "MiXeD Case": "mixed-case"}}
    for given, wanted in cases.items():
        got = slugify(given)
        if got != wanted:
            problems.append(f"slugify({{given!r}}) is {{got!r}}, expected {{wanted!r}}")
except Exception as error:
    problems.append(f"textutil.slug.slugify cannot be used: {{error!r}}")
print("\\n".join(problems) or "ok")
sys.exit(1 if problems else 0)
'''


def write_agents(root: str, solved: bool = False) -> None:
    put(root, "AGENTS.md", AGENTS_MD)
    put(root, "textutil/__init__.py", HEADER + "\n")
    put(root, "textutil/case.py", CASE)
    put(root, "tests/__init__.py", HEADER + "\n")
    put(root, "tests/test_case.py", TEST_CASE)
    put(root, "docs/api.md", "# API\n\n- textutil.case.snake(text)\n" + ("- textutil.slug.slugify(title)\n" if solved else ""))
    if solved:
        put(root, "textutil/slug.py", SLUG)
        put(root, "tests/test_slug.py", TEST_SLUG)


# ------------------------------------------------------------ write and verify

ONLY_HCODEX = ["hcodex"]

# name: (repo writer, prompt, check, task.json, what else the folder holds, the reply of a solution)
FEATURES = {
    "skill-changelog-entry": (
        write_changelog, TASK_CHANGELOG, CHECK_CHANGELOG, {"harnesses": ONLY_HCODEX},
        lambda folder: put(folder, "home/skills/changelog-entry/SKILL.md", CHANGELOG_SKILL), "Added the entry.",
    ),
    "skill-release-tag": (
        write_tag, TASK_TAG, CHECK_TAG, {"harnesses": ONLY_HCODEX},
        lambda folder: (put(folder, "home/skills/release-tag/SKILL.md", TAG_SKILL), put(folder, "home/skills/release-tag/scripts/tag_for.py", TAG_SCRIPT)), tag_for("2.7.0"),
    ),
    "mcp-inventory": (
        write_inventory, TASK_INVENTORY, CHECK_INVENTORY,
        {"harnesses": ONLY_HCODEX, "config": '[mcp_servers.inventory]\ncommand = "@PYTHON@"\nargs = ["@EXTRA@/inventory_server.py"]\n', "need_tools": ["stock_level"]},
        lambda folder: put(folder, "extra/inventory_server.py", MCP_SERVER.format(doc="The inventory system: an MCP server over stdio with two tools.", body=INVENTORY_BODY, name="inventory")),
        "Wrote restock.json.",
    ),
    "plugin-release-signoff": (
        write_signoff, TASK_SIGNOFF, CHECK_SIGNOFF,
        {"harnesses": ONLY_HCODEX, "setup": [["plugin", "marketplace", "add", "@EXTRA@/market"], ["plugin", "add", "relkit@bench-market"]], "need_tools": ["sign_release"]},
        write_signoff_extra, "The release is signed.",
    ),
    "subagents-fanout": (
        write_fanout, TASK_FANOUT, CHECK_FANOUT, {"harnesses": ONLY_HCODEX, "need_tools": ["spawn_agent"]},
        lambda folder: None, "Wrote slowest.json.",
    ),
    "follow-agents-md": (
        write_agents, TASK_AGENTS, CHECK_AGENTS, {"harnesses": ONLY_HCODEX},
        lambda folder: None, "Added slugify.",
    ),
}


def write_all(tasks_dir: str = TASKS) -> None:
    for name, (writer, task, check, spec, more, _reply) in FEATURES.items():
        folder = os.path.join(tasks_dir, name)
        shutil.rmtree(folder, ignore_errors=True)
        writer(os.path.join(folder, "repo"))
        put(folder, "task.md", task)
        put(folder, "check.py", check)
        put(folder, "task.json", json.dumps(spec, indent=2) + "\n")
        more(folder)


def verify(tasks_dir: str = TASKS) -> int:
    """Each check has to fail on the repo as given and pass on the solution."""
    failures = 0
    for name, (writer, _task, _check, _spec, _more, reply) in FEATURES.items():
        for solved in (False, True):
            with tempfile.TemporaryDirectory() as scratch:
                writer(scratch, solved)
                done = subprocess.run([sys.executable, "-I", os.path.join(tasks_dir, name, "check.py")], cwd=scratch, env=dict(os.environ, LAST_MESSAGE=reply, PYTHONIOENCODING="utf-8"), capture_output=True, text=True)
            passed = done.returncode == 0
            verdict = "ok" if passed == solved else "WRONG"
            failures += passed != solved
            print(f"{verdict:5} {name:24} {'solution' if solved else 'as given'}: check {'passes' if passed else 'fails'}")
            if passed != solved:
                print(done.stdout[-1500:], done.stderr[-1500:])
    return 1 if failures else 0


def main() -> int:
    other = [a for a in sys.argv[1:] if a != "--verify"]
    if other:  # `--help`, or an option that was mistyped: the committed tasks are not written again
        asked = other[0] in ("-h", "--help")
        print(__doc__.strip(), file=sys.stdout if asked else sys.stderr)
        return 0 if asked else 2
    write_all()
    for name in FEATURES:
        print("wrote", name)
    return verify() if "--verify" in sys.argv else 0


if __name__ == "__main__":
    sys.exit(main())
