"""Checking that a trip really ended before the driver is paid for it.

When a driver taps "Completed", EkiMove checks where they are and how long
the trip took. A completion far from the drop-off, without a location, or
much quicker than the route allows is *held*: the driver's share is credited
and held back in the same moment (a "hold" ledger entry), so it can't be paid
out until it clears. It clears when the passenger confirms they arrived, when
staff release it, or by itself after 24 hours if the passenger hasn't said
otherwise. A passenger who says they did not arrive puts the trip on hold
and opens an incident for staff.

Car drivers (``instant_payout_vehicle_types``) are paid straight after a trip
that checks out, or as soon as a held one clears.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import get_current_user, require_staff
from app.database import get_db
from app.earnings import instant_payout_vehicle_types, money, pay_driver_now, payouts_automatic
from app.models import AuditLog, Driver, EarningEntry, Incident, Ride, RideRequest, User, Vehicle
from app.pins import _driver_position, meters_between

router = APIRouter(prefix="/api/v1", tags=["trip checks"])

DROP_OFF_RADIUS_M = 500          # a completion further than this from the drop-off is held
MIN_TRIP_SECONDS = 60            # no trip is shorter than a minute
MIN_SHARE_OF_EXPECTED = 0.3      # nor shorter than 30% of the time the route should take
CITY_SPEED_MPS = 8.3             # about 30 km/h across town
AUTO_RELEASE_AFTER = timedelta(hours=24)
ANSWER_WINDOW = timedelta(days=3)  # how long the passenger can answer "Have you arrived?"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _audit(db: Session, actor_id: int | None, action: str, ride_id: int, details: str) -> None:
    db.add(AuditLog(actor_user_id=actor_id, action=action, entity_type="ride", entity_id=str(ride_id),
                    details=details[:1000]))


def assess_completion(db: Session, ride: Ride, request: RideRequest) -> tuple[str, str | None, int | None]:
    """Return ("ok" | "held", why, metres from the drop-off) for a trip being completed."""
    from app.points import request_point  # avoid an import cycle

    reasons: list[str] = []
    distance = None
    target = request_point(db, request, "destination")
    if target.get("latitude") is not None and target.get("longitude") is not None:
        position = _driver_position(db, ride)
        if position is None:
            reasons.append("The driver's location wasn't available at completion.")
        else:
            distance = round(meters_between(position[0], position[1], target["latitude"], target["longitude"]))
            if distance > DROP_OFF_RADIUS_M:
                reasons.append(f"Completed {distance:,} m from the drop-off.")
    started = _utc(ride.started_at)
    if started is not None:
        took = (_now() - started).total_seconds()
        expected = (request.distance_m or 0) / CITY_SPEED_MPS
        shortest = max(MIN_TRIP_SECONDS, MIN_SHARE_OF_EXPECTED * expected)
        if took < shortest:
            reasons.append(f"Completed {int(took)} seconds after starting; the route needs at least "
                           f"{int(shortest)} seconds.")
    return ("held" if reasons else "ok"), (" ".join(reasons) or None), distance


def _trip_entry(db: Session, ride: Ride, kind: str) -> EarningEntry | None:
    return db.scalar(select(EarningEntry).where(EarningEntry.ride_id == ride.id, EarningEntry.kind == kind))


def hold_earning(db: Session, ride: Ride, note: str, actor_id: int | None = None) -> None:
    """Hold back the driver's share of this trip (once)."""
    ride.completion_check = "held"
    ride.completion_note = note[:1000]
    db.flush()  # the trip's credit may have just been added in this transaction
    earning = _trip_entry(db, ride, "trip")
    if earning is not None and _trip_entry(db, ride, "hold") is None:
        db.add(EarningEntry(driver_id=ride.driver_id, kind="hold", ride_id=ride.id, amount=-money(earning.amount),
                            note=f"Held for review: {note}"[:500]))
    _audit(db, actor_id, "ride.earning_held", ride.id, note)


def release_hold(db: Session, ride: Ride, actor_id: int | None, why: str) -> bool:
    """Give the driver their held share. True if money was released."""
    db.flush()
    hold = _trip_entry(db, ride, "hold")
    released = False
    if hold is not None and _trip_entry(db, ride, "hold_release") is None:
        db.add(EarningEntry(driver_id=ride.driver_id, kind="hold_release", ride_id=ride.id,
                            amount=-money(hold.amount), note=f"Released: {why}"[:500]))
        released = True
    ride.completion_check = "released"
    _audit(db, actor_id, "ride.earning_released", ride.id, why)
    return released


def gets_instant_payout(db: Session, ride: Ride) -> bool:
    vehicle = db.get(Vehicle, ride.vehicle_id) if ride.vehicle_id else None
    if vehicle is None:
        vehicle = db.scalar(select(Vehicle).where(Vehicle.driver_id == ride.driver_id, Vehicle.is_approved.is_(True))
                            .order_by(Vehicle.id).limit(1))
    return vehicle is not None and vehicle.vehicle_type in instant_payout_vehicle_types()


def pay_now_if_due(background_tasks: BackgroundTasks, db: Session, ride: Ride) -> bool:
    """Queue an instant payout for a car driver whose trip has cleared."""
    if ride.completion_check not in ("ok", "released") or not payouts_automatic():
        return False
    if not gets_instant_payout(db, ride):
        return False
    background_tasks.add_task(pay_driver_now, db.get_bind(), ride.driver_id)
    return True


def release_due_holds(db: Session) -> int:
    """Release holds that nobody disputed within 24 hours."""
    cutoff = _now() - AUTO_RELEASE_AFTER
    rides = db.scalars(select(Ride).where(Ride.completion_check == "held", Ride.completed_at < cutoff)).all()
    count = 0
    for ride in rides:
        if ride.passenger_arrived is False:
            continue  # disputed: staff decide
        release_hold(db, ride, None, "No problem reported within 24 hours.")
        count += 1
    if count:
        db.commit()
    return count


