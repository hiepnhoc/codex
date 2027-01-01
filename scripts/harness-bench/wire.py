#!/usr/bin/env python3
"""A recording pass-through between a harness and its provider.

Every harness in the cross-harness bench talks to `http://127.0.0.1:<port>/a/<attempt>/...`
and this forwards the request to the real provider. What each harness spends is then counted
in one place, the wire, instead of trusting what each harness reports about itself: requests,
request size, tools offered, tokens in / cached / out, tool calls asked for, HTTP failures.

It speaks none of the protocols; it only reads them. Three shapes are understood, enough for
the harnesses compared: OpenAI Responses, OpenAI chat completions, Anthropic messages.

The real key never leaves this process: a harness is given a placeholder, and the
`Authorization` / `x-api-key` header it sends is replaced here. Headers are never recorded.
"""

from __future__ import annotations

import http.client
import json
import os
import re
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOP_BY_HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers", "transfer-encoding", "upgrade", "host", "content-length", "accept-encoding"}
KEY_HEADERS = {"authorization", "x-api-key"}
KEEP_BODY = 32 * 1024 * 1024


def text_len(value) -> int:
    """Characters of the text in a message content: a string, or a list of typed parts."""
    if isinstance(value, str):
        return len(value)
    if isinstance(value, list):
        return sum(text_len(part.get("text") or part.get("content") or "") for part in value if isinstance(part, dict))
    return 0


def read_request(body: bytes) -> dict:
    """What a model request carries, whichever of the three protocols it is written in."""
    try:
        data = json.loads(body)
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    items = data.get("input") if isinstance(data.get("input"), list) else data.get("messages") or []
    system = text_len(data.get("instructions")) + text_len(data.get("system"))
    for item in items:
        if isinstance(item, dict) and item.get("role") in ("system", "developer"):
            system += text_len(item.get("content"))
    tools = data.get("tools") or []
    return {
        "model": data.get("model"),
        "items": len(items),
        "tools": len(tools),
        "tool_names": sorted(str(t.get("name") or (t.get("function") or {}).get("name") or t.get("type")) for t in tools if isinstance(t, dict)),
        "tools_chars": len(json.dumps(tools, ensure_ascii=False)) if tools else 0,
        "system_chars": system,
    }


def events(body: bytes):
    """The JSON objects of a response: each `data:` line of a stream, or the one JSON body."""
    text = body.decode("utf-8", "replace")
    if "\ndata:" in "\n" + text[:4096] or text.lstrip().startswith(("event:", "data:")):
        for line in text.splitlines():
            if line.startswith("data:"):
                try:
                    obj = json.loads(line[5:].strip())
                except ValueError:
                    continue
                if isinstance(obj, dict):
                    yield obj
        return
    try:
        obj = json.loads(text)
    except ValueError:
        return
    if isinstance(obj, dict):
        yield obj


TEXT_KEPT = 4000  # characters of a reply's text a row keeps: its end, where the answer is


