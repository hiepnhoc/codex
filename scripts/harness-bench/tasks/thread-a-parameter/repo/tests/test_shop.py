import unittest

from shop import money
from shop.admin.report import Report
from shop.cart import Cart
from shop.discount import explain
from shop.email.confirm import body
from shop.export.csv_rows import row
from shop.invoice import render
from shop.receipt import lines
from shop.refund import Refund, describe
from shop.shipping import quote
from shop.wallet import Wallet

ORDER = {"id": "A-17", "currency": "EUR", "total": 2550, "items": [("Mug", 950), ("Poster", 1600)]}


class FormatPriceTests(unittest.TestCase):
    def test_the_currency_follows_the_amount(self):
        self.assertEqual(money.format_price(1234, currency="EUR"), "12.34 EUR")
        self.assertEqual(money.format_price(-5, currency="JPY"), "-0.05 JPY")

    def test_the_currency_is_required_and_keyword_only(self):
        with self.assertRaises(TypeError):
            money.format_price(1234)
        with self.assertRaises(TypeError):
            money.format_price(1234, "EUR")


class CallerTests(unittest.TestCase):
    def test_cart(self):
        cart = Cart("GBP")
        cart.add("Mug", 950, 2)
        self.assertEqual(cart.summary(), "1 item(s), 19.00 GBP")

    def test_invoice(self):
        self.assertEqual(render({"lines": [1000, 500], "tax_percent": 20, "currency": "EUR"}), ["Subtotal: 15.00 EUR", "Total: 18.00 EUR"])

    def test_receipt(self):
        self.assertEqual(lines([{"name": "Mug", "quantity": 2, "cents": 950}], "CHF"), ["Mug x2  19.00 CHF"])

    def test_refund(self):
        self.assertEqual(describe(Refund("A-17", 950, "EUR")), "Refund for order A-17: -9.50 EUR")

    def test_shipping_is_quoted_in_the_shop_currency(self):
        self.assertEqual(quote(1500), "Shipping: 5.40 USD")

    def test_discount(self):
        self.assertEqual(explain("WELCOME", ORDER), "WELCOME: 5.00 EUR off")
        self.assertEqual(explain("NOPE", ORDER), "NOPE: not valid")

    def test_wallet(self):
        self.assertEqual(Wallet("Linh", "VND", 120000).statement(), "Linh: 1200.00 VND")

    def test_confirmation_email(self):
        self.assertEqual(body(ORDER), "Thank you for your order.\n- Mug: 9.50 EUR\n- Poster: 16.00 EUR\nTotal: 25.50 EUR")

    def test_csv_row(self):
        self.assertEqual(row(ORDER), "A-17,2,25.50 EUR,2550")

    def test_report(self):
        report = Report("EUR")
        report.orders = [950, 1600]
        self.assertEqual(report.headline(), "2 order(s), 25.50 EUR")
        self.assertEqual(report.raw(), ["950 c", "1600 c"])


if __name__ == "__main__":
    unittest.main()