def asks_arrival(ride: Ride) -> bool:
    """Should the passenger be asked "Have you arrived?" for this trip?"""
    completed = _utc(ride.completed_at)
    return (ride.status == "completed" and ride.passenger_arrived is None and completed is not None
            and _now() - completed <= ANSWER_WINDOW)


# --------------------------------------------------------------------------
# Passenger: "Have you arrived?"
# --------------------------------------------------------------------------


class ArrivalAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    arrived: bool
    note: str | None = Field(default=None, max_length=500)


@router.post("/rides/{ride_id}/arrival")
def answer_arrival(ride_id: int, payload: ArrivalAnswer, background_tasks: BackgroundTasks,
                   current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    ride = db.get(Ride, ride_id)
    request = db.get(RideRequest, ride.request_id) if ride else None
    if ride is None or request is None or request.passenger_user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Trip not found.")
    if ride.passenger_arrived is not None:
        raise HTTPException(status_code=409, detail="You've already answered for this trip.")
    if not asks_arrival(ride):
        raise HTTPException(status_code=409, detail="This trip can't be confirmed any more. "
                                                    "Contact EkiMove support if something went wrong.")
    ride.passenger_arrived = payload.arrived
    ride.passenger_answered_at = _now()
    if payload.arrived:
        _audit(db, current_user.id, "ride.passenger_arrived", ride.id, "Passenger confirmed they arrived.")
        if ride.completion_check == "held":
            release_hold(db, ride, current_user.id, "The passenger confirmed they arrived.")
    else:
        why = "The passenger says they did not arrive."
        if payload.note:
            why += f" They said: {payload.note.strip()}"
        hold_earning(db, ride, why, current_user.id)
        db.add(Incident(ride_id=ride.id, reporter_user_id=current_user.id, severity="medium",
                        description=f"Trip #{ride.id} ({request.origin_text} to {request.destination_text}): {why}"))
    db.commit()
    if payload.arrived:
        pay_now_if_due(background_tasks, db, ride)
    return {"ride_id": ride.id, "passenger_arrived": ride.passenger_arrived,
            "message": "Thanks for confirming." if payload.arrived else
            "Sorry about that. We've held the driver's payment and our team will contact you."}


# --------------------------------------------------------------------------
# Staff: review held trips
# --------------------------------------------------------------------------


class HoldDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str = Field(min_length=3, max_length=500)


def _hold_row(db: Session, ride: Ride) -> dict:
    request = db.get(RideRequest, ride.request_id)
    driver = db.get(Driver, ride.driver_id)
    driver_user = db.get(User, driver.user_id) if driver else None
    passenger = db.get(User, request.passenger_user_id) if request else None
    hold = _trip_entry(db, ride, "hold")
    return {
        "ride_id": ride.id,
        "route": f"{request.origin_text} → {request.destination_text}" if request else None,
        "fare": str(money(ride.agreed_fare)),
        "held_amount": str(money(-hold.amount)) if hold else "0.00",
        "driver_name": driver_user.full_name if driver_user else None,
        "driver_phone": driver_user.phone if driver_user else None,
        "passenger_name": passenger.full_name if passenger else None,
        "passenger_phone": passenger.phone if passenger else None,
        "note": ride.completion_note,
        "distance_m": ride.completion_distance_m,
        "passenger_arrived": ride.passenger_arrived,
        "started_at": _utc(ride.started_at).isoformat() if ride.started_at else None,
        "completed_at": _utc(ride.completed_at).isoformat() if ride.completed_at else None,
    }


@router.get("/admin/trip-holds")
def list_trip_holds(db: Session = Depends(get_db), _staff: User = Depends(require_staff("finance"))) -> dict:
    release_due_holds(db)
    rides = db.scalars(select(Ride).where(Ride.completion_check == "held").order_by(Ride.completed_at.desc())).all()
    return {"holds": [_hold_row(db, ride) for ride in rides]}


def _held_ride(db: Session, ride_id: int) -> Ride:
    ride = db.get(Ride, ride_id)
    if ride is None or ride.completion_check != "held":
        raise HTTPException(status_code=404, detail="No held earning for this trip.")
    return ride


@router.post("/admin/trip-holds/{ride_id}/release")
def staff_release_hold(ride_id: int, payload: HoldDecision, background_tasks: BackgroundTasks,
                       db: Session = Depends(get_db), staff: User = Depends(require_staff("finance"))) -> dict:
    ride = _held_ride(db, ride_id)
    release_hold(db, ride, staff.id, f"Released by staff: {payload.note}")
    db.commit()
    paying = pay_now_if_due(background_tasks, db, ride)
    return {"ride_id": ride.id, "completion_check": ride.completion_check, "paying_now": paying}


@router.post("/admin/trip-holds/{ride_id}/reverse")
def staff_reverse_hold(ride_id: int, payload: HoldDecision, db: Session = Depends(get_db),
                       staff: User = Depends(require_staff("finance"))) -> dict:
    """The trip didn't happen as recorded: the driver isn't paid for it.
    Any refund to the passenger is recorded separately under Refunds."""
    ride = _held_ride(db, ride_id)
    ride.completion_check = "reversed"
    _audit(db, staff.id, "ride.earning_reversed", ride.id, f"Not paid to the driver: {payload.note}")
    db.commit()
    return {"ride_id": ride.id, "completion_check": ride.completion_check,
            "held_amount": str(money(-(_trip_entry(db, ride, "hold").amount))) if _trip_entry(db, ride, "hold")
            else "0.00"}
