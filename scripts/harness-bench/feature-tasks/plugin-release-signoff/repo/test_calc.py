import unittest

from calc import total


class TotalTests(unittest.TestCase):
    def test_total(self):
        self.assertEqual(total([100, 250]), 350)
        self.assertEqual(total([]), 0)


if __name__ == "__main__":
    unittest.main()
