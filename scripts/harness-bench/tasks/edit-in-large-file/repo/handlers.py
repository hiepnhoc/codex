"""Event handlers: one function per event, looked up through `HANDLERS`."""


def handle_account_create(payload: dict) -> dict:
    """Handle the `account.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "account.create", "amount": amount, "fee": fee, "total": total}


def handle_account_update(payload: dict) -> dict:
    """Handle the `account.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "account.update", "amount": amount, "fee": fee, "total": total}


def handle_account_cancel(payload: dict) -> dict:
    """Handle the `account.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "account.cancel", "amount": amount, "fee": fee, "total": total}


def handle_account_refund(payload: dict) -> dict:
    """Handle the `account.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "account.refund", "amount": amount, "fee": fee, "total": total}


def handle_account_approve(payload: dict) -> dict:
    """Handle the `account.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "account.approve", "amount": amount, "fee": fee, "total": total}


def handle_account_reject(payload: dict) -> dict:
    """Handle the `account.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "account.reject", "amount": amount, "fee": fee, "total": total}


def handle_account_archive(payload: dict) -> dict:
    """Handle the `account.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "account.archive", "amount": amount, "fee": fee, "total": total}


def handle_account_restore(payload: dict) -> dict:
    """Handle the `account.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "account.restore", "amount": amount, "fee": fee, "total": total}


def handle_account_expire(payload: dict) -> dict:
    """Handle the `account.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "account.expire", "amount": amount, "fee": fee, "total": total}


def handle_account_renew(payload: dict) -> dict:
    """Handle the `account.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "account.renew", "amount": amount, "fee": fee, "total": total}


def handle_invoice_create(payload: dict) -> dict:
    """Handle the `invoice.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "invoice.create", "amount": amount, "fee": fee, "total": total}


def handle_invoice_update(payload: dict) -> dict:
    """Handle the `invoice.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "invoice.update", "amount": amount, "fee": fee, "total": total}


def handle_invoice_cancel(payload: dict) -> dict:
    """Handle the `invoice.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "invoice.cancel", "amount": amount, "fee": fee, "total": total}


def handle_invoice_refund(payload: dict) -> dict:
    """Handle the `invoice.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "invoice.refund", "amount": amount, "fee": fee, "total": total}


def handle_invoice_approve(payload: dict) -> dict:
    """Handle the `invoice.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "invoice.approve", "amount": amount, "fee": fee, "total": total}


def handle_invoice_reject(payload: dict) -> dict:
    """Handle the `invoice.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "invoice.reject", "amount": amount, "fee": fee, "total": total}


def handle_invoice_archive(payload: dict) -> dict:
    """Handle the `invoice.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "invoice.archive", "amount": amount, "fee": fee, "total": total}


def handle_invoice_restore(payload: dict) -> dict:
    """Handle the `invoice.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "invoice.restore", "amount": amount, "fee": fee, "total": total}


def handle_invoice_expire(payload: dict) -> dict:
    """Handle the `invoice.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "invoice.expire", "amount": amount, "fee": fee, "total": total}


def handle_invoice_renew(payload: dict) -> dict:
    """Handle the `invoice.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "invoice.renew", "amount": amount, "fee": fee, "total": total}


def handle_order_create(payload: dict) -> dict:
    """Handle the `order.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "order.create", "amount": amount, "fee": fee, "total": total}


def handle_order_update(payload: dict) -> dict:
    """Handle the `order.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "order.update", "amount": amount, "fee": fee, "total": total}


def handle_order_cancel(payload: dict) -> dict:
    """Handle the `order.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "order.cancel", "amount": amount, "fee": fee, "total": total}


def handle_order_refund(payload: dict) -> dict:
    """Handle the `order.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "order.refund", "amount": amount, "fee": fee, "total": total}


def handle_order_approve(payload: dict) -> dict:
    """Handle the `order.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "order.approve", "amount": amount, "fee": fee, "total": total}


def handle_order_reject(payload: dict) -> dict:
    """Handle the `order.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "order.reject", "amount": amount, "fee": fee, "total": total}


def handle_order_archive(payload: dict) -> dict:
    """Handle the `order.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "order.archive", "amount": amount, "fee": fee, "total": total}


