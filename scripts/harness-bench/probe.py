#!/usr/bin/env python3
"""Ask an OpenAI-compatible endpoint which models it serves and which of them can call a tool.

    probe.py --base-url https://proxy.example --key-file ~/keys/proxy.token --provider nexus \
             --match '/models/' --home ~/bench-home --out models.txt

Every model gets one small `/v1/responses` request that asks for a tool call (a second try
when the first fails). `--out` receives the models that answered, one `provider:model` per
line, ready for `run.py --models @file`. `--home` builds a bench home for run.py: a copy of
the real `config.toml` and `AGENTS.md` plus a provider entry for this endpoint, with the key
copied into the home's own `provider-credentials/` (mode 600). The real home is only read.

The key is read from a file and is never printed.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import contextlib
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.request

TOOL = {
    "type": "function", "name": "read_file", "description": "Read a file",
    "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
}
PROMPT = "Use the read_file tool to read README.md."
NOT_CHAT = re.compile(r"embed|rerank|image|video|whisper|tts|speech", re.I)


def v1(base_url: str) -> str:
    base = base_url.rstrip("/")
    return base if base.endswith("/v1") else base + "/v1"


def request(url: str, key: str, body: dict | None, timeout: float) -> dict:
    data = None if body is None else json.dumps(body).encode()
    headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}
    with urllib.request.urlopen(urllib.request.Request(url, data, headers), timeout=timeout) as response:
        return json.load(response)


def list_models(base_url: str, key: str, timeout: float = 30) -> list[str]:
    return [m["id"] for m in request(v1(base_url) + "/models", key, None, timeout).get("data", [])]


def classify(output: list) -> str:
    """`tool` when the reply holds a call of read_file with README in its arguments, else `no-tool`."""
    for item in output or []:
        if item.get("type") == "function_call" and item.get("name") == "read_file" and "README" in (item.get("arguments") or ""):
            return "tool"
    return "no-tool"


def probe(base_url: str, key: str, model: str, timeout: float) -> dict:
    body = {"model": model, "input": [{"role": "user", "content": PROMPT}], "tools": [TOOL], "max_output_tokens": 400, "stream": False}
    started = time.time()
    try:
        reply = request(v1(base_url) + "/responses", key, body, timeout)
        result, detail = classify(reply.get("output")), ",".join(str(item.get("type")) for item in reply.get("output") or [])
    except urllib.error.HTTPError as error:
        result, detail = f"http-{error.code}", error.read()[:200].decode("utf-8", "replace")
    except Exception as error:  # timeouts, resets, bad JSON
        result, detail = "error", str(error)[:200]
    return {"model": model, "result": result, "seconds": round(time.time() - started, 1), "detail": detail}


def probe_twice(base_url: str, key: str, model: str, timeout: float) -> dict:
    first = probe(base_url, key, model, timeout)
    if first["result"] == "tool":
        return first
    second = probe(base_url, key, model, timeout)
    second["first_try"] = first["result"]
    return second


def provider_block(name: str, base_url: str, binary: str) -> str:
    return (
        f"\n[model_providers.{name}]\n"
        f'name = "{name}"\n'
        f'base_url = "{v1(base_url)}"\n'
        'wire_api = "responses"\n'
        "requires_openai_auth = false\n"
        "supports_websockets = false\n"
        f"[model_providers.{name}.auth]\n"
        f"command = {json.dumps(binary)}\n"
        f'args = ["provider-credential", "{name}"]\n'
    )


def write_private(path: str, text: str) -> None:
    """A file only its owner can read, from its first byte on."""
    with contextlib.suppress(FileNotFoundError):
        os.remove(path)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as f:
        f.write(text)


def make_home(home: str, real_home: str, name: str, base_url: str, key_file: str, binary: str) -> None:
    os.makedirs(os.path.join(home, "provider-credentials"), mode=0o700, exist_ok=True)
    config = os.path.join(home, "config.toml")
    text = ""
    if os.path.isfile(os.path.join(real_home, "config.toml")):
        with open(os.path.join(real_home, "config.toml"), encoding="utf-8") as f:
            text = f.read()
    if f"[model_providers.{name}]" not in text:
        text += provider_block(name, base_url, binary)
    # The real config can hold keys of its own (`http_headers`, an inline bearer).
    write_private(config, text)
    if os.path.isfile(os.path.join(real_home, "AGENTS.md")):
        shutil.copyfile(os.path.join(real_home, "AGENTS.md"), os.path.join(home, "AGENTS.md"))
    token = os.path.join(home, "provider-credentials", name + ".token")
    with open(key_file, encoding="utf-8") as f:
        write_private(token, f.read())


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base-url", required=True, help="the endpoint, with or without /v1")
    ap.add_argument("--key-file", required=True, help="a file that holds the API key and nothing else")
    ap.add_argument("--provider", required=True, help="the provider name to use in hcodex (letters, digits, - and _)")
    ap.add_argument("--match", help="regex: only model ids that match")
    ap.add_argument("--skip", help="regex: leave these model ids out")
    ap.add_argument("--only", help="file with one model id per line: probe exactly these (ids the endpoint does not list are reported)")
    ap.add_argument("--out", help="write the usable models here, one provider:model per line")
    ap.add_argument("--json", dest="json_out", help="write every probe result here as JSON")
    ap.add_argument("--home", help="build a bench home here for run.py (CODEX_HOME)")
    ap.add_argument("--timeout", type=float, default=90)
    ap.add_argument("--jobs", type=int, default=6)
    args = ap.parse_args()

    if not re.fullmatch(r"[A-Za-z0-9_-]+", args.provider):
        print("the provider name may only hold letters, digits, - and _", file=sys.stderr)
        return 2
    key_file = os.path.expanduser(args.key_file)
    with open(key_file, encoding="utf-8") as f:
        key = f.read().strip()
    served = list_models(args.base_url, key)
    wanted = served
    if args.only:
        with open(os.path.expanduser(args.only), encoding="utf-8") as f:
            asked = [line.strip() for line in f if line.strip() and not line.startswith("#")]
        for missing in [m for m in asked if m not in served]:
            print(f"not listed by the endpoint: {missing}")
        wanted = [m for m in asked if m in served]
    if args.match:
        wanted = [m for m in wanted if re.search(args.match, m)]
    if args.skip:
        wanted = [m for m in wanted if not re.search(args.skip, m)]
    not_chat = [m for m in wanted if NOT_CHAT.search(m)]
    wanted = [m for m in wanted if m not in not_chat]
    print(f"endpoint lists {len(served)} models; probing {len(wanted)}" + (f"; {len(not_chat)} left out as not chat models" if not_chat else ""))

    with concurrent.futures.ThreadPoolExecutor(max(1, args.jobs)) as pool:
        results = list(pool.map(lambda m: probe_twice(args.base_url, key, m, args.timeout), wanted))
    for row in sorted(results, key=lambda r: (r["result"] != "tool", r["model"])):
        print(f"{row['result']:<9} {row['seconds']:>6}s  {row['model']}" + ("" if row["result"] == "tool" else f"  {row['detail'][:120]}"))
    usable = [row["model"] for row in results if row["result"] == "tool"]
    print(f"usable: {len(usable)} of {len(wanted)}")

    if args.json_out:
        with open(os.path.expanduser(args.json_out), "w", encoding="utf-8") as f:
            json.dump({"served": served, "not_chat": not_chat, "results": results}, f, indent=1)
    if args.out:
        with open(os.path.expanduser(args.out), "w", encoding="utf-8") as f:
            f.write("".join(f"{args.provider}:{m}\n" for m in usable))
    if args.home:
        real_home = os.path.expanduser("~/.hcodex")
        binary = shutil.which("hcodex") or os.path.join(real_home, "bin", "hcodex")
        make_home(os.path.expanduser(args.home), real_home, args.provider, args.base_url, key_file, binary)
        print(f"bench home: {os.path.expanduser(args.home)} (run.py with CODEX_HOME set to it)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
