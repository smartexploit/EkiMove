"""Paying for a ride with Paystack's checkout (card, bank transfer or USSD).

Once a driver is assigned, the passenger opens Paystack's page for the fare.
The payment is confirmed only after EkiMove asks Paystack directly (on the
passenger's return, on "Check payment", or from Paystack's webhook) that the
reference was paid in full, in Naira, for this ride.

References look like EKIMOVE-R{ride id}-{random}. Each new checkout gets a
fresh reference (Paystack won't reuse one); before starting a new one, the
last one is checked, so a payment made on an earlier page is never missed.
"""

from __future__ import annotations

import logging
import re
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.config import settings
from app.database import get_db
from app.models import AuditLog, Payment, Ride, RideRequest, User
from app.promos import payable_amount

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/payments", tags=["payments"])

PREFIX = "EKIMOVE-R"
_REFERENCE = re.compile(r"^EKIMOVE-R(\d+)-[A-F0-9]{16}$")
PAYABLE = ("assigned", "driver_arriving")


def _owned_ride(db: Session, ride_id: int, user: User) -> tuple[Ride, RideRequest]:
    ride = db.get(Ride, ride_id)
    request = db.get(RideRequest, ride.request_id) if ride else None
    if ride is None or request is None or request.passenger_user_id != user.id:
        raise HTTPException(status_code=404, detail="Ride not found.")
    return ride, request


def _view(payment: Payment | None) -> dict | None:
    if payment is None:
        return None
    return {"id": payment.id, "ride_id": payment.ride_id, "amount": str(payment.amount), "currency": "NGN",
            "method": payment.method, "status": payment.status,
            "confirmed_at": payment.confirmed_at.isoformat() if payment.confirmed_at else None}


def _paid(reference: str, ride_id: int, amount) -> bool:
    """Paystack says this reference was paid in full, in Naira, for this ride."""
    from app.instant_payments import PaystackError, _naira_from_kobo, _paystack  # avoid an import cycle
    try:
        data = _paystack("GET", f"/transaction/verify/{reference}")
    except PaystackError:
        raise HTTPException(status_code=503, detail="We couldn't reach Paystack. Try again in a minute.") from None
    meta = data.get("metadata") or {}
    meta_ride = meta.get("ride_id") if isinstance(meta, dict) else None
    return (data.get("status") == "success" and (data.get("currency") or "NGN") == "NGN"
            and _naira_from_kobo(data.get("amount")) >= amount
            and (meta_ride is None or str(meta_ride) == str(ride_id)))


def _confirm(db: Session, payment: Payment, reference: str, actor_id: int | None, how: str) -> bool:
    from app.interswitch_payments import confirm_payment  # avoid an import cycle
    payment.method = "paystack"
    payment.provider_transaction_ref = reference
    db.flush()
    return confirm_payment(db, payment, actor_user_id=actor_id, how=f"Paystack {reference}: {how}")


def settle_reference(db: Session, reference: str, actor_id: int | None = None, how: str = "webhook") -> bool:
    """Confirm the ride paid with this reference, if Paystack says it was paid. True if it is now paid."""
    match = _REFERENCE.match(reference or "")
    if not match:
        return False
    ride = db.get(Ride, int(match.group(1)))
    if ride is None:
        return False
    payment = db.scalar(select(Payment).where(Payment.ride_id == ride.id))
    if payment is not None and payment.status == "confirmed":
        return True
    if payment is not None and payment.status == "refunded":
        return False
    amount = payment.amount if payment is not None else payable_amount(db, ride)
    if not _paid(reference, ride.id, amount):
        return False
    if payment is None:
        payment = Payment(ride_id=ride.id, amount=amount, method="paystack", status="pending")
        db.add(payment)
        db.flush()
    elif payment.status not in ("pending", "awaiting_confirmation", "rejected"):
        return False
    if payment.status == "rejected":
        payment.status = "pending"
    done = _confirm(db, payment, reference, actor_id, f"confirmed with Paystack ({how}).")
    if not done:
        db.refresh(payment)
    return payment.status == "confirmed"


