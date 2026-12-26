"""SS: the scripts shipped inside skills (docs/hcodex-skills/*/scripts), without a model.

`reverse-api/scripts/har_outline.py` reduces a browser capture (HAR) to names and types so a
model can read an API without the cookies, tokens and personal data the capture holds. The
tests build a capture in memory with marked values in every place a value can sit, run the
script the way the skill runs it (as a program), and look for those values in what it prints.
`review-code/scripts/score.py` adds up the scores of a review.

No hcodex binary, no provider, no network.
"""

from __future__ import annotations

import base64
import glob
import json
import os
import subprocess
import sys
import tempfile
import unittest

from harness_lib import REPO, test_root_dir

SKILLS = os.path.join(REPO, "docs", "hcodex-skills")
OUTLINE = os.path.join(SKILLS, "reverse-api", "scripts", "har_outline.py")
SCORE = os.path.join(SKILLS, "review-code", "scripts", "score.py")
API = "https://api.shop.test"

# Values planted in the capture. None of them may reach the outline.
BEARER = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiIsIm5hbWUiOiJTb21lIFVzZXIifQ.c2lnbmF0dXJlLXBsYW50ZWQ"
SESSION = "s3ss10n-c00k1e-9f8e7d6c5b4a"
CSRF = "csrf-7c1d2e3f4a5b6c7d"
API_KEY = "k3y-1234567890abcdef"
REFRESH = "r3fresh-0a1b2c3d4e5f6a7b8c9d"
PLANTED = [
    BEARER, SESSION, CSRF, API_KEY, REFRESH, "some.user@mail.test", "Some User", "12 Quiet Street",
    "hunter2-password", "Blue kettle", "4242424242424242", "searched words here",
]


def header(name: str, value: str) -> dict:
    return {"name": name, "value": value}


def entry(method: str, url: str, *, status: int = 200, body=None, request=None, headers=(), mime="application/json",
          kind="fetch", response_headers=(), encoding=None, form=None, cookies=()) -> dict:
    req = {
        "method": method, "url": url,
        "headers": [header("User-Agent", "browser"), header("Accept", "*/*"), *headers],
        "cookies": list(cookies),
    }
    if request is not None:
        req["postData"] = {"mimeType": "application/json", "text": json.dumps(request)}
    if form is not None:
        req["postData"] = {"mimeType": "application/x-www-form-urlencoded", "params": [{"name": k, "value": v} for k, v in form]}
    content = {"mimeType": mime}
    if body is not None:
        text = body if isinstance(body, str) else json.dumps(body)
        if encoding == "base64":
            content.update(text=base64.b64encode(text.encode()).decode(), encoding="base64")
        else:
            content["text"] = text
    return {"_resourceType": kind, "request": req, "response": {"status": status, "headers": list(response_headers), "cookies": [], "content": content}}


AUTH = (
    header("Authorization", "Bearer " + BEARER),
    header("Cookie", f"sid={SESSION}; lang=en-US; theme=dark"),
    header("X-CSRF-Token", CSRF),
)


def product(n: int, **more) -> dict:
    return {"id": n, "title": "Blue kettle", "price": 19.5, "in_stock": True, "added": "2026-12-01T08:00:00Z", **more}


