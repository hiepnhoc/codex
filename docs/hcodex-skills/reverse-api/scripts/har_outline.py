#!/usr/bin/env python3
"""Reduce a HAR capture to its structure, so a model can read the API without the secrets.

A HAR holds everything the browser sent and received: cookies, bearer tokens, the user's own
data. This prints what a client author needs and nothing else: methods, path templates,
parameter / header / cookie / field NAMES, value TYPES, status codes, and hints about auth
and pagination. No value from the capture is printed.

    python har_outline.py capture.har --origin https://api.example.com > outline.json

Exit codes: 0 outline written, 2 the file is not a readable HAR, 3 a credential from the
capture would have appeared in the outline (nothing is printed then).
Standard library only.
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import sys
from urllib.parse import parse_qsl, unquote, urlsplit

# Requests that are the page itself, not its API.
STATIC_TYPES = {"document", "stylesheet", "image", "font", "script", "media", "manifest", "ping", "preflight"}
STATIC_MIME = ("image/", "font/", "video/", "audio/", "text/css", "text/html", "javascript", "application/wasm")
STATIC_EXT = re.compile(r"\.(?:js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|mp4|webm|mp3|wasm)$", re.I)

# Headers every browser sends; they say nothing about the API.
BORING_HEADERS = {
    "accept", "accept-encoding", "accept-language", "cache-control", "connection", "content-length",
    "content-type", "dnt", "host", "origin", "pragma", "priority", "referer", "te",
    "upgrade-insecure-requests", "user-agent",
}
AUTH_HEADER = re.compile(r"(?:^authorization$|api[-_]?key|auth[-_]?token|access[-_]?token|^x-auth)", re.I)
CSRF_HEADER = re.compile(r"(?:csrf|xsrf)", re.I)
KEY_PARAM = re.compile(r"^(?:key|api[-_]?key|apikey|token|access[-_]?token|auth|signature|sig)$", re.I)
LOGIN_PATH = re.compile(r"(?:login|log-in|signin|sign-in|oauth|/token|/auth|/session)", re.I)
PAGE_PARAMS = {
    "page", "p", "offset", "limit", "cursor", "after", "before", "start", "per_page", "perpage", "page_size",
    "pagesize", "size", "skip", "take", "next", "since", "until", "page_token", "pagetoken", "from", "count",
}
PAGE_FIELDS = {
    "next", "next_cursor", "nextcursor", "next_page", "nextpage", "next_page_token", "nextpagetoken", "has_more",
    "hasmore", "hasnextpage", "endcursor", "total", "total_count", "totalcount", "total_pages", "totalpages",
    "cursor", "paging", "pagination", "pageinfo", "links",
}

UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
HEX = re.compile(r"^[0-9a-f]{16,}$", re.I)
JWT = re.compile(r"^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$")
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PHONE = re.compile(r"^\+?\d[\d ().-]{6,}$")
OPAQUE = re.compile(r"^(?=.*\d)[A-Za-z0-9_\-=+.~%]{20,}$")
MAX_DEPTH = 8
MAX_ITEMS = 20
# This many different values in one place of otherwise equal paths make that place a variable.
VARIES = 3


class NotAHar(Exception):
    pass


def kind_of(text: str) -> str:
    """The class of a string, never the string."""
    if text == "":
        return "string:empty"
    if UUID.match(text):
        return "string:uuid"
    if JWT.match(text):
        return "string:jwt"
    if DATE.match(text):
        return "string:date"
    if EMAIL.match(text):
        return "string:email"
    if re.match(r"^https?://", text):
        return "string:url"
    if re.match(r"^-?\d+$", text):
        return "string:digits"
    return "string"


def scalar_type(text: str) -> str:
    """The type a query or form value reads as."""
    if re.match(r"^-?\d+$", text):
        return "integer"
    if re.match(r"^-?\d+\.\d+$", text):
        return "number"
    if text.lower() in ("true", "false"):
        return "boolean"
    return kind_of(text)


def looks_generated(key: str) -> bool:
    """A key (or a path segment) that is data, not a name somebody chose for a field."""
    return bool(
        re.match(r"^\d+$", key) or UUID.match(key) or HEX.match(key) or OPAQUE.match(key) or JWT.match(key)
        or EMAIL.match(key) or DATE.match(key) or PHONE.match(key) or re.match(r"^https?://", key)
    )


def shape(value, depth: int = 0):
    """The structure of a JSON value: field names and types."""
    if depth >= MAX_DEPTH:
        return "…"
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number"
    if isinstance(value, str):
        return kind_of(value)
    if isinstance(value, list):
        merged = None
        for item in value[:MAX_ITEMS]:
            merged = merge(merged, shape(item, depth + 1))
        return [] if merged is None else [merged]
    if isinstance(value, dict):
        keys = list(value)
        # An object used as a map (ids as keys) has no fields to name, and its keys are data.
        as_map = len(keys) > 40
        out, merged, mapped = {}, None, 0
        for k in keys:
            if as_map or looks_generated(k):
                if mapped < MAX_ITEMS:
                    merged = merge(merged, shape(value[k], depth + 1))
                mapped += 1
            else:
                out[k] = shape(value[k], depth + 1)
        if mapped:
            out["{key}"] = merged
        return out
    return "unknown"


def merge(a, b):
    """One shape that covers both. A field one side lacks is marked `name?`."""
    if a is None:
        return b
    if b is None:
        return a
    if isinstance(a, dict) and isinstance(b, dict):
        out = {}
        plain = lambda k: k[:-1] if k.endswith("?") else k  # noqa: E731
        names = list(dict.fromkeys([plain(k) for k in a] + [plain(k) for k in b]))
        for name in names:
            in_a = a.get(name, a.get(name + "?"))
            in_b = b.get(name, b.get(name + "?"))
            optional = name not in a or name not in b
            out[name + "?" if optional else name] = merge(in_a, in_b)
        return out
    if isinstance(a, list) and isinstance(b, list):
        if not a:
            return b
        if not b:
            return a
        return [merge(a[0], b[0])]
    if isinstance(a, str) and isinstance(b, str):
        seen = list(dict.fromkeys(a.split("|") + b.split("|")))
        return "|".join(seen)
    return "mixed"


def key_paths(shape_, prefix: str = "", depth: int = 0) -> set:
    """The field names of a shape, as paths, four levels deep."""
    if isinstance(shape_, list):
        return key_paths(shape_[0], prefix + "[]", depth) if shape_ else {prefix + "[]"}
    if isinstance(shape_, dict) and depth < 4:
        out = set()
        for key, value in shape_.items():
            out |= key_paths(value, f"{prefix}.{key.rstrip('?')}", depth + 1)
        return out or {prefix + "{}"}
    return {prefix}


def alike(a: set, b: set) -> bool:
    return len(a & b) >= 0.8 * len(a | b)


def template_segment(segment: str) -> str:
    # `some.user%40mail.test` is an address too.
    return "{id}" if looks_generated(segment) or looks_generated(unquote(segment)) else segment


def header_map(headers) -> dict:
    out = {}
    for h in headers or []:
        name = str(h.get("name", "")).lstrip(":").lower()
        if name:
            out.setdefault(name, str(h.get("value", "")))
    return out


def body_text(content: dict) -> str | None:
    text = content.get("text")
    if text is None:
        return None
    if content.get("encoding") == "base64":
        try:
            return base64.b64decode(text).decode("utf-8", "replace")
        except Exception:
            return None
    return text


def parse_json(text: str | None):
    if not text:
        return None
    stripped = text.lstrip()
    if not stripped or stripped[0] not in "{[":
        return None
    try:
        return json.loads(stripped)
    except ValueError:
        return None


def fields_named(shape_, names: set, depth: int = 0) -> list:
    """Pagination-like field names in the top two levels of a body."""
    found = []
    if isinstance(shape_, list) and shape_:
        shape_ = shape_[0]
    if isinstance(shape_, dict) and depth < 2:
        for key, value in shape_.items():
            name = key.rstrip("?")
            if name.lower() in names:
                found.append(name)
            found += fields_named(value, names, depth + 1)
    return found


def is_credential(text: str) -> bool:
    """A value that reads as a token or a session id. A sort order or a language code does not,
    and such a value may well be spelled like a field name."""
    return len(text) >= 16 and bool(JWT.match(text) or OPAQUE.match(text) or UUID.match(text) or HEX.match(text))


def tokens_in(value, out: set):
    """Strings in a body that read as credentials."""
    if isinstance(value, str):
        if is_credential(value):
            out.add(value)
    elif isinstance(value, list):
        for item in value:
            tokens_in(item, out)
    elif isinstance(value, dict):
        for item in value.values():
            tokens_in(item, out)


def outline(har: dict, origins: list, keep_static: bool, hide: list) -> tuple:
    try:
        entries = har["log"]["entries"]
    except (KeyError, TypeError):
        raise NotAHar("no log.entries: this is not a HAR file")
    if not isinstance(entries, list):
        raise NotAHar("log.entries is not a list")

    wanted = {o.rstrip("/").lower() for o in origins}
    skipped = {"static": 0, "other_origin": 0, "unreadable": 0}
    secrets: set = set()
    auth_kinds: set = set()
    auth_headers: set = set()
    cookie_names: set = set()
    login_like: set = set()
    rows = []
    no_body = 0

    for entry in entries:
        try:
            request, response = entry["request"], entry.get("response") or {}
            url = urlsplit(request["url"])
            method = str(request.get("method", "GET")).upper()
        except (KeyError, TypeError, ValueError):
            skipped["unreadable"] += 1
            continue
        if url.scheme not in ("http", "https"):
            skipped["static"] += 1
            continue
        # `https://user:password@host`: the address is the host, the rest is a credential.
        userinfo, _, host = url.netloc.rpartition("@")
        origin = f"{url.scheme}://{host}".lower()
        content = response.get("content") or {}
        mime = str(content.get("mimeType") or "").split(";")[0].strip().lower()
        if not keep_static and (
            str(entry.get("_resourceType", "")).lower() in STATIC_TYPES
            or any(mime.startswith(m) or m in mime for m in STATIC_MIME)
            or STATIC_EXT.search(url.path)
            or method == "OPTIONS"
        ):
            skipped["static"] += 1
            continue
        if wanted and origin not in wanted:
            skipped["other_origin"] += 1
            continue

        if userinfo:
            auth_kinds.add("basic")
            secrets.update(part for part in (userinfo, unquote(userinfo.partition(":")[2])) if len(part) >= 8)
        headers = header_map(request.get("headers"))
        for name, value in headers.items():
            if name == "cookie":
                auth_kinds.add("cookie")
                for piece in value.split(";"):
                    cname, _, cvalue = piece.strip().partition("=")
                    if cname:
                        cookie_names.add(cname)
                    if is_credential(cvalue):
                        secrets.add(cvalue)
            elif name == "authorization":
                scheme, _, rest = value.partition(" ")
                auth_kinds.add(scheme.lower() if scheme.isalpha() and rest else "authorization")
                auth_headers.add(name)
                for part in (value, rest):
                    if len(part) >= 8:
                        secrets.add(part)
            elif CSRF_HEADER.search(name):
                auth_kinds.add("csrf-header")
                auth_headers.add(name)
                if len(value) >= 8:
                    secrets.add(value)
            elif AUTH_HEADER.search(name):
                auth_kinds.add("api-key-header")
                auth_headers.add(name)
                if len(value) >= 8:
                    secrets.add(value)
        if request.get("cookies"):
            auth_kinds.add("cookie")
        for cookie in (request.get("cookies") or []) + (response.get("cookies") or []):
            if cookie.get("name"):
                cookie_names.add(str(cookie["name"]))
            if is_credential(str(cookie.get("value", ""))):
                secrets.add(str(cookie["value"]))

        query = {}
        for name, value in parse_qsl(url.query, keep_blank_values=True):
            query[name] = merge(query.get(name), scalar_type(value))
            if KEY_PARAM.match(name):
                auth_kinds.add("api-key-query")
            if is_credential(value) or (KEY_PARAM.match(name) and len(value) >= 8):
                secrets.add(value)

        post = request.get("postData") or {}
        req_mime = str(post.get("mimeType") or headers.get("content-type") or "").split(";")[0].strip().lower()
        req_json = parse_json(post.get("text"))
        req_shape = None
        operation = None
        if req_json is not None:
            tokens_in(req_json, secrets)
            if isinstance(req_json, dict) and isinstance(req_json.get("query"), str) and (
                "operationName" in req_json or "variables" in req_json
            ):
                # GraphQL: one URL, many operations. The query text is long and not needed here.
                name = req_json.get("operationName")
                operation = name if isinstance(name, str) and name else "(anonymous)"
                req_shape = {"variables": shape(req_json.get("variables"))}
            else:
                req_shape = shape(req_json)
        elif post.get("params") or (post.get("text") and "x-www-form-urlencoded" in req_mime):
            pairs = [(p.get("name", ""), str(p.get("value", ""))) for p in post.get("params") or []]
            pairs = pairs or parse_qsl(post.get("text") or "", keep_blank_values=True)
            req_shape = {}
            for name, value in pairs:
                req_shape[name] = merge(req_shape.get(name), scalar_type(value))
                if is_credential(value) or (re.search(r"pass|secret|token", name, re.I) and len(value) >= 8):
                    secrets.add(value)

        res_json = parse_json(body_text(content))
        if res_json is not None:
            tokens_in(res_json, secrets)
        elif "json" in mime and content.get("text") is None:
            no_body += 1
        res_shape = None if res_json is None else shape(res_json)

        segments = [template_segment(s) for s in url.path.split("/")]
        for text in hide:
            segments = ["{hidden}" if text and text.lower() in unquote(s).lower() else s for s in segments]
        if method == "POST" and LOGIN_PATH.search(url.path):
            login_like.add((method, "/".join(segments)))

        pagination = [f"query:{n}" for n in query if n.lower() in PAGE_PARAMS]
        pagination += [f"body:{n}" for n in fields_named(res_shape, PAGE_FIELDS)]
        link = header_map(response.get("headers")).get("link", "")
        if 'rel="next"' in link or "rel=next" in link:
            pagination.append("header:link rel=next")

        rows.append({
            "method": method, "origin": origin, "segments": segments, "operation": operation,
            "status": str(response.get("status", 0)), "query": query,
            "headers": sorted(n for n in headers if n not in BORING_HEADERS and n != "cookie" and not n.startswith("sec-")),
            "req_mime": req_mime, "req_shape": req_shape, "res_mime": mime, "res_shape": res_shape,
            "pagination": pagination,
        })

    # A place that takes several values across otherwise equal paths is a variable, whatever it
    # looks like: slugs and user names are not recognisable one at a time. Three sibling
    # endpoints (/api/users, /api/jobs, /api/teams) are not that: their answers differ, so the
    # values must also come with answers of one shape.
    groups: dict = {}
    for row in rows:
        groups.setdefault((row["method"], row["origin"], len(row["segments"])), []).append(row)
    for group in groups.values():
        for i in range(len(group[0]["segments"])):
            by_rest: dict = {}
            for row in group:
                if row["res_shape"] is None or row["segments"][i].startswith("{"):
                    continue
                rest = tuple(s for j, s in enumerate(row["segments"]) if j != i)
                by_rest.setdefault(rest, []).append(row)
            for same_rest in by_rest.values():
                clusters: list = []
                for row in same_rest:
                    paths = key_paths(row["res_shape"])
                    for cluster in clusters:
                        if alike(cluster["paths"], paths):
                            cluster["rows"].append(row)
                            break
                    else:
                        clusters.append({"paths": paths, "rows": [row]})
                for cluster in clusters:
                    if len({row["segments"][i] for row in cluster["rows"]}) >= VARIES:
                        for row in cluster["rows"]:
                            row["segments"][i] = "{var}"

    merged: dict = {}
    for row in rows:
        key = (row["method"], row["origin"], "/".join(row["segments"]), row["operation"])
        e = merged.setdefault(key, {
            "method": row["method"], "origin": row["origin"], "path": "/".join(row["segments"]) or "/",
            "seen": 0, "status": {}, "query": {}, "headers": set(), "pagination": [],
            "request": None, "response": None, "req_mime": "", "res_mime": "",
        })
        if row["operation"]:
            e["graphql_operation"] = row["operation"]
        e["seen"] += 1
        e["status"][row["status"]] = e["status"].get(row["status"], 0) + 1
        for name, kind in row["query"].items():
            e["query"][name] = merge(e["query"].get(name), kind)
        e["headers"].update(row["headers"])
        e["request"] = merge(e["request"], row["req_shape"])
        e["response"] = merge(e["response"], row["res_shape"])
        e["req_mime"] = e["req_mime"] or row["req_mime"]
        e["res_mime"] = e["res_mime"] or row["res_mime"]
        e["pagination"] = list(dict.fromkeys(e["pagination"] + row["pagination"]))

    endpoints = []
    for e in sorted(merged.values(), key=lambda e: (e["origin"], e["path"], e["method"], e.get("graphql_operation", ""))):
        item = {"method": e["method"], "origin": e["origin"], "path": e["path"]}
        if "graphql_operation" in e:
            item["graphql_operation"] = e["graphql_operation"]
        item["seen"] = e["seen"]
        item["status"] = dict(sorted(e["status"].items()))
        if e["query"]:
            item["query"] = e["query"]
        if e["headers"]:
            item["request_headers"] = sorted(e["headers"])
        if e["request"] is not None:
            item["request"] = {"content_type": e["req_mime"], "body": e["request"]}
        if e["response"] is not None or e["res_mime"]:
            item["response"] = {"content_type": e["res_mime"], "body": e["response"]}
        if e["pagination"]:
            item["pagination"] = e["pagination"]
        endpoints.append(item)

    notes = [
        "Names and types only: no value of the capture is in this file.",
        "A path segment seen with fewer than %d values is kept as written. Read the paths for a user "
        "name or a slug before sharing this file, and hide one with --hide." % VARIES,
    ]
    if no_body:
        notes.append("%d JSON responses had no body in the capture: export the HAR with content." % no_body)
    if not endpoints:
        notes.append("No API request was kept. Check --origin, or pass --all to keep pages and scripts.")
    result = {
        "source": {"entries": len(entries), "kept": len(rows), "skipped": skipped},
        "origins": sorted({e["origin"] for e in endpoints}),
        "auth": {
            "kinds": sorted(auth_kinds),
            "header_names": sorted(auth_headers),
            "cookie_names": sorted(cookie_names),
            "login_like": [f"{m} {p}" for m, p in sorted(login_like)],
        },
        "endpoints": endpoints,
        "notes": notes,
    }
    return result, secrets


def main(argv: list | None = None) -> int:
    parser = argparse.ArgumentParser(description="Reduce a HAR capture to its structure: names and types, no values.")
    parser.add_argument("har", help="the capture (.har)")
    parser.add_argument("--origin", action="append", default=[], metavar="URL",
                        help="keep only this origin, e.g. https://api.example.com (repeatable)")
    parser.add_argument("--all", action="store_true", help="keep pages, scripts and images too")
    parser.add_argument("--hide", action="append", default=[], metavar="TEXT",
                        help="replace a path segment containing this text with {hidden} (repeatable)")
    parser.add_argument("--indent", type=int, default=2)
    args = parser.parse_args(argv)

    try:
        with open(args.har, encoding="utf-8-sig") as f:
            har = json.load(f)
        result, secrets = outline(har, args.origin, args.all, args.hide)
    except (OSError, ValueError, NotAHar) as e:
        print(f"har_outline: {args.har}: {e}", file=sys.stderr)
        return 2

    text = json.dumps(result, indent=args.indent, ensure_ascii=False)
    # Last check before anything is printed: a credential must not have come through as a
    # field name or a path segment.
    leaked = sum(1 for s in secrets if s in text)
    if leaked:
        print(
            f"har_outline: {leaked} credential value(s) from the capture would appear in the outline "
            "(as a field name or a path segment). Nothing was written. Hide the segment with --hide, "
            "or narrow the capture with --origin.",
            file=sys.stderr,
        )
        return 3
    sys.stdout.buffer.write((text + "\n").encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
