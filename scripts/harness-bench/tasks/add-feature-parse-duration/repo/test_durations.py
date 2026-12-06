import unittest

from durations import format_duration, parse_duration


class ParseDurationTests(unittest.TestCase):
    def test_seconds(self):
        self.assertEqual(parse_duration("90s"), 90)

    def test_minutes_and_seconds(self):
        self.assertEqual(parse_duration("2m30s"), 150)

    def test_hours(self):
        self.assertEqual(parse_duration("1h"), 3600)

    def test_spaces_and_case(self):
        self.assertEqual(parse_duration("1H 5M"), 3900)
        self.assertEqual(parse_duration(" 2m  30s "), 150)

    def test_all_parts(self):
        self.assertEqual(parse_duration("1h2m3s"), 3723)

    def test_zero(self):
        self.assertEqual(parse_duration("0s"), 0)

    def test_rejects_garbage(self):
        for bad in ("", "abc", "5", "5x", "-5s", "1h1h", "m5"):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    parse_duration(bad)

    def test_round_trip(self):
        for seconds in (0, 59, 60, 150, 3600, 3723, 86399):
            self.assertEqual(parse_duration(format_duration(seconds)), seconds)


if __name__ == "__main__":
    unittest.main()
