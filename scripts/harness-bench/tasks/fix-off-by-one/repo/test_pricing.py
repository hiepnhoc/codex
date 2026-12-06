import unittest

from pricing import bill, tier_label


class BillTests(unittest.TestCase):
    def test_free_units_are_not_billed(self):
        self.assertEqual(bill(10, 10, 2.0), 0.0)

    def test_one_unit_over_the_free_allowance_is_billed(self):
        self.assertEqual(bill(11, 10, 2.0), 2.0)

    def test_many_units(self):
        self.assertEqual(bill(250, 100, 0.1), 15.0)

    def test_negative_units_rejected(self):
        with self.assertRaises(ValueError):
            bill(-1, 0, 1.0)


class TierTests(unittest.TestCase):
    def test_labels(self):
        self.assertEqual([tier_label(n) for n in (0, 1, 100, 101, 1000, 1001)], ["none", "small", "small", "medium", "medium", "large"])


if __name__ == "__main__":
    unittest.main()
