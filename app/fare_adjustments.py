"""Agreed extra charges during a trip, instead of haggling.

EkiMove's promise is a fixed, upfront price. When something changes on the
road (an extra stop, a new destination, heavy luggage, a long wait at
pickup or a very bad road) the driver can ask for an extra amount, for one
of those listed reasons and up to a cap (a share of the fare the
super-admin sets, 30% by default; 0 switches extra charges off). The
passenger accepts or declines in the app: declining keeps the trip at the
agreed fare. An accepted extra is paid into the passenger's EkiMove account
number and matched automatically (staff can also confirm a payment that came
another way). Only then is the driver credited, minus the usual commission.
One extra charge per trip.
"""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import ROUND_DOWN, Decimal
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import get_current_user, require_staff
from app.database import get_db
from app.earnings import _credit, money
from app.models import AuditLog, Driver, FareAdjustment, PassengerVirtualAccount, Ride, RideRequest, User
from app.push import notify

router = APIRouter(prefix="/api/v1", tags=["fare adjustments"])

REASONS = {
    "extra_stop": "Extra stop",
    "changed_destination": "Changed destination",
    "heavy_luggage": "Heavy luggage",
    "long_wait": "Long wait at pickup",
    "bad_road": "Very bad road",
}
OPEN = ("requested", "accepted")
REQUEST_STATUSES = ("driver_arriving", "in_progress")
MIN_AMOUNT = Decimal("50")
DEFAULT_MAX_PERCENT = 30


def max_percent(db: Session) -> int:
    from app.app_settings import _get  # avoid an import cycle

    try:
        return min(max(int(_get(db, "fare_adjustment_max_percent")), 0), 100)
    except (TypeError, ValueError):
        return DEFAULT_MAX_PERCENT


def cap_for(db: Session, ride: Ride) -> Decimal:
    """The most a driver can ask for on this trip, in whole naira."""
    return (money(ride.agreed_fare) * max_percent(db) / 100).quantize(Decimal("1"), rounding=ROUND_DOWN)


def _naira(amount) -> str:
    return f"₦{Decimal(amount or 0):,.0f}"


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat()


def latest(db: Session, ride_id: int) -> FareAdjustment | None:
    return db.scalar(select(FareAdjustment).where(FareAdjustment.ride_id == ride_id)
                     .order_by(FareAdjustment.id.desc()).limit(1))


def adjustment_view(db: Session, adjustment: FareAdjustment | None, *, for_passenger: bool) -> dict | None:
    if adjustment is None or adjustment.status == "cancelled":
        return None
    view = {
        "id": adjustment.id,
        "reason": adjustment.reason,
        "reason_label": REASONS.get(adjustment.reason, adjustment.reason),
        "note": adjustment.note,
        "amount": str(money(adjustment.amount)),
        "status": adjustment.status,
        "requested_at": _iso(adjustment.requested_at),
        "paid_at": _iso(adjustment.paid_at),
    }
    if for_passenger and adjustment.status == "accepted":
        account = db.scalar(select(PassengerVirtualAccount)
                            .where(PassengerVirtualAccount.user_id == adjustment.passenger_user_id))
        view["pay_to"] = ({"bank_name": account.bank_name, "account_number": account.account_number,
                           "account_name": account.account_name} if account else None)
    return view


def driver_options(db: Session, ride: Ride) -> dict:
    """What the driver's screen needs to offer an extra charge on this trip."""
    percent = max_percent(db)
    return {"enabled": percent > 0 and ride.status in REQUEST_STATUSES,
            "max_amount": str(cap_for(db, ride)), "max_percent": percent,
            "reasons": [{"value": k, "label": v} for k, v in REASONS.items()]}


def _audit(db: Session, actor_id: int | None, action: str, adjustment_id: int, details: str) -> None:
    db.add(AuditLog(actor_user_id=actor_id, action=action, entity_type="fare_adjustment",
                    entity_id=str(adjustment_id), details=details[:1000]))


def _driver_user_id(db: Session, driver_id: int) -> int | None:
    driver = db.get(Driver, driver_id)
    return driver.user_id if driver else None


