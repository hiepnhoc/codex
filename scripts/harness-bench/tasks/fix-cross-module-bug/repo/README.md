# ledger

Invoice arithmetic. All amounts are integer cents; nothing is ever stored as a float.

## Rules

1. `parse_cents` is exact for any amount with at most two decimals: `"19.99"` is 1999 cents,
   `"1,234.5"` is 123450 cents, `"-0.07"` is -7 cents.
2. A discount is a whole percentage of the subtotal, rounded **down** to a whole cent.
3. Tax is 8.25% of (subtotal minus discount), rounded **half up** to the nearest cent:
   16.5 cents of tax is 17 cents, 0.495 cents is 0 cents.
4. Invoice lines never have negative quantities or prices.