@router.post("/rides/{ride_id}/paystack")
def start_ride_paystack(ride_id: int, db: Session = Depends(get_db),
                        user: User = Depends(get_current_user)) -> dict:
    """Open Paystack's checkout for this ride's fare."""
    from app.instant_payments import PaystackError, _paystack, paystack_configured  # avoid an import cycle
    if not paystack_configured():
        raise HTTPException(status_code=503, detail="Online payment isn't available right now.")
    ride, _request = _owned_ride(db, ride_id, user)
    payment = db.scalar(select(Payment).where(Payment.ride_id == ride.id))
    if payment is not None and payment.status in ("confirmed", "refunded"):
        return {"payment": _view(payment), "authorization_url": None}
    if ride.status not in PAYABLE:
        raise HTTPException(status_code=409, detail="This ride can't be paid now.")
    if payment is not None and payment.method == "bank_transfer" and payment.status == "awaiting_confirmation":
        raise HTTPException(status_code=409, detail="Your bank transfer for this ride is already being checked. "
                                                    "Please don't pay again.")
    # An earlier Paystack page may have been paid: check it before opening a new one.
    if payment is not None and payment.method == "paystack" and payment.provider_transaction_ref:
        if settle_reference(db, payment.provider_transaction_ref, user.id, "checked before a new checkout"):
            db.refresh(payment)
            return {"payment": _view(payment), "authorization_url": None}
    email = user.email
    if not email:
        raise HTTPException(status_code=422, detail="Add an email to your profile so Paystack can send your receipt.")
    amount = payable_amount(db, ride)
    reference = f"{PREFIX}{ride.id}-{uuid4().hex[:16].upper()}"
    try:
        data = _paystack("POST", "/transaction/initialize", {
            "email": email, "amount": int(amount * 100), "currency": "NGN", "reference": reference,
            "callback_url": f"{settings.frontend_url.rstrip('/')}/payments?rideId={ride.id}&paid=1",
            "metadata": {"kind": "ride", "ride_id": ride.id},
        })
    except PaystackError as exc:
        raise HTTPException(status_code=502, detail=f"Paystack couldn't start the payment: {exc}") from None
    if payment is None:
        payment = Payment(ride_id=ride.id, amount=amount, method="paystack", status="pending",
                          provider_transaction_ref=reference)
        db.add(payment)
        db.flush()
    else:
        earlier = payment.provider_transaction_ref
        payment.method = "paystack"
        payment.status = "pending"
        payment.amount = amount
        payment.transfer_reference = None
        payment.provider_transaction_ref = reference
        if earlier:
            # Kept on record: the webhook still settles an earlier reference if it was paid.
            db.add(AuditLog(actor_user_id=user.id, action="payment.paystack_replaced", entity_type="payment",
                            entity_id=str(payment.id), details=f"Earlier checkout reference {earlier} unpaid."))
    db.add(AuditLog(actor_user_id=user.id, action="payment.paystack_started", entity_type="payment",
                    entity_id=str(payment.id), details=f"Paystack checkout {reference} for NGN {amount}."))
    db.commit()
    db.refresh(payment)
    return {"payment": _view(payment), "authorization_url": data.get("authorization_url")}


@router.post("/rides/{ride_id}/paystack/verify")
def verify_ride_paystack(ride_id: int, db: Session = Depends(get_db),
                         user: User = Depends(get_current_user)) -> dict:
    """After returning from Paystack, or on "Check payment"."""
    _owned_ride(db, ride_id, user)
    payment = db.scalar(select(Payment).where(Payment.ride_id == ride_id))
    if payment is None:
        raise HTTPException(status_code=404, detail="No payment has been started for this ride.")
    if payment.status != "confirmed" and payment.method == "paystack" and payment.provider_transaction_ref:
        settle_reference(db, payment.provider_transaction_ref, user.id, "passenger check")
        db.refresh(payment)
    return _view(payment)
