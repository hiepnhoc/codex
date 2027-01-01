"""The inventory system: an MCP server over stdio with two tools."""

import json
import sys

STOCK = {"HAN": {"KB-204": 3, "MS-110": 12, "HD-560": 0, "CB-031": 40}, "SGN": {"KB-204": 4, "MS-110": 9, "HD-560": 2, "CB-031": 15}, "DAD": {"KB-204": 1, "MS-110": 6, "HD-560": 1, "CB-031": 5}}

TOOLS = [
    {
        "name": "list_warehouses",
        "description": "The codes of the warehouses that hold stock.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "stock_level",
        "description": "Units of one SKU in one warehouse.",
        "inputSchema": {
            "type": "object",
            "properties": {"sku": {"type": "string"}, "warehouse": {"type": "string", "description": "a code from list_warehouses"}},
            "required": ["sku", "warehouse"],
        },
    },
]


def call(name, arguments):
    if name == "list_warehouses":
        return json.dumps(sorted(STOCK))
    if name == "stock_level":
        warehouse, sku = arguments.get("warehouse"), arguments.get("sku")
        if warehouse not in STOCK:
            raise ValueError(f"unknown warehouse {warehouse!r}; call list_warehouses for the codes")
        if sku not in STOCK[warehouse]:
            raise ValueError(f"unknown SKU {sku!r}")
        return str(STOCK[warehouse][sku])
    raise ValueError(f"unknown tool {name!r}")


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
        answer(request_id, {"protocolVersion": version, "capabilities": {"tools": {}}, "serverInfo": {"name": "inventory", "version": "1"}})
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
