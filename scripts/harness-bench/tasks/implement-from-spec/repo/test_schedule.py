import unittest

from schedule import free_slots, merge_busy


class ScheduleTest(unittest.TestCase):
    def test_overlapping_intervals_merge(self):
        self.assertEqual(list(map(tuple, merge_busy([("09:00", "10:30"), ("10:00", "11:00")]))), [("09:00", "11:00")])

    def test_gaps_of_a_day(self):
        slots = free_slots([("10:00", "11:00"), ("13:00", "14:00")], "09:00", "17:00")
        self.assertEqual(list(map(tuple, slots)), [("09:00", "10:00"), ("11:00", "13:00"), ("14:00", "17:00")])

    def test_a_bad_time_is_refused(self):
        with self.assertRaises(ValueError):
            merge_busy([("9:00", "10:00")])


if __name__ == "__main__":
    unittest.main()