def read_response(body: bytes) -> dict:
    """Tokens, tool calls and the reply's text of one response. `input` always includes the cached part."""
    out = {"input": 0, "cached": 0, "cache_write": 0, "output": 0, "reasoning": 0, "tool_calls": 0, "called": [], "text": "", "usage_seen": False}
    calls: dict[str, str] = {}  # call id -> the tool's name ("" while a stream has not named it yet)
    said: list[str] = []  # the answer's text, in the pieces it came in

    def say(text) -> None:
        if isinstance(text, str) and text:
            said.append(text)

    def responses_usage(usage: dict) -> None:
        out["input"] = usage.get("input_tokens") or 0
        out["cached"] = (usage.get("input_tokens_details") or {}).get("cached_tokens") or 0
        out["output"] = usage.get("output_tokens") or 0
        out["reasoning"] = (usage.get("output_tokens_details") or {}).get("reasoning_tokens") or 0
        out["usage_seen"] = True

    def chat_usage(usage: dict) -> None:
        out["input"] = usage.get("prompt_tokens") or 0
        out["cached"] = (usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0
        out["output"] = usage.get("completion_tokens") or 0
        out["reasoning"] = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens") or 0
        out["usage_seen"] = True

    def output_item(item: dict) -> None:
        if item.get("type") in ("function_call", "custom_tool_call", "local_shell_call", "tool_use"):
            name = item.get("name") or ("local_shell" if item.get("type") == "local_shell_call" else "")
            calls[str(item.get("call_id") or item.get("id") or len(calls))] = str(name)

    for obj in events(body):
        kind = obj.get("type")
        # OpenAI Responses.
        if kind in ("response.completed", "response.incomplete") and isinstance(obj.get("response"), dict):
            if isinstance(obj["response"].get("usage"), dict):
                responses_usage(obj["response"]["usage"])
        elif kind == "response.output_item.done" and isinstance(obj.get("item"), dict):
            output_item(obj["item"])
        elif kind == "response.output_text.delta":
            say(obj.get("delta"))
        elif obj.get("object") == "response":
            if isinstance(obj.get("usage"), dict):
                responses_usage(obj["usage"])
            for item in obj.get("output") or []:
                if isinstance(item, dict):
                    output_item(item)
                    if item.get("type") == "message":
                        for part in item.get("content") or []:
                            if isinstance(part, dict) and part.get("type") == "output_text":
                                say(part.get("text"))
        # Anthropic messages. Its `input_tokens` leaves the cached part out.
        elif kind == "message_start" and isinstance((obj.get("message") or {}).get("usage"), dict):
            usage = obj["message"]["usage"]
            out["cached"] = usage.get("cache_read_input_tokens") or 0
            out["cache_write"] = usage.get("cache_creation_input_tokens") or 0
            out["input"] = (usage.get("input_tokens") or 0) + out["cached"] + out["cache_write"]
            out["output"] = usage.get("output_tokens") or out["output"]
            out["usage_seen"] = True
        elif kind == "message_delta" and isinstance(obj.get("usage"), dict):
            usage = obj["usage"]
            out["output"] = usage.get("output_tokens") or out["output"]
            # Some providers only know the input side once the message ends.
            if usage.get("input_tokens") or usage.get("cache_read_input_tokens"):
                out["cached"] = usage.get("cache_read_input_tokens") or 0
                out["cache_write"] = usage.get("cache_creation_input_tokens") or 0
                out["input"] = (usage.get("input_tokens") or 0) + out["cached"] + out["cache_write"]
                out["usage_seen"] = True
        elif kind == "content_block_start" and isinstance(obj.get("content_block"), dict):
            output_item(obj["content_block"])
        elif kind == "content_block_delta" and (obj.get("delta") or {}).get("type") == "text_delta":
            say(obj["delta"].get("text"))
        elif kind == "message" and isinstance(obj.get("usage"), dict):
            usage = obj["usage"]
            out["cached"] = usage.get("cache_read_input_tokens") or 0
            out["cache_write"] = usage.get("cache_creation_input_tokens") or 0
            out["input"] = (usage.get("input_tokens") or 0) + out["cached"] + out["cache_write"]
            out["output"] = usage.get("output_tokens") or 0
            out["usage_seen"] = True
            for item in obj.get("content") or []:
                if isinstance(item, dict):
                    output_item(item)
                    if item.get("type") == "text":
                        say(item.get("text"))
        # OpenAI chat completions.
        elif "choices" in obj:
            if isinstance(obj.get("usage"), dict):
                chat_usage(obj["usage"])
            for choice in obj.get("choices") or []:
                part = choice.get("delta") or choice.get("message") or {}
                say(part.get("content"))
                for call in part.get("tool_calls") or []:
                    if isinstance(call, dict) and call.get("id"):
                        calls[call["id"]] = str((call.get("function") or {}).get("name") or calls.get(call["id"], ""))
    out["tool_calls"] = len(calls)
    out["called"] = sorted(name for name in calls.values() if name)
    out["text"] = "".join(said)[-TEXT_KEPT:]
    return out


class Recorder:
    """The pass-through server and what it saw, per attempt."""

    def __init__(self, upstream: str, token: str, port: int = 0):
        parsed = urllib.parse.urlsplit(upstream)
        self.scheme, self.netloc = parsed.scheme, parsed.netloc
        self.prefix = parsed.path.rstrip("/")
        self.token = token
        self.rows: dict[str, list[tuple[int, dict]]] = {}  # with the number of the request
        self.lock = threading.Condition()
        self.open: dict[str, int] = {}  # requests still being answered, per attempt
        # Set to a folder to keep each attempt's first agent request (the one that offers
        # tools) for reading. Bodies only; they can hold local paths, so the folder stays local.
        self.dump_dir: str | None = None
        self.dumped: set[str] = set()
        self.dump_all = False  # every request and response, numbered, for reading one attempt
        self.sequence = 0  # requests so far, numbered as they arrive
        recorder = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args) -> None:
                pass

            def forward(self) -> None:
                recorder.handle(self)

            do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = forward

        self.server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def base(self, attempt: str) -> str:
        """The address a harness is pointed at; the provider's own path follows it."""
        return f"http://127.0.0.1:{self.port}/a/{attempt}"

    def close(self) -> None:
        self.server.shutdown()

    def take(self, attempt: str, wait: float = 10.0) -> list[dict]:
        """An attempt's rows, once, in the order the requests arrived. A harness has its answer a
        moment before the row is written, so requests still open are waited for, and a second
        request can be written down before the first."""
        with self.lock:
            self.lock.wait_for(lambda: not self.open.get(attempt), timeout=wait)
            return [row for _, row in sorted(self.rows.pop(attempt, []), key=lambda numbered: numbered[0])]

    def handle(self, h: BaseHTTPRequestHandler) -> None:
        m = re.match(r"/a/([^/]+)(/.*)?$", h.path)
        if not m:
            h.send_error(404)
            return
        attempt, rest = m.group(1), m.group(2) or "/"
        with self.lock:
            self.open[attempt] = self.open.get(attempt, 0) + 1
            self.sequence += 1
            number = self.sequence
        try:
            self.relay(h, attempt, rest, number)
        finally:
            with self.lock:
                self.open[attempt] -= 1
                self.lock.notify_all()

    def relay(self, h: BaseHTTPRequestHandler, attempt: str, rest: str, number: int) -> None:
        body = h.rfile.read(int(h.headers.get("Content-Length") or 0))
        headers = {k: v for k, v in h.headers.items() if k.lower() not in HOP_BY_HOP and k.lower() not in KEY_HEADERS}
        sent = {k.lower() for k in h.headers.keys()}
        if "x-api-key" in sent:
            headers["x-api-key"] = self.token
        if "authorization" in sent or "x-api-key" not in sent:
            headers["Authorization"] = f"Bearer {self.token}"
        headers["Accept-Encoding"] = "identity"
        row = {"path": rest.split("?")[0], "method": h.command, "request_bytes": len(body), "started": time.time()}
        if body and not h.headers.get("Content-Encoding"):
            row.update(read_request(body))
            if self.dump_dir and row.get("tools") and attempt not in self.dumped:
                self.dumped.add(attempt)
                row["dumped"] = True
                os.makedirs(self.dump_dir, exist_ok=True)
                with open(os.path.join(self.dump_dir, f"{attempt}.request.json"), "wb") as f:
                    f.write(body)
        connection = (http.client.HTTPSConnection if self.scheme == "https" else http.client.HTTPConnection)(self.netloc, timeout=900)
        kept = bytearray()
        try:
            connection.request(h.command, self.prefix + rest, body=body or None, headers=headers)
            response = connection.getresponse()
            row["status"] = response.status
            h.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() not in HOP_BY_HOP:
                    h.send_header(key, value)
            h.send_header("Transfer-Encoding", "chunked")
            h.send_header("Connection", "close")
            h.end_headers()
            while True:
                chunk = response.read1(65536)
                if not chunk:
                    break
                row.setdefault("first_byte_s", round(time.time() - row["started"], 3))
                if len(kept) < KEEP_BODY:
                    kept += chunk
                h.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                h.wfile.flush()
            h.wfile.write(b"0\r\n\r\n")
            h.wfile.flush()
        except (OSError, http.client.HTTPException) as error:
            # The harness went away (timeout, cancel) or the provider did: both are data.
            row["error"] = type(error).__name__
            if "status" not in row:
                try:
                    h.send_error(502)
                except OSError:
                    pass
        finally:
            connection.close()
            h.close_connection = True
        row["seconds"] = round(time.time() - row.pop("started"), 3)
        if self.dump_dir and self.dump_all:
            os.makedirs(self.dump_dir, exist_ok=True)
            for kind, data in (("request.json", body), ("response.txt", bytes(kept))):
                with open(os.path.join(self.dump_dir, f"{attempt}.{number:03d}.{kind}"), "wb") as f:
                    f.write(data)
        if row.pop("dumped", False):
            with open(os.path.join(self.dump_dir, f"{attempt}.response.txt"), "wb") as f:
                f.write(bytes(kept))
        row["response_bytes"] = len(kept)
        if row.get("status", 0) < 400:
            row.update(read_response(bytes(kept)))
        else:
            row["error_body"] = bytes(kept[:300]).decode("utf-8", "replace")
        with self.lock:
            self.rows.setdefault(attempt, []).append((number, row))