def mark_paid(db: Session, adjustment: FareAdjustment, reference: str, actor_id: int | None) -> None:
    """Record the passenger's payment and credit the driver (minus commission)."""
    adjustment.status = "paid"
    adjustment.paid_at = datetime.now(timezone.utc)
    adjustment.payment_reference = reference[:120]
    adjustment.confirmed_by_user_id = actor_id
    ride = db.get(Ride, adjustment.ride_id)
    _credit(db, ride, "extra_fare", adjustment.amount)
    _audit(db, actor_id, "fare_adjustment.paid", adjustment.id, f"{_naira(adjustment.amount)} paid ({reference}).")
    driver_user = _driver_user_id(db, adjustment.driver_id)
    if driver_user:
        notify(db, driver_user, "Extra charge paid",
               f"The passenger paid the {_naira(adjustment.amount)} extra.", url="/driver/trips",
               tag=f"extra-{adjustment.ride_id}")


def match_deposit(db: Session, deposit) -> FareAdjustment | None:
    """A transfer into a passenger's account: their oldest accepted extra of exactly this amount."""
    if deposit.user_id is None:
        return None
    amount = money(deposit.amount)
    for adjustment in db.scalars(select(FareAdjustment).where(
            FareAdjustment.passenger_user_id == deposit.user_id, FareAdjustment.status == "accepted")
            .order_by(FareAdjustment.id)).all():
        if money(adjustment.amount) == amount:
            mark_paid(db, adjustment, f"{deposit.provider}:{deposit.reference}", None)
            deposit.fare_adjustment_id = adjustment.id
            deposit.status = "matched"
            return adjustment
    return None


# --------------------------------------------------------------------------
# Driver
# --------------------------------------------------------------------------


class AdjustmentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: Literal["extra_stop", "changed_destination", "heavy_luggage", "long_wait", "bad_road"]
    amount: int = Field(gt=0, le=1_000_000)
    note: str | None = Field(default=None, max_length=300)


def _drivers_ride(db: Session, ride_id: int, user: User) -> tuple[Ride, RideRequest]:
    ride = db.get(Ride, ride_id)
    driver = db.get(Driver, ride.driver_id) if ride else None
    if ride is None or driver is None or driver.user_id != user.id:
        raise HTTPException(status_code=404, detail="Trip not found.")
    return ride, db.get(RideRequest, ride.request_id)


@router.post("/driver/rides/{ride_id}/fare-adjustment", status_code=201)
def request_adjustment(ride_id: int, payload: AdjustmentRequest, current_user: User = Depends(get_current_user),
                       db: Session = Depends(get_db)) -> dict:
    ride, request = _drivers_ride(db, ride_id, current_user)
    percent = max_percent(db)
    if percent <= 0:
        raise HTTPException(status_code=403, detail="Extra charges are switched off.")
    if ride.status not in REQUEST_STATUSES:
        raise HTTPException(status_code=409, detail="You can only ask for an extra charge on the way to "
                                                    "pickup or during the trip.")
    previous = db.scalar(select(FareAdjustment).where(FareAdjustment.ride_id == ride.id,
                                                      FareAdjustment.status.in_(("requested", "accepted", "paid", "declined"))))
    if previous is not None:
        raise HTTPException(status_code=409, detail="Only one extra charge request is allowed per trip.")
    amount = Decimal(payload.amount)
    cap = cap_for(db, ride)
    if amount < MIN_AMOUNT or amount > cap:
        raise HTTPException(status_code=422, detail=f"Ask for between {_naira(MIN_AMOUNT)} and {_naira(cap)} "
                                                    f"({percent}% of the {_naira(ride.agreed_fare)} fare).")
    note = (payload.note or "").strip() or None
    adjustment = FareAdjustment(ride_id=ride.id, driver_id=ride.driver_id, passenger_user_id=request.passenger_user_id,
                                reason=payload.reason, note=note, amount=amount)
    db.add(adjustment)
    db.flush()
    _audit(db, current_user.id, "fare_adjustment.requested", adjustment.id,
           f"{_naira(amount)} for {REASONS[payload.reason]}" + (f": {note}" if note else ""))
    notify(db, request.passenger_user_id, "Your driver asks for an extra charge",
           f"{_naira(amount)} for {REASONS[payload.reason].lower()}. Accept or decline in the app.",
           url="/my-rides", tag=f"extra-{ride.id}", urgent=True, ttl=900)
    db.commit()
    return adjustment_view(db, adjustment, for_passenger=False)


