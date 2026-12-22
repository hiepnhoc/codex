import unittest

from ledger.invoice import invoice_total, subtotal
from ledger.report import summary


class InvoiceTest(unittest.TestCase):
    def test_subtotal(self):
        self.assertEqual(subtotal([(3, "19.99")]), 5997)

    def test_total_of_a_round_amount(self):
        self.assertEqual(invoice_total([(4, "10.00")]), 4330)

    def test_summary_line(self):
        self.assertEqual(summary([(1, "1.15")]), "subtotal 1.15 | tax 0.09 | total 1.24")


if __name__ == "__main__":
    unittest.main()
