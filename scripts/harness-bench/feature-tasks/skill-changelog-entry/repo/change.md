# Ticket 4821

Service: billing.

Refunds on partially paid invoices were rounded on every line instead of once on the total, so
some customers were refunded one cent too much. The fix rounds once, on the total.