@router.delete("/driver/rides/{ride_id}/fare-adjustment")
def cancel_adjustment(ride_id: int, current_user: User = Depends(get_current_user),
                      db: Session = Depends(get_db)) -> dict:
    ride, _ = _drivers_ride(db, ride_id, current_user)
    adjustment = latest(db, ride.id)
    if adjustment is None or adjustment.status != "requested":
        raise HTTPException(status_code=409, detail="There is no open request to withdraw.")
    adjustment.status = "cancelled"
    _audit(db, current_user.id, "fare_adjustment.cancelled", adjustment.id, "Withdrawn by the driver.")
    db.commit()
    return {"status": "cancelled"}


# --------------------------------------------------------------------------
# Passenger
# --------------------------------------------------------------------------


class AdjustmentAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    accept: bool


@router.post("/rides/{ride_id}/fare-adjustment/respond")
def respond(ride_id: int, payload: AdjustmentAnswer, current_user: User = Depends(get_current_user),
            db: Session = Depends(get_db)) -> dict:
    ride = db.get(Ride, ride_id)
    request = db.get(RideRequest, ride.request_id) if ride else None
    if ride is None or request is None or request.passenger_user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Trip not found.")
    adjustment = latest(db, ride.id)
    if adjustment is None or adjustment.status != "requested":
        raise HTTPException(status_code=409, detail="There is no extra charge waiting for your answer.")
    adjustment.status = "accepted" if payload.accept else "declined"
    adjustment.responded_at = datetime.now(timezone.utc)
    _audit(db, current_user.id, f"fare_adjustment.{adjustment.status}", adjustment.id,
           f"Passenger {adjustment.status} {_naira(adjustment.amount)}.")
    driver_user = _driver_user_id(db, ride.driver_id)
    if driver_user:
        notify(db, driver_user, f"Extra charge {adjustment.status}",
               f"{_naira(adjustment.amount)}: " + ("the passenger will pay it in the app." if payload.accept
                                                   else "the trip continues at the agreed fare."),
               url="/driver/trips", tag=f"extra-{ride.id}", urgent=True, ttl=900)
    db.commit()
    return adjustment_view(db, adjustment, for_passenger=True)


# --------------------------------------------------------------------------
# Staff
# --------------------------------------------------------------------------


class MarkPaid(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=3, max_length=120)


@router.get("/admin/fare-adjustments")
def admin_list(status: Literal["accepted", "requested", "paid", "declined"] = Query("accepted"),
               db: Session = Depends(get_db), _staff: User = Depends(require_staff("finance"))) -> dict:
    rows = db.scalars(select(FareAdjustment).where(FareAdjustment.status == status)
                      .order_by(FareAdjustment.id.desc()).limit(200)).all()
    result = []
    for adjustment in rows:
        ride = db.get(Ride, adjustment.ride_id)
        request = db.get(RideRequest, ride.request_id)
        passenger = db.get(User, adjustment.passenger_user_id)
        driver_user = db.get(User, _driver_user_id(db, adjustment.driver_id))
        result.append({**adjustment_view(db, adjustment, for_passenger=False), "ride_id": ride.id,
                       "route": f"{request.origin_text} → {request.destination_text}",
                       "fare": str(money(ride.agreed_fare)),
                       "passenger": f"{passenger.full_name} · {passenger.phone}" if passenger else None,
                       "driver": f"{driver_user.full_name} · {driver_user.phone}" if driver_user else None})
    return {"adjustments": result}


@router.post("/admin/fare-adjustments/{adjustment_id}/mark-paid")
def admin_mark_paid(adjustment_id: int, payload: MarkPaid, db: Session = Depends(get_db),
                    staff: User = Depends(require_staff("finance"))) -> dict:
    adjustment = db.get(FareAdjustment, adjustment_id)
    if adjustment is None or adjustment.status != "accepted":
        raise HTTPException(status_code=409, detail="Only an accepted, unpaid extra charge can be marked paid.")
    reference = f"manual:{payload.reference.strip()}"
    if db.scalar(select(FareAdjustment.id).where(FareAdjustment.payment_reference == reference)):
        raise HTTPException(status_code=409, detail="That payment reference was already used.")
    mark_paid(db, adjustment, reference, staff.id)
    db.commit()
    return adjustment_view(db, adjustment, for_passenger=False)
