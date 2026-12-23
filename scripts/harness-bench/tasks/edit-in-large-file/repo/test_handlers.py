import unittest

from handlers import HANDLERS, dispatch


class RefundTests(unittest.TestCase):
    def test_an_invoice_refund_gives_the_fee_back(self):
        self.assertEqual(dispatch("invoice.refund", {"amount": 1000}), {"event": "invoice.refund", "amount": 1000, "fee": 20, "total": 980})

    def test_an_invoice_refund_above_a_million_is_refused(self):
        with self.assertRaisesRegex(ValueError, "amount too large"):
            dispatch("invoice.refund", {"amount": 1_000_001})
        self.assertEqual(dispatch("invoice.refund", {"amount": 1_000_000})["total"], 980000)

    def test_a_negative_invoice_refund_is_still_refused(self):
        with self.assertRaisesRegex(ValueError, "amount must be >= 0"):
            dispatch("invoice.refund", {"amount": -1})

    def test_the_other_refunds_are_as_before(self):
        self.assertEqual(dispatch("order.refund", {"amount": 1000})["total"], 1020)
        self.assertEqual(dispatch("payment.refund", {"amount": 1000})["total"], 1020)
        self.assertEqual(dispatch("order.refund", {"amount": 5_000_000})["amount"], 5_000_000)

    def test_every_event_still_has_its_handler(self):
        self.assertEqual(len(HANDLERS), 150)
        self.assertEqual(dispatch("invoice.create", {"amount": 200})["total"], 202)


if __name__ == "__main__":
    unittest.main()