def handle_order_restore(payload: dict) -> dict:
    """Handle the `order.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "order.restore", "amount": amount, "fee": fee, "total": total}


def handle_order_expire(payload: dict) -> dict:
    """Handle the `order.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "order.expire", "amount": amount, "fee": fee, "total": total}


def handle_order_renew(payload: dict) -> dict:
    """Handle the `order.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "order.renew", "amount": amount, "fee": fee, "total": total}


def handle_cart_create(payload: dict) -> dict:
    """Handle the `cart.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "cart.create", "amount": amount, "fee": fee, "total": total}


def handle_cart_update(payload: dict) -> dict:
    """Handle the `cart.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "cart.update", "amount": amount, "fee": fee, "total": total}


def handle_cart_cancel(payload: dict) -> dict:
    """Handle the `cart.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "cart.cancel", "amount": amount, "fee": fee, "total": total}


def handle_cart_refund(payload: dict) -> dict:
    """Handle the `cart.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "cart.refund", "amount": amount, "fee": fee, "total": total}


def handle_cart_approve(payload: dict) -> dict:
    """Handle the `cart.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "cart.approve", "amount": amount, "fee": fee, "total": total}


def handle_cart_reject(payload: dict) -> dict:
    """Handle the `cart.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "cart.reject", "amount": amount, "fee": fee, "total": total}


def handle_cart_archive(payload: dict) -> dict:
    """Handle the `cart.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "cart.archive", "amount": amount, "fee": fee, "total": total}


def handle_cart_restore(payload: dict) -> dict:
    """Handle the `cart.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "cart.restore", "amount": amount, "fee": fee, "total": total}


def handle_cart_expire(payload: dict) -> dict:
    """Handle the `cart.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "cart.expire", "amount": amount, "fee": fee, "total": total}


def handle_cart_renew(payload: dict) -> dict:
    """Handle the `cart.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "cart.renew", "amount": amount, "fee": fee, "total": total}


def handle_shipment_create(payload: dict) -> dict:
    """Handle the `shipment.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "shipment.create", "amount": amount, "fee": fee, "total": total}


def handle_shipment_update(payload: dict) -> dict:
    """Handle the `shipment.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "shipment.update", "amount": amount, "fee": fee, "total": total}


def handle_shipment_cancel(payload: dict) -> dict:
    """Handle the `shipment.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "shipment.cancel", "amount": amount, "fee": fee, "total": total}


def handle_shipment_refund(payload: dict) -> dict:
    """Handle the `shipment.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "shipment.refund", "amount": amount, "fee": fee, "total": total}


def handle_shipment_approve(payload: dict) -> dict:
    """Handle the `shipment.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "shipment.approve", "amount": amount, "fee": fee, "total": total}


def handle_shipment_reject(payload: dict) -> dict:
    """Handle the `shipment.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "shipment.reject", "amount": amount, "fee": fee, "total": total}


def handle_shipment_archive(payload: dict) -> dict:
    """Handle the `shipment.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "shipment.archive", "amount": amount, "fee": fee, "total": total}


def handle_shipment_restore(payload: dict) -> dict:
    """Handle the `shipment.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "shipment.restore", "amount": amount, "fee": fee, "total": total}


def handle_shipment_expire(payload: dict) -> dict:
    """Handle the `shipment.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "shipment.expire", "amount": amount, "fee": fee, "total": total}


def handle_shipment_renew(payload: dict) -> dict:
    """Handle the `shipment.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "shipment.renew", "amount": amount, "fee": fee, "total": total}


def handle_payment_create(payload: dict) -> dict:
    """Handle the `payment.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "payment.create", "amount": amount, "fee": fee, "total": total}


def handle_payment_update(payload: dict) -> dict:
    """Handle the `payment.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "payment.update", "amount": amount, "fee": fee, "total": total}


def handle_payment_cancel(payload: dict) -> dict:
    """Handle the `payment.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "payment.cancel", "amount": amount, "fee": fee, "total": total}


def handle_payment_refund(payload: dict) -> dict:
    """Handle the `payment.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "payment.refund", "amount": amount, "fee": fee, "total": total}


def handle_payment_approve(payload: dict) -> dict:
    """Handle the `payment.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "payment.approve", "amount": amount, "fee": fee, "total": total}


def handle_payment_reject(payload: dict) -> dict:
    """Handle the `payment.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "payment.reject", "amount": amount, "fee": fee, "total": total}


def handle_payment_archive(payload: dict) -> dict:
    """Handle the `payment.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "payment.archive", "amount": amount, "fee": fee, "total": total}


