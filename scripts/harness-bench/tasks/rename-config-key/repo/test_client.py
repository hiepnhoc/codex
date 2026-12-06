import json
import os
import tempfile
import unittest

import client
import settings


class SettingsTests(unittest.TestCase):
    def test_loads_retry_limit_from_json(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "config.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"base_url": "u", "timeout_seconds": 5, "retry_limit": 7}, f)
            s = settings.load(path)
        self.assertEqual(s.retry_limit, 7)
        self.assertEqual(s.timeout_seconds, 5)
        self.assertFalse(hasattr(s, "max_retries"))

    def test_default_config_uses_the_new_key(self):
        s = settings.load()
        self.assertEqual(s.retry_limit, 3)


class ClientTests(unittest.TestCase):
    def test_retries_up_to_the_limit(self):
        calls = []

        def send():
            calls.append(1)
            if len(calls) < 3:
                raise client.TransientError()
            return "ok"

        s = settings.Settings(base_url="u", timeout_seconds=1, retry_limit=2)
        self.assertEqual(client.fetch(s, send), "ok")
        self.assertEqual(len(calls), 3)

    def test_gives_up_after_the_limit(self):
        def send():
            raise client.TransientError()

        s = settings.Settings(base_url="u", timeout_seconds=1, retry_limit=1)
        with self.assertRaises(client.TransientError):
            client.fetch(s, send)


if __name__ == "__main__":
    unittest.main()