def capture() -> dict:
    """A small shop: a product list with pages, one product, an account, a login, an order."""
    entries = [
        entry("GET", "https://www.shop.test/", mime="text/html", kind="document", body="<html>Some User</html>"),
        entry("GET", "https://www.shop.test/app.js", mime="application/javascript", kind="script", body="var a=1"),
        entry("GET", "https://cdn.other.test/pixel?u=some.user@mail.test", mime="application/json", body={"ok": True}),
        entry("POST", f"{API}/auth/login", form=[("email", "some.user@mail.test"), ("password", "hunter2-password")],
              body={"access_token": BEARER, "refresh_token": REFRESH, "expires_in": 3600}),
        entry("GET", f"{API}/v2/products?page=1&per_page=20&q=searched+words+here&sort=added", headers=AUTH,
              body={"items": [product(1), product(2, tags=["a"])], "next_cursor": "abc", "total": 41},
              response_headers=[header("Link", f'<{API}/v2/products?page=2>; rel="next"')]),
        entry("GET", f"{API}/v2/products?page=2&per_page=20", headers=AUTH,
              body={"items": [product(3)], "next_cursor": None, "total": 41}),
        entry("GET", f"{API}/v2/products/1001", headers=AUTH, body=product(1001, description="Blue kettle")),
        entry("GET", f"{API}/v2/products/1002", headers=AUTH, body=product(1002), encoding="base64"),
        entry("GET", f"{API}/v2/products/999999", headers=AUTH, status=404, body={"error": "not found"}),
        entry("GET", f"{API}/v2/account?api_key={API_KEY}", headers=AUTH,
              body={"name": "Some User", "email": "some.user@mail.test", "address": {"line1": "12 Quiet Street"},
                    "card": "4242424242424242", "orders": {"881": {"total": 19.5}, "882": {"total": 5}}}),
        entry("POST", f"{API}/v2/orders", headers=AUTH, status=201,
              request={"product_id": 1001, "quantity": 2, "ship_to": {"name": "Some User", "line1": "12 Quiet Street"}},
              body={"id": "0b6f1c1e-7a52-4d0e-9b1a-3c2d4e5f6a7b", "status": "created"}),
    ]
    return {"log": {"version": "1.2", "entries": entries}}