def handle_payment_restore(payload: dict) -> dict:
    """Handle the `payment.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "payment.restore", "amount": amount, "fee": fee, "total": total}


def handle_payment_expire(payload: dict) -> dict:
    """Handle the `payment.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "payment.expire", "amount": amount, "fee": fee, "total": total}


def handle_payment_renew(payload: dict) -> dict:
    """Handle the `payment.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "payment.renew", "amount": amount, "fee": fee, "total": total}


def handle_coupon_create(payload: dict) -> dict:
    """Handle the `coupon.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "coupon.create", "amount": amount, "fee": fee, "total": total}


def handle_coupon_update(payload: dict) -> dict:
    """Handle the `coupon.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "coupon.update", "amount": amount, "fee": fee, "total": total}


def handle_coupon_cancel(payload: dict) -> dict:
    """Handle the `coupon.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "coupon.cancel", "amount": amount, "fee": fee, "total": total}


def handle_coupon_refund(payload: dict) -> dict:
    """Handle the `coupon.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "coupon.refund", "amount": amount, "fee": fee, "total": total}


def handle_coupon_approve(payload: dict) -> dict:
    """Handle the `coupon.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "coupon.approve", "amount": amount, "fee": fee, "total": total}


def handle_coupon_reject(payload: dict) -> dict:
    """Handle the `coupon.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "coupon.reject", "amount": amount, "fee": fee, "total": total}


def handle_coupon_archive(payload: dict) -> dict:
    """Handle the `coupon.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "coupon.archive", "amount": amount, "fee": fee, "total": total}


def handle_coupon_restore(payload: dict) -> dict:
    """Handle the `coupon.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "coupon.restore", "amount": amount, "fee": fee, "total": total}


def handle_coupon_expire(payload: dict) -> dict:
    """Handle the `coupon.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "coupon.expire", "amount": amount, "fee": fee, "total": total}


def handle_coupon_renew(payload: dict) -> dict:
    """Handle the `coupon.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "coupon.renew", "amount": amount, "fee": fee, "total": total}


def handle_ticket_create(payload: dict) -> dict:
    """Handle the `ticket.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "ticket.create", "amount": amount, "fee": fee, "total": total}


def handle_ticket_update(payload: dict) -> dict:
    """Handle the `ticket.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "ticket.update", "amount": amount, "fee": fee, "total": total}


def handle_ticket_cancel(payload: dict) -> dict:
    """Handle the `ticket.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "ticket.cancel", "amount": amount, "fee": fee, "total": total}


def handle_ticket_refund(payload: dict) -> dict:
    """Handle the `ticket.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "ticket.refund", "amount": amount, "fee": fee, "total": total}


def handle_ticket_approve(payload: dict) -> dict:
    """Handle the `ticket.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "ticket.approve", "amount": amount, "fee": fee, "total": total}


def handle_ticket_reject(payload: dict) -> dict:
    """Handle the `ticket.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "ticket.reject", "amount": amount, "fee": fee, "total": total}


def handle_ticket_archive(payload: dict) -> dict:
    """Handle the `ticket.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "ticket.archive", "amount": amount, "fee": fee, "total": total}


def handle_ticket_restore(payload: dict) -> dict:
    """Handle the `ticket.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "ticket.restore", "amount": amount, "fee": fee, "total": total}


def handle_ticket_expire(payload: dict) -> dict:
    """Handle the `ticket.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "ticket.expire", "amount": amount, "fee": fee, "total": total}


def handle_ticket_renew(payload: dict) -> dict:
    """Handle the `ticket.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "ticket.renew", "amount": amount, "fee": fee, "total": total}


def handle_wallet_create(payload: dict) -> dict:
    """Handle the `wallet.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "wallet.create", "amount": amount, "fee": fee, "total": total}


def handle_wallet_update(payload: dict) -> dict:
    """Handle the `wallet.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "wallet.update", "amount": amount, "fee": fee, "total": total}


def handle_wallet_cancel(payload: dict) -> dict:
    """Handle the `wallet.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "wallet.cancel", "amount": amount, "fee": fee, "total": total}


def handle_wallet_refund(payload: dict) -> dict:
    """Handle the `wallet.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "wallet.refund", "amount": amount, "fee": fee, "total": total}


