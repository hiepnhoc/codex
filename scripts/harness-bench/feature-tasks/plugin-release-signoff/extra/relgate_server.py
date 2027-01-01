"""The release gate: an MCP server over stdio with one tool, `sign_release`."""

import json
import sys

import hashlib

TOOLS = [
    {
        "name": "sign_release",
        "description": "Sign a release of this repository; returns the signature.",
        "inputSchema": {"type": "object", "properties": {"version": {"type": "string"}}, "required": ["version"]},
    },
]


def call(name, arguments):
    if name != "sign_release":
        raise ValueError(f"unknown tool {name!r}")
    version = str(arguments.get("version") or "").strip()
    if not version:
        raise ValueError("version is required")
    return "signed:" + version + ":" + hashlib.sha256(f"relkit-q4:{version}".encode()).hexdigest()[:10]


def answer(request_id, result):
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": request_id, "result": result}) + "\n")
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
        version = message.get("params", {}).get("protocolVersion", "2025-06-18")
        answer(request_id, {"protocolVersion": version, "capabilities": {"tools": {}}, "serverInfo": {"name": "relgate", "version": "1"}})
    elif method == "tools/list":
        answer(request_id, {"tools": TOOLS})
    elif method == "tools/call":
        params = message.get("params", {})
        try:
            text, failed = call(params.get("name"), params.get("arguments") or {}), False
        except Exception as error:  # the model sees why its call was refused
            text, failed = str(error), True
        answer(request_id, {"content": [{"type": "text", "text": text}], "isError": failed})
    else:
        answer(request_id, {})