class Outline(unittest.TestCase):
    def run_outline(self, har, *args: str):
        """Runs the script on `har` (a dict, or raw text) and returns the finished process."""
        folder = tempfile.mkdtemp(prefix="har-", dir=test_root_dir())
        path = os.path.join(folder, "capture.har")
        with open(path, "w", encoding="utf-8") as f:
            f.write(har if isinstance(har, str) else json.dumps(har))
        return subprocess.run([sys.executable, OUTLINE, path, *args], capture_output=True, timeout=60)

    def outline(self, har=None, *args: str) -> dict:
        done = self.run_outline(capture() if har is None else har, *args)
        self.assertEqual(done.returncode, 0, done.stderr.decode("utf-8", "replace"))
        return json.loads(done.stdout.decode("utf-8"))

    def endpoint(self, outline: dict, method: str, path: str, operation: str | None = None) -> dict:
        found = [e for e in outline["endpoints"] if (e["method"], e["path"], e.get("graphql_operation")) == (method, path, operation)]
        self.assertEqual(len(found), 1, [(e["method"], e["path"]) for e in outline["endpoints"]])
        return found[0]

    def test_SS01_endpoints_are_listed_once_with_ids_as_placeholders(self):
        """Requests that differ only by an id are one endpoint, with how often and with which status it was seen."""
        out = self.outline(None, "--origin", API)
        self.assertEqual(
            [(e["method"], e["path"]) for e in out["endpoints"]],
            [("POST", "/auth/login"), ("GET", "/v2/account"), ("POST", "/v2/orders"), ("GET", "/v2/products"), ("GET", "/v2/products/{id}")],
        )
        one = self.endpoint(out, "GET", "/v2/products/{id}")
        self.assertEqual((one["seen"], one["status"]), (3, {"200": 2, "404": 1}))
        self.assertEqual(out["origins"], [API])

    def test_SS02_no_value_of_the_capture_is_printed(self):
        """Tokens, cookies, a password, a card number, a name, an address, a search: none is in the outline."""
        for args in ([], ["--all"], ["--origin", API]):
            with self.subTest(args=args):
                done = self.run_outline(capture(), *args)
                self.assertEqual(done.returncode, 0, done.stderr)
                text = done.stdout.decode("utf-8")
                for value in PLANTED:
                    self.assertNotIn(value, text)
                    self.assertNotIn(value.replace(" ", "+"), text)

    def test_SS03_how_the_site_authenticates_is_named_not_shown(self):
        out = self.outline(None, "--origin", API)
        auth = out["auth"]
        self.assertEqual(auth["kinds"], ["api-key-query", "bearer", "cookie", "csrf-header"])
        self.assertEqual(auth["header_names"], ["authorization", "x-csrf-token"])
        self.assertEqual(auth["cookie_names"], ["lang", "sid", "theme"])
        self.assertEqual(auth["login_like"], ["POST /auth/login"])
        self.assertEqual(self.endpoint(out, "GET", "/v2/account")["request_headers"], ["authorization", "x-csrf-token"])

    def test_SS04_bodies_become_field_names_and_types(self):
        """Samples of one endpoint are merged; a field some lack is marked; a map keyed by ids names no id."""
        out = self.outline(None, "--origin", API)
        items = self.endpoint(out, "GET", "/v2/products")["response"]["body"]
        self.assertEqual(items, {
            "items": [{"id": "integer", "title": "string", "price": "number", "in_stock": "boolean", "added": "string:date", "tags?": ["string"]}],
            "next_cursor": "string|null",
            "total": "integer",
        })
        # Two products and a 404: the fields of each are optional in the merged shape. One body was base64.
        one = self.endpoint(out, "GET", "/v2/products/{id}")["response"]["body"]
        self.assertEqual(one["description?"], "string")
        self.assertEqual(one["error?"], "string")
        account = self.endpoint(out, "GET", "/v2/account")["response"]["body"]
        self.assertEqual(account["orders"], {"{key}": {"total": "number|integer"}})
        self.assertEqual(account["email"], "string:email")
        self.assertEqual(account["card"], "string:digits")
        order = self.endpoint(out, "POST", "/v2/orders")
        self.assertEqual(order["request"]["body"], {"product_id": "integer", "quantity": "integer", "ship_to": {"name": "string", "line1": "string"}})
        self.assertEqual(order["response"]["body"], {"id": "string:uuid", "status": "string"})
        login = self.endpoint(out, "POST", "/auth/login")
        self.assertEqual(login["request"]["body"], {"email": "string:email", "password": "string"})
        self.assertEqual(login["response"]["body"]["access_token"], "string:jwt")

    def test_SS05_query_parameters_and_paging_are_named(self):
        products = self.endpoint(self.outline(None, "--origin", API), "GET", "/v2/products")
        self.assertEqual(products["query"], {"page": "integer", "per_page": "integer", "q": "string", "sort": "string"})
        self.assertEqual(products["pagination"], ["query:page", "query:per_page", "body:next_cursor", "body:total", "header:link rel=next"])

    def test_SS06_pages_scripts_and_other_origins_are_left_out(self):
        """Without --origin every API-like request stays; with it only that origin; --all keeps the page too."""
        default = self.outline()
        self.assertEqual(default["source"], {"entries": 11, "kept": 9, "skipped": {"static": 2, "other_origin": 0, "unreadable": 0}})
        self.assertEqual(default["origins"], [API, "https://cdn.other.test"])
        scoped = self.outline(None, "--origin", API + "/")
        self.assertEqual(scoped["source"]["skipped"], {"static": 2, "other_origin": 1, "unreadable": 0})
        self.assertEqual(scoped["origins"], [API])
        everything = self.outline(None, "--all")
        self.assertEqual(everything["source"]["kept"], 11)
        self.assertIn(("GET", "/app.js"), [(e["method"], e["path"]) for e in everything["endpoints"]])

    def test_SS07_a_name_in_a_path_becomes_a_variable_or_can_be_hidden(self):
        """Three users with one shape of answer are one endpoint; three sibling endpoints stay three; --hide covers one seen once."""
        profile = lambda name: entry("GET", f"{API}/users/{name}/profile", body={"handle": name, "bio": "x", "joined": "2026-01-02"})  # noqa: E731
        har = {"log": {"entries": [
            profile("alice"), profile("bob"), profile("carol"),
            entry("GET", f"{API}/api/users", body=[{"id": 1, "handle": "x"}]),
            entry("GET", f"{API}/api/jobs", body=[{"id": 1, "title": "x", "town": "y"}]),
            entry("GET", f"{API}/api/teams", body=[{"id": 1, "members": [1]}]),
            entry("GET", f"{API}/home/dave-private/settings", body={"theme": "dark"}),
        ]}}
        paths = [e["path"] for e in self.outline(har)["endpoints"]]
        self.assertEqual(paths, ["/api/jobs", "/api/teams", "/api/users", "/home/dave-private/settings", "/users/{var}/profile"])
        hidden = self.run_outline(har, "--hide", "dave").stdout.decode("utf-8")
        self.assertIn("/home/{hidden}/settings", hidden)
        self.assertNotIn("dave", hidden)
        for name in ("alice", "bob", "carol"):
            self.assertNotIn(name, hidden)

    def test_SS08_graphql_operations_are_told_apart(self):
        """One URL, one endpoint per operation: its name and the shape of its variables, not the query text."""
        gql = lambda name, variables: entry("POST", f"{API}/graphql", request={"operationName": name, "query": "query Q { secretField }", "variables": variables}, body={"data": {name: {"id": 1}}})  # noqa: E731
        out = self.outline({"log": {"entries": [gql("Jobs", {"first": 20, "after": None}), gql("Jobs", {"first": 20, "after": "c1"}), gql("Job", {"id": "7"})]}})
        jobs = self.endpoint(out, "POST", "/graphql", "Jobs")
        self.assertEqual(jobs["seen"], 2)
        self.assertEqual(jobs["request"]["body"], {"variables": {"first": "integer", "after": "null|string"}})
        self.assertEqual(self.endpoint(out, "POST", "/graphql", "Job")["request"]["body"], {"variables": {"id": "string:digits"}})
        self.assertNotIn("secretField", json.dumps(out))

    def test_SS09_a_file_that_is_no_capture_is_refused_in_one_line(self):
        for text in ("not json at all", "{}", '{"log": {"entries": 5}}'):
            with self.subTest(text=text):
                done = self.run_outline(text)
                self.assertEqual(done.returncode, 2)
                self.assertEqual(done.stdout, b"")
                err = done.stderr.decode("utf-8", "replace")
                self.assertTrue(err.startswith("har_outline: "), err)
                self.assertNotIn("Traceback", err)
        missing = subprocess.run([sys.executable, OUTLINE, os.path.join(test_root_dir(), "no-such.har")], capture_output=True, timeout=60)
        self.assertEqual(missing.returncode, 2)
        self.assertNotIn(b"Traceback", missing.stderr)

    def test_SS10_a_credential_that_would_come_through_stops_the_output(self):
        """A session id that is also spelled as a field name or a path segment: nothing is printed, exit 3."""
        as_field = {"log": {"entries": [entry("GET", f"{API}/me", headers=[header("Cookie", f"sid={SESSION}")], body={SESSION: {"ok": True}, "plain": 1, "other": 2})]}}
        # A map keyed by ids hides such a key by itself: this capture goes through.
        self.assertEqual(self.outline(as_field)["endpoints"][0]["response"]["body"], {"plain": "integer", "other": "integer", "{key}": {"ok": "boolean"}})
        # A token in a path reads as an id and is a placeholder already.
        token = "tok_abcdefgh12345678"
        as_segment = {"log": {"entries": [entry("GET", f"{API}/reset/{token}/confirm", headers=[header("Authorization", "Token " + token)], body={"ok": True})]}}
        self.assertEqual([e["path"] for e in self.outline(as_segment)["endpoints"]], ["/reset/{id}/confirm"])
        # A key that reads as a plain word does not: the last check is what stops it.
        literal = "reset-word-seen-once"
        leaking = {"log": {"entries": [entry("GET", f"{API}/reset/{literal}", headers=[header("X-Api-Key", literal)], body={"ok": True})]}}
        done = self.run_outline(leaking)
        self.assertEqual((done.returncode, done.stdout), (3, b""))
        self.assertIn("Nothing was written", done.stderr.decode("utf-8"))
        self.assertNotIn(literal, done.stderr.decode("utf-8"))
        self.assertEqual(self.run_outline(leaking, "--hide", "reset-word").returncode, 0)

    def test_SS11_a_capture_saved_without_bodies_says_so(self):
        har = {"log": {"entries": [entry("GET", f"{API}/v2/products", body=None)]}}
        out = self.outline(har)
        self.assertEqual(out["endpoints"][0]["response"], {"content_type": "application/json", "body": None})
        self.assertTrue(any("had no body" in note for note in out["notes"]), out["notes"])
        self.assertTrue(any("No API request was kept" in note for note in self.outline({"log": {"entries": []}})["notes"]))


    def test_SS12_people_as_map_keys_are_values_too(self):
        """An object keyed by e-mail address, phone number, day or URL is a map: its keys are data and print as {key}."""
        for keys in (("some.user@mail.test", "other@mail.test"), ("+84 912 345 678", "0912-345-678"), ("2026-12-01", "2026-12-02"), ("https://a.test/x", "https://b.test/y")):
            with self.subTest(keys=keys):
                done = self.run_outline({"log": {"entries": [entry("GET", f"{API}/members", body={"by": {k: {"role": "admin"} for k in keys}, "total": 2})]}})
                self.assertEqual(done.returncode, 0, done.stderr)
                text = done.stdout.decode("utf-8")
                for key in keys:
                    self.assertNotIn(key, text)
                self.assertEqual(json.loads(text)["endpoints"][0]["response"]["body"], {"by": {"{key}": {"role": "string"}}, "total": "integer"})

    def test_SS13_a_percent_encoded_address_in_a_path_is_masked(self):
        """`/users/some.user%40mail.test` is the same address with another spelling: a placeholder, and --hide finds an encoded name."""
        har = {"log": {"entries": [
            entry("GET", f"{API}/users/some.user%40mail.test/profile", body={"ok": True}),
            entry("GET", f"{API}/home/D%C5%A9ng/settings", body={"ok": True}),
        ]}}
        done = self.run_outline(har, "--hide", "dũng")
        text = done.stdout.decode("utf-8")
        self.assertEqual([e["path"] for e in json.loads(text)["endpoints"]], ["/home/{hidden}/settings", "/users/{id}/profile"])
        self.assertNotIn("some.user", text)

    def test_SS14_a_password_in_the_address_is_not_part_of_the_origin(self):
        """`https://user:password@host` is reported as its host with `basic` authentication, and --origin matches it without the password."""
        har = {"log": {"entries": [entry("GET", "https://some.user:hunter2-password@api.shop.test:8443/v1/me", body={"ok": True})]}}
        for args in ((), ("--origin", "https://api.shop.test:8443")):
            with self.subTest(args=args):
                done = self.run_outline(har, *args)
                self.assertEqual(done.returncode, 0, done.stderr)
                text = done.stdout.decode("utf-8")
                self.assertNotIn("hunter2", text)
                self.assertNotIn("some.user", text)
                out = json.loads(text)
                self.assertEqual(out["origins"], ["https://api.shop.test:8443"])
                self.assertEqual(out["auth"]["kinds"], ["basic"])