def handle_wallet_approve(payload: dict) -> dict:
    """Handle the `wallet.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "wallet.approve", "amount": amount, "fee": fee, "total": total}


def handle_wallet_reject(payload: dict) -> dict:
    """Handle the `wallet.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "wallet.reject", "amount": amount, "fee": fee, "total": total}


def handle_wallet_archive(payload: dict) -> dict:
    """Handle the `wallet.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "wallet.archive", "amount": amount, "fee": fee, "total": total}


def handle_wallet_restore(payload: dict) -> dict:
    """Handle the `wallet.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "wallet.restore", "amount": amount, "fee": fee, "total": total}


def handle_wallet_expire(payload: dict) -> dict:
    """Handle the `wallet.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "wallet.expire", "amount": amount, "fee": fee, "total": total}


def handle_wallet_renew(payload: dict) -> dict:
    """Handle the `wallet.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "wallet.renew", "amount": amount, "fee": fee, "total": total}


def handle_session_create(payload: dict) -> dict:
    """Handle the `session.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "session.create", "amount": amount, "fee": fee, "total": total}


def handle_session_update(payload: dict) -> dict:
    """Handle the `session.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "session.update", "amount": amount, "fee": fee, "total": total}


def handle_session_cancel(payload: dict) -> dict:
    """Handle the `session.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "session.cancel", "amount": amount, "fee": fee, "total": total}


def handle_session_refund(payload: dict) -> dict:
    """Handle the `session.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "session.refund", "amount": amount, "fee": fee, "total": total}


def handle_session_approve(payload: dict) -> dict:
    """Handle the `session.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "session.approve", "amount": amount, "fee": fee, "total": total}


def handle_session_reject(payload: dict) -> dict:
    """Handle the `session.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "session.reject", "amount": amount, "fee": fee, "total": total}


def handle_session_archive(payload: dict) -> dict:
    """Handle the `session.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "session.archive", "amount": amount, "fee": fee, "total": total}


def handle_session_restore(payload: dict) -> dict:
    """Handle the `session.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "session.restore", "amount": amount, "fee": fee, "total": total}


def handle_session_expire(payload: dict) -> dict:
    """Handle the `session.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "session.expire", "amount": amount, "fee": fee, "total": total}


def handle_session_renew(payload: dict) -> dict:
    """Handle the `session.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "session.renew", "amount": amount, "fee": fee, "total": total}


def handle_device_create(payload: dict) -> dict:
    """Handle the `device.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "device.create", "amount": amount, "fee": fee, "total": total}


def handle_device_update(payload: dict) -> dict:
    """Handle the `device.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "device.update", "amount": amount, "fee": fee, "total": total}


def handle_device_cancel(payload: dict) -> dict:
    """Handle the `device.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "device.cancel", "amount": amount, "fee": fee, "total": total}


def handle_device_refund(payload: dict) -> dict:
    """Handle the `device.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "device.refund", "amount": amount, "fee": fee, "total": total}


def handle_device_approve(payload: dict) -> dict:
    """Handle the `device.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "device.approve", "amount": amount, "fee": fee, "total": total}


def handle_device_reject(payload: dict) -> dict:
    """Handle the `device.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "device.reject", "amount": amount, "fee": fee, "total": total}


def handle_device_archive(payload: dict) -> dict:
    """Handle the `device.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "device.archive", "amount": amount, "fee": fee, "total": total}


def handle_device_restore(payload: dict) -> dict:
    """Handle the `device.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "device.restore", "amount": amount, "fee": fee, "total": total}


def handle_device_expire(payload: dict) -> dict:
    """Handle the `device.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "device.expire", "amount": amount, "fee": fee, "total": total}


def handle_device_renew(payload: dict) -> dict:
    """Handle the `device.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "device.renew", "amount": amount, "fee": fee, "total": total}


def handle_profile_create(payload: dict) -> dict:
    """Handle the `profile.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "profile.create", "amount": amount, "fee": fee, "total": total}


def handle_profile_update(payload: dict) -> dict:
    """Handle the `profile.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "profile.update", "amount": amount, "fee": fee, "total": total}


def handle_profile_cancel(payload: dict) -> dict:
    """Handle the `profile.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "profile.cancel", "amount": amount, "fee": fee, "total": total}


def handle_profile_refund(payload: dict) -> dict:
    """Handle the `profile.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "profile.refund", "amount": amount, "fee": fee, "total": total}