def last_reply(rows: list[dict]) -> str:
    """What the model said in the last request it answered: the turn's final answer, read on the
    wire. For a harness that printed none (opencode on Windows can exit before its last step is
    written out, while the answer did arrive)."""
    for row in reversed(rows):
        if row.get("method") == "POST" and "model" in row and row.get("status", 0) < 400 and "error" not in row:
            return str(row.get("text") or "")
    return ""


def tools_called(rows: list[dict]) -> dict[str, int]:
    """How often each tool was asked for, by the name the model used."""
    counts: dict[str, int] = {}
    for row in rows:
        for name in row.get("called") or []:
            counts[name] = counts.get(name, 0) + 1
    return dict(sorted(counts.items()))


def summarize(rows: list[dict]) -> dict:
    """One attempt's wire numbers. `first_*` is the fixed cost a harness pays on every request."""
    calls = [r for r in rows if r.get("method") == "POST" and "model" in r]
    served = [r for r in calls if r.get("status", 0) < 400 and "error" not in r]
    # A harness may ask side questions first (a session title); the agent's own request is
    # the first one that offers tools.
    agent = [r for r in calls if r.get("tools")]
    first = agent[0] if agent else (calls[0] if calls else {})
    total_in = sum(r.get("input", 0) for r in served)
    cached = sum(r.get("cached", 0) for r in served)
    return {
        "requests": len(calls),
        "side_requests": len(calls) - len(agent),
        "http_errors": sum(1 for r in calls if r.get("status", 0) >= 400 or "error" in r),
        "statuses": sorted({r.get("status", 0) for r in calls if r.get("status", 0) >= 400}),
        "models": sorted({str(r.get("model")) for r in calls}),
        "paths": sorted({r["path"] for r in calls}),
        "input_tokens": total_in,
        "cached_tokens": cached,
        "cache_write_tokens": sum(r.get("cache_write", 0) for r in served),
        "output_tokens": sum(r.get("output", 0) for r in served),
        "reasoning_tokens": sum(r.get("reasoning", 0) for r in served),
        "usage_reported": sum(1 for r in served if r.get("usage_seen")),
        "peak_input_tokens": max((r.get("input", 0) for r in served), default=0),
        "wire_tool_calls": sum(r.get("tool_calls", 0) for r in served),
        "tools_called": tools_called(served),
        "first_request_bytes": first.get("request_bytes", 0),
        "first_tools": first.get("tools", 0),
        "first_tools_chars": first.get("tools_chars", 0),
        "first_system_chars": first.get("system_chars", 0),
        "first_tool_names": first.get("tool_names", []),
        "request_bytes_total": sum(r.get("request_bytes", 0) for r in calls),
        "model_seconds": round(sum(r.get("seconds", 0) for r in calls), 1),
    }