class Score(unittest.TestCase):
    """review-code/scripts/score.py: the arithmetic of a review, run through pipes as the skill does."""

    def score(self, *records, args: tuple = ("-",)) -> subprocess.CompletedProcess:
        lines = [r if isinstance(r, str) else json.dumps(r, ensure_ascii=False) for r in records]
        # No PYTHONIOENCODING: the pipe has the encoding the system gives it.
        env = {k: v for k, v in os.environ.items() if k not in ("PYTHONIOENCODING", "PYTHONUTF8")}
        return subprocess.run([sys.executable, SCORE, *args], input="\n".join(lines).encode("utf-8"), env=env, capture_output=True, timeout=60)

    def scored(self, *records) -> dict:
        done = self.score(*records, args=("-", "--json"))
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout.decode("utf-8"))

    def test_SS15_the_verdict_follows_the_lowest_criterion(self):
        """Ready from a mean of 15 on every criterion, not ready below 10 on any, needs work between; one low criterion is not averaged away."""
        for low, verdict in ((15, "ready"), (14, "needs work"), (10, "needs work"), (9, "not ready")):
            with self.subTest(low=low):
                out = self.scored({"criterion": "correctness", "score": low}, {"criterion": "tests", "score": 20})
                self.assertEqual(out["candidates"]["change"]["verdict"], verdict)

    def test_SS16_evaluators_far_apart_are_reported(self):
        """Scores six or more apart on one criterion mark it as disputed, five do not; the mean, the range, the count and the reward are printed."""
        out = self.scored(*({"criterion": c, "score": n} for c, n in (("a", 8), ("a", 14), ("b", 9), ("b", 14))))["candidates"]["change"]
        self.assertEqual(out["criteria"]["a"], {"mean": 11, "min": 8, "max": 14, "n": 2, "disputed": True})
        self.assertFalse(out["criteria"]["b"]["disputed"])
        self.assertEqual(out["reward"], round(((11 - 1) / 19 + (11.5 - 1) / 19) / 2, 3))
        text = self.score({"criterion": "a", "score": 8}, {"criterion": "a", "score": 14}).stdout.decode("utf-8")
        self.assertRegex(text, r"(?m)^  a +mean 11\.00  range 8-14  n=2  DISPUTED\r?$")

    def test_SS17_candidates_are_ranked_and_close_ones_say_so(self):
        """Several candidates are ranked by reward; one within 0.05 of the one before it is marked as not told apart."""
        out = self.scored(*({"candidate": c, "criterion": "x", "score": n} for c, n in (("low", 5), ("best", 19), ("near", 19), ("near", 18))))
        self.assertEqual([(r["candidate"], r["too_close_to_previous"]) for r in out["ranking"]], [("best", False), ("near", True), ("low", False)])

    def test_SS18_lines_that_are_no_score_are_named_and_skipped(self):
        """A line that is not JSON, a score out of 1..20, a boolean, a fraction or no criterion is reported with its line number and never guessed; with nothing usable the exit code is 1, with no file named it is 2."""
        bad = ["not json", {"criterion": "a", "score": 21}, {"criterion": "a", "score": 0}, {"criterion": "a", "score": True}, {"criterion": "a", "score": 9.5}, {"criterion": " ", "score": 9}, {"score": 9}]
        out = self.scored({"criterion": "a", "score": 12}, *bad)
        self.assertEqual(out["candidates"]["change"]["criteria"]["a"]["n"], 1)
        self.assertEqual([line.split(":")[0] for line in out["skipped"]], [f"line {n}" for n in range(2, 9)])
        nothing = self.score(*bad)
        self.assertEqual((nothing.returncode, nothing.stdout), (1, b""))
        self.assertIn(b"no usable score records", nothing.stderr)
        usage = self.score(args=())
        self.assertEqual(usage.returncode, 2)
        self.assertIn(b"usage: score.py", usage.stderr)

    def test_SS19_names_in_vietnamese_go_through_a_pipe(self):
        """Candidate and criterion names outside the system's code page come out as they went in, as text and as JSON."""
        record = {"candidate": "bản sửa của Người Dùng", "criterion": "độ đúng đắn", "score": 16}
        done = self.score(record, {**record, "candidate": "bản cũ", "score": 9})
        self.assertEqual(done.returncode, 0, done.stderr)
        text = done.stdout.decode("utf-8")
        self.assertIn("bản sửa của Người Dùng: reward", text)
        self.assertIn("độ đúng đắn", text)
        self.assertEqual(list(self.scored(record)["candidates"]), ["bản sửa của Người Dùng"])


class SkillFiles(unittest.TestCase):
    def test_SS20_every_script_a_skill_ships_is_explained_in_it(self):
        """A file under a skill's `scripts/` is named in that skill's SKILL.md: nothing ships that the model is not told about."""
        shipped = sorted(p for p in glob.glob(os.path.join(SKILLS, "*", "scripts", "*")) if os.path.isfile(p))
        self.assertIn(OUTLINE, shipped)
        for path in shipped:
            with self.subTest(script=os.path.relpath(path, SKILLS)):
                with open(os.path.join(os.path.dirname(os.path.dirname(path)), "SKILL.md"), encoding="utf-8") as f:
                    self.assertIn("scripts/" + os.path.basename(path), f.read())


if __name__ == "__main__":
    unittest.main()