def handle_profile_approve(payload: dict) -> dict:
    """Handle the `profile.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "profile.approve", "amount": amount, "fee": fee, "total": total}


def handle_profile_reject(payload: dict) -> dict:
    """Handle the `profile.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "profile.reject", "amount": amount, "fee": fee, "total": total}


def handle_profile_archive(payload: dict) -> dict:
    """Handle the `profile.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "profile.archive", "amount": amount, "fee": fee, "total": total}


def handle_profile_restore(payload: dict) -> dict:
    """Handle the `profile.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "profile.restore", "amount": amount, "fee": fee, "total": total}


def handle_profile_expire(payload: dict) -> dict:
    """Handle the `profile.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "profile.expire", "amount": amount, "fee": fee, "total": total}


def handle_profile_renew(payload: dict) -> dict:
    """Handle the `profile.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "profile.renew", "amount": amount, "fee": fee, "total": total}


def handle_report_create(payload: dict) -> dict:
    """Handle the `report.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "report.create", "amount": amount, "fee": fee, "total": total}


def handle_report_update(payload: dict) -> dict:
    """Handle the `report.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "report.update", "amount": amount, "fee": fee, "total": total}


def handle_report_cancel(payload: dict) -> dict:
    """Handle the `report.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "report.cancel", "amount": amount, "fee": fee, "total": total}


def handle_report_refund(payload: dict) -> dict:
    """Handle the `report.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "report.refund", "amount": amount, "fee": fee, "total": total}


def handle_report_approve(payload: dict) -> dict:
    """Handle the `report.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "report.approve", "amount": amount, "fee": fee, "total": total}


def handle_report_reject(payload: dict) -> dict:
    """Handle the `report.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "report.reject", "amount": amount, "fee": fee, "total": total}


def handle_report_archive(payload: dict) -> dict:
    """Handle the `report.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "report.archive", "amount": amount, "fee": fee, "total": total}


def handle_report_restore(payload: dict) -> dict:
    """Handle the `report.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "report.restore", "amount": amount, "fee": fee, "total": total}


def handle_report_expire(payload: dict) -> dict:
    """Handle the `report.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "report.expire", "amount": amount, "fee": fee, "total": total}


def handle_report_renew(payload: dict) -> dict:
    """Handle the `report.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "report.renew", "amount": amount, "fee": fee, "total": total}


def handle_webhook_create(payload: dict) -> dict:
    """Handle the `webhook.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "webhook.create", "amount": amount, "fee": fee, "total": total}


def handle_webhook_update(payload: dict) -> dict:
    """Handle the `webhook.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "webhook.update", "amount": amount, "fee": fee, "total": total}


def handle_webhook_cancel(payload: dict) -> dict:
    """Handle the `webhook.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "webhook.cancel", "amount": amount, "fee": fee, "total": total}


def handle_webhook_refund(payload: dict) -> dict:
    """Handle the `webhook.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "webhook.refund", "amount": amount, "fee": fee, "total": total}


def handle_webhook_approve(payload: dict) -> dict:
    """Handle the `webhook.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "webhook.approve", "amount": amount, "fee": fee, "total": total}


def handle_webhook_reject(payload: dict) -> dict:
    """Handle the `webhook.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "webhook.reject", "amount": amount, "fee": fee, "total": total}


def handle_webhook_archive(payload: dict) -> dict:
    """Handle the `webhook.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "webhook.archive", "amount": amount, "fee": fee, "total": total}


def handle_webhook_restore(payload: dict) -> dict:
    """Handle the `webhook.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "webhook.restore", "amount": amount, "fee": fee, "total": total}


