"""The passenger's live location, shown to their driver until pickup.

While the driver is on the way (ride "assigned" or "driver_arriving"), the
passenger's phone sends its position every few seconds. Only the latest
position is kept, on the ride itself, and only the assigned driver sees it.
It is erased the moment the trip starts, is cancelled or ends.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import get_db
from app.models import Ride, RideRequest, User
from app.pins import meters_between

router = APIRouter(prefix="/api/v1", tags=["passenger location"])

BEFORE_PICKUP = ("assigned", "driver_arriving")
FRESH = timedelta(minutes=2)          # older than this, the driver sees nothing
MIN_WRITE_SECONDS = 8                 # don't write more often than this...
MIN_WRITE_METRES = 15                 # ...unless the passenger moved this far
MOVED_AWAY_METRES = 300               # warn the driver past this distance from the pickup
SHARE_EVERY_SECONDS = 10              # how often the passenger's phone sends


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def clear_passenger_location(ride: Ride) -> None:
    ride.passenger_latitude = ride.passenger_longitude = ride.passenger_accuracy_m = None
    ride.passenger_location_at = None


def passenger_location_for_driver(db: Session, ride: Ride, request: RideRequest) -> dict | None:
    """What the assigned driver sees, or None when not shared or stale."""
    from app.points import request_point  # avoid an import cycle

    if ride.status not in BEFORE_PICKUP or ride.passenger_latitude is None:
        return None
    at = _utc(ride.passenger_location_at)
    if at is None or datetime.now(timezone.utc) - at > FRESH:
        return None
    view = {"latitude": ride.passenger_latitude, "longitude": ride.passenger_longitude,
            "accuracy_m": ride.passenger_accuracy_m, "updated_at": at.isoformat(),
            "from_pickup_m": None, "moved_away": False}
    pickup = request_point(db, request, "origin")
    if pickup.get("latitude") is not None and pickup.get("longitude") is not None:
        distance = round(meters_between(ride.passenger_latitude, ride.passenger_longitude,
                                        pickup["latitude"], pickup["longitude"]))
        view["from_pickup_m"] = distance
        view["moved_away"] = distance > MOVED_AWAY_METRES
    return view


class PassengerPosition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy_m: float | None = Field(default=None, ge=0, le=100000)


def _my_ride(db: Session, ride_id: int, user: User) -> Ride:
    ride = db.get(Ride, ride_id)
    request = db.get(RideRequest, ride.request_id) if ride else None
    if ride is None or request is None or request.passenger_user_id != user.id:
        raise HTTPException(status_code=404, detail="Trip not found.")
    return ride


@router.post("/rides/{ride_id}/passenger-location")
def share_location(ride_id: int, payload: PassengerPosition, current_user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> dict:
    ride = _my_ride(db, ride_id, current_user)
    if ride.status not in BEFORE_PICKUP:
        if ride.passenger_latitude is not None:
            clear_passenger_location(ride)
            db.commit()
        return {"sharing": False}
    now = datetime.now(timezone.utc)
    last = _utc(ride.passenger_location_at)
    moved = (ride.passenger_latitude is None or
             meters_between(ride.passenger_latitude, ride.passenger_longitude,
                            payload.latitude, payload.longitude) >= MIN_WRITE_METRES)
    if last is None or moved or (now - last).total_seconds() >= MIN_WRITE_SECONDS:
        ride.passenger_latitude, ride.passenger_longitude = payload.latitude, payload.longitude
        ride.passenger_accuracy_m = round(payload.accuracy_m) if payload.accuracy_m is not None else None
        ride.passenger_location_at = now
        db.commit()
    return {"sharing": True, "next_check": SHARE_EVERY_SECONDS}


@router.delete("/rides/{ride_id}/passenger-location")
def stop_sharing(ride_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    ride = _my_ride(db, ride_id, current_user)
    clear_passenger_location(ride)
    db.commit()
    return {"sharing": False}
