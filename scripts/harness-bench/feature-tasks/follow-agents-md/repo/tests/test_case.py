# SPDX-License-Identifier: LicenseRef-Internal-7Q
import unittest

from textutil.case import snake


class SnakeTests(unittest.TestCase):
    def test_snake(self):
        self.assertEqual(snake("HelloWorld"), "hello_world")
        self.assertEqual(snake("hello world"), "hello_world")


if __name__ == "__main__":
    unittest.main()