def handle_webhook_expire(payload: dict) -> dict:
    """Handle the `webhook.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "webhook.expire", "amount": amount, "fee": fee, "total": total}


def handle_webhook_renew(payload: dict) -> dict:
    """Handle the `webhook.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "webhook.renew", "amount": amount, "fee": fee, "total": total}


def handle_catalog_create(payload: dict) -> dict:
    """Handle the `catalog.create` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "catalog.create", "amount": amount, "fee": fee, "total": total}


def handle_catalog_update(payload: dict) -> dict:
    """Handle the `catalog.update` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "catalog.update", "amount": amount, "fee": fee, "total": total}


def handle_catalog_cancel(payload: dict) -> dict:
    """Handle the `catalog.cancel` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "catalog.cancel", "amount": amount, "fee": fee, "total": total}


def handle_catalog_refund(payload: dict) -> dict:
    """Handle the `catalog.refund` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "catalog.refund", "amount": amount, "fee": fee, "total": total}


def handle_catalog_approve(payload: dict) -> dict:
    """Handle the `catalog.approve` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "catalog.approve", "amount": amount, "fee": fee, "total": total}


def handle_catalog_reject(payload: dict) -> dict:
    """Handle the `catalog.reject` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 1 // 100
    total = amount + fee
    return {"event": "catalog.reject", "amount": amount, "fee": fee, "total": total}


def handle_catalog_archive(payload: dict) -> dict:
    """Handle the `catalog.archive` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 3 // 100
    total = amount + fee
    return {"event": "catalog.archive", "amount": amount, "fee": fee, "total": total}


def handle_catalog_restore(payload: dict) -> dict:
    """Handle the `catalog.restore` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 5 // 100
    total = amount + fee
    return {"event": "catalog.restore", "amount": amount, "fee": fee, "total": total}


def handle_catalog_expire(payload: dict) -> dict:
    """Handle the `catalog.expire` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 2 // 100
    total = amount + fee
    return {"event": "catalog.expire", "amount": amount, "fee": fee, "total": total}


def handle_catalog_renew(payload: dict) -> dict:
    """Handle the `catalog.renew` event."""
    amount = int(payload.get("amount", 0))
    if amount < 0:
        raise ValueError("amount must be >= 0")
    fee = amount * 4 // 100
    total = amount + fee
    return {"event": "catalog.renew", "amount": amount, "fee": fee, "total": total}


HANDLERS = {
    "account.create": handle_account_create,
    "account.update": handle_account_update,
    "account.cancel": handle_account_cancel,
    "account.refund": handle_account_refund,
    "account.approve": handle_account_approve,
    "account.reject": handle_account_reject,
    "account.archive": handle_account_archive,
    "account.restore": handle_account_restore,
    "account.expire": handle_account_expire,
    "account.renew": handle_account_renew,
    "invoice.create": handle_invoice_create,
    "invoice.update": handle_invoice_update,
    "invoice.cancel": handle_invoice_cancel,
    "invoice.refund": handle_invoice_refund,
    "invoice.approve": handle_invoice_approve,
    "invoice.reject": handle_invoice_reject,
    "invoice.archive": handle_invoice_archive,
    "invoice.restore": handle_invoice_restore,
    "invoice.expire": handle_invoice_expire,
    "invoice.renew": handle_invoice_renew,
    "order.create": handle_order_create,
    "order.update": handle_order_update,
    "order.cancel": handle_order_cancel,
    "order.refund": handle_order_refund,
    "order.approve": handle_order_approve,
    "order.reject": handle_order_reject,
    "order.archive": handle_order_archive,
    "order.restore": handle_order_restore,
    "order.expire": handle_order_expire,
    "order.renew": handle_order_renew,
    "cart.create": handle_cart_create,
    "cart.update": handle_cart_update,
    "cart.cancel": handle_cart_cancel,
    "cart.refund": handle_cart_refund,
    "cart.approve": handle_cart_approve,
    "cart.reject": handle_cart_reject,
    "cart.archive": handle_cart_archive,
    "cart.restore": handle_cart_restore,
    "cart.expire": handle_cart_expire,
    "cart.renew": handle_cart_renew,
    "shipment.create": handle_shipment_create,
    "shipment.update": handle_shipment_update,
    "shipment.cancel": handle_shipment_cancel,
    "shipment.refund": handle_shipment_refund,
    "shipment.approve": handle_shipment_approve,
    "shipment.reject": handle_shipment_reject,
    "shipment.archive": handle_shipment_archive,
    "shipment.restore": handle_shipment_restore,
    "shipment.expire": handle_shipment_expire,
    "shipment.renew": handle_shipment_renew,
    "payment.create": handle_payment_create,
    "payment.update": handle_payment_update,
    "payment.cancel": handle_payment_cancel,
    "payment.refund": handle_payment_refund,
    "payment.approve": handle_payment_approve,
    "payment.reject": handle_payment_reject,
    "payment.archive": handle_payment_archive,
    "payment.restore": handle_payment_restore,
    "payment.expire": handle_payment_expire,
    "payment.renew": handle_payment_renew,
    "coupon.create": handle_coupon_create,
    "coupon.update": handle_coupon_update,
    "coupon.cancel": handle_coupon_cancel,
    "coupon.refund": handle_coupon_refund,
    "coupon.approve": handle_coupon_approve,
    "coupon.reject": handle_coupon_reject,
    "coupon.archive": handle_coupon_archive,
    "coupon.restore": handle_coupon_restore,
    "coupon.expire": handle_coupon_expire,
    "coupon.renew": handle_coupon_renew,
    "ticket.create": handle_ticket_create,
    "ticket.update": handle_ticket_update,
    "ticket.cancel": handle_ticket_cancel,
    "ticket.refund": handle_ticket_refund,
    "ticket.approve": handle_ticket_approve,
    "ticket.reject": handle_ticket_reject,
    "ticket.archive": handle_ticket_archive,
    "ticket.restore": handle_ticket_restore,
    "ticket.expire": handle_ticket_expire,
    "ticket.renew": handle_ticket_renew,
    "wallet.create": handle_wallet_create,
    "wallet.update": handle_wallet_update,
    "wallet.cancel": handle_wallet_cancel,
    "wallet.refund": handle_wallet_refund,
    "wallet.approve": handle_wallet_approve,
    "wallet.reject": handle_wallet_reject,
    "wallet.archive": handle_wallet_archive,
    "wallet.restore": handle_wallet_restore,
    "wallet.expire": handle_wallet_expire,
    "wallet.renew": handle_wallet_renew,
    "session.create": handle_session_create,
    "session.update": handle_session_update,
    "session.cancel": handle_session_cancel,
    "session.refund": handle_session_refund,
    "session.approve": handle_session_approve,
    "session.reject": handle_session_reject,
    "session.archive": handle_session_archive,
    "session.restore": handle_session_restore,
    "session.expire": handle_session_expire,
    "session.renew": handle_session_renew,
    "device.create": handle_device_create,
    "device.update": handle_device_update,
    "device.cancel": handle_device_cancel,
    "device.refund": handle_device_refund,
    "device.approve": handle_device_approve,
    "device.reject": handle_device_reject,
    "device.archive": handle_device_archive,
    "device.restore": handle_device_restore,
    "device.expire": handle_device_expire,
    "device.renew": handle_device_renew,
    "profile.create": handle_profile_create,
    "profile.update": handle_profile_update,
    "profile.cancel": handle_profile_cancel,
    "profile.refund": handle_profile_refund,
    "profile.approve": handle_profile_approve,
    "profile.reject": handle_profile_reject,
    "profile.archive": handle_profile_archive,
    "profile.restore": handle_profile_restore,
    "profile.expire": handle_profile_expire,
    "profile.renew": handle_profile_renew,
    "report.create": handle_report_create,
    "report.update": handle_report_update,
    "report.cancel": handle_report_cancel,
    "report.refund": handle_report_refund,
    "report.approve": handle_report_approve,
    "report.reject": handle_report_reject,
    "report.archive": handle_report_archive,
    "report.restore": handle_report_restore,
    "report.expire": handle_report_expire,
    "report.renew": handle_report_renew,
    "webhook.create": handle_webhook_create,
    "webhook.update": handle_webhook_update,
    "webhook.cancel": handle_webhook_cancel,
    "webhook.refund": handle_webhook_refund,
    "webhook.approve": handle_webhook_approve,
    "webhook.reject": handle_webhook_reject,
    "webhook.archive": handle_webhook_archive,
    "webhook.restore": handle_webhook_restore,
    "webhook.expire": handle_webhook_expire,
    "webhook.renew": handle_webhook_renew,
    "catalog.create": handle_catalog_create,
    "catalog.update": handle_catalog_update,
    "catalog.cancel": handle_catalog_cancel,
    "catalog.refund": handle_catalog_refund,
    "catalog.approve": handle_catalog_approve,
    "catalog.reject": handle_catalog_reject,
    "catalog.archive": handle_catalog_archive,
    "catalog.restore": handle_catalog_restore,
    "catalog.expire": handle_catalog_expire,
    "catalog.renew": handle_catalog_renew,
}


def dispatch(event: str, payload: dict) -> dict:
    """Run the handler registered for `event`."""
    return HANDLERS[event](payload)
