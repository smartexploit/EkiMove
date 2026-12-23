"""Private trips arranged by chatting with a driver.

Admin ticks the drivers that private-car passengers can see. A passenger messages one (if they're not on a
trip) about any date, time and destination. They chat in the app; the driver sends an offer with a date, time
and price; the passenger accepts and pays in the app, which books a one-car private trip with a ticket, so the
money and the protection stay with EkiMove. Phone numbers typed into the chat are hidden.
"""
from __future__ import annotations

import re
from datetime import timedelta
from decimal import Decimal

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import travel
from app.accounts import ACTIVE_RIDE_STATUSES
from app.auth import get_current_user, require_staff
from app.database import get_db
from app.driver_applications import vehicle_name
from app.models import (Driver, PrivateRequest, PrivateRequestMessage, Ride, TravelBooking, TravelDeparture, User,
                        Vehicle)
from app.private_hire import HIRE_SEATS, _vehicle_busy, _when


def _busy(db: Session, req: PrivateRequest, car_id: int, when, driver_id: int) -> bool:
    """A car ride needs the driver free for a few hours; a travel trip, for the day around it."""
    if req.kind == "ride":
        from app.hourly_hire import LOCAL_RIDE_HOURS, driver_free  # avoid an import cycle
        return not driver_free(db, driver_id, when, LOCAL_RIDE_HOURS)
    return _vehicle_busy(db, car_id, when, driver_id)

router = APIRouter(prefix="/api/v1", tags=["private requests"])

OPEN_STATUSES = ("open", "offered")
MAX_OPEN_REQUESTS = 3              # per passenger, so drivers aren't flooded
MAX_MESSAGES = 200                 # per request
MIN_OFFER_NOTICE = timedelta(hours=3)
LOCAL_OFFER_NOTICE = timedelta(hours=1)   # car rides in Ekiti can be offered for sooner
PHONE = re.compile(r"(?:\+?234|0)[\s\-.]*[789][\s\-.]*[01](?:[\s\-.]*\d){8}|\b\d(?:[\s\-.]*\d){9,}")


def hide_numbers(text: str) -> str:
    """Keep the trip on the app: phone numbers in chat are hidden."""
    return PHONE.sub("[number hidden]", text)


def _clean(text: str | None, limit: int) -> str:
    return " ".join(str(text or "").split())[:limit]


def _first(user: User | None) -> str:
    return (user.full_name or "EkiMove user").split()[0] if user else "EkiMove user"


def driver_car(db: Session, driver: Driver) -> Vehicle | None:
    return db.scalar(select(Vehicle).where(Vehicle.driver_id == driver.id, Vehicle.is_approved.is_(True),
                                           Vehicle.vehicle_type.in_(("car", "standard")))
                     .order_by(Vehicle.capacity.desc(), Vehicle.id))


def on_trip(db: Session, driver: Driver) -> bool:
    """Driving a ride right now, or on the road with a travel trip."""
    if db.scalar(select(Ride.id).where(Ride.driver_id == driver.id, Ride.status.in_(ACTIVE_RIDE_STATUSES))
                 .limit(1)) is not None:
        return True
    return db.scalar(select(TravelDeparture.id).where(TravelDeparture.driver_id == driver.id,
                                                      TravelDeparture.status == "departed").limit(1)) is not None


def listed_drivers(db: Session) -> list[tuple[Driver, User, Vehicle]]:
    rows = db.execute(select(Driver, User).join(User, User.id == Driver.user_id).where(
        Driver.private_listed.is_(True), Driver.verification_status == "approved", User.is_active.is_(True))).all()
    out = []
    for driver, user in rows:
        car = driver_car(db, driver)
        if car is not None:
            out.append((driver, user, car))
    return out


def _driver_card(db: Session, driver: Driver, user: User, car: Vehicle) -> dict:
    from app.trips import rating_summary  # avoid an import cycle
    rating = rating_summary(db, user.id)
    return {"driver_id": driver.id, "first_name": _first(user), "rating": rating["average"],
            "ratings": rating["count"], "vehicle_name": vehicle_name(car), "seats": car.capacity,
            "available": not on_trip(db, driver)}


def request_view(db: Session, req: PrivateRequest, viewer: User | None) -> dict:
    driver = db.get(Driver, req.driver_id)
    driver_user = db.get(User, driver.user_id) if driver else None
    passenger = db.get(User, req.passenger_user_id)
    car = driver_car(db, driver) if driver else None
    messages = db.scalars(select(PrivateRequestMessage).where(PrivateRequestMessage.request_id == req.id)
                          .order_by(PrivateRequestMessage.id)).all()
    return {
        "id": req.id, "kind": req.kind, "status": req.status, "origin": req.origin, "destination": req.destination,
        "wanted_at": travel._iso(req.wanted_at), "seats": req.seats,
        "driver": {"driver_id": req.driver_id, "first_name": _first(driver_user),
                   "vehicle_name": vehicle_name(car) if car else None},
        "passenger": {"first_name": _first(passenger)},
        "offer": (None if req.offer_price is None else {
            "price": str(travel._money(req.offer_price)), "departs_at": travel._iso(req.offer_departs_at),
            "pickup": req.offer_pickup}),
        "booking_id": req.booking_id,
        "messages": [{"id": m.id, "body": m.body, "created_at": travel._iso(m.created_at),
                      "mine": viewer is not None and m.sender_user_id == viewer.id,
                      "from": ("EkiMove" if m.sender_user_id is None else
                               "driver" if driver_user and m.sender_user_id == driver_user.id else "passenger")}
                     for m in messages],
        "created_at": travel._iso(req.created_at),
    }


def _say(db: Session, req: PrivateRequest, sender: User | None, body: str) -> None:
    count = db.scalar(select(func.count(PrivateRequestMessage.id)).where(PrivateRequestMessage.request_id == req.id))
    if count >= MAX_MESSAGES:
        raise HTTPException(status_code=409, detail="This chat is full. Start a new request.")
    db.add(PrivateRequestMessage(request_id=req.id, sender_user_id=sender.id if sender else None,
                                 body=hide_numbers(body)))
    req.updated_at = travel._now()


# Passengers -----------------------------------------------------------------------------------------------

@router.get("/travel/drivers")
def private_drivers(db: Session = Depends(get_db)) -> dict:
    enabled = travel.travel_options(db)["private"]
    cards = [_driver_card(db, d, u, c) for d, u, c in listed_drivers(db)] if enabled else []
    cards.sort(key=lambda c: (not c["available"], -(c["rating"] or 0)))
    return {"enabled": bool(enabled and cards), "drivers": cards}


class RequestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    driver_id: int
    origin: str = Field(default="Ado-Ekiti", min_length=2, max_length=80)
    destination: str = Field(min_length=2, max_length=120)
    wanted_at: str = Field(max_length=40)
    seats: int = Field(default=1, ge=1, le=HIRE_SEATS)
    message: str = Field(default="", max_length=600)
    kind: Literal["travel", "ride"] = "travel"


def _passenger_request(db: Session, request_id: int, user: User) -> PrivateRequest:
    req = db.get(PrivateRequest, request_id)
    if req is None or req.passenger_user_id != user.id:
        raise HTTPException(status_code=404, detail="Request not found.")
    return req


@router.post("/travel/private-requests", status_code=201)
def create_request(payload: RequestIn, current_user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> dict:
    from datetime import datetime
    if current_user.role not in ("passenger", "driver"):
        raise HTTPException(status_code=403, detail="Use a passenger account to request a trip.")
    if payload.kind == "travel" and not travel.travel_options(db)["private"]:
        raise HTTPException(status_code=409, detail="Private cars aren't available right now.")
    try:
        wanted = _when(datetime.fromisoformat(str(payload.wanted_at)))
    except ValueError:
        raise HTTPException(status_code=422, detail="Choose the date and time you want to leave.") from None
    now = travel._now()
    if wanted < now + timedelta(hours=1) or wanted > now + timedelta(days=60):
        raise HTTPException(status_code=422, detail="Choose a time from 1 hour to 60 days from now.")
    driver = db.get(Driver, payload.driver_id)
    found = next(((d, u, c) for d, u, c in listed_drivers(db) if d.id == payload.driver_id), None)
    if driver is None or found is None:
        raise HTTPException(status_code=404, detail="That driver isn't taking private requests.")
    if found[0].user_id == current_user.id:
        raise HTTPException(status_code=409, detail="You can't request a trip from yourself.")
    if on_trip(db, driver):
        raise HTTPException(status_code=409, detail=f"{_first(found[1])} is on a trip right now. "
                                                    "Try another driver, or message them later.")
    if payload.seats > found[2].capacity:
        raise HTTPException(status_code=422, detail=f"This car takes {found[2].capacity} passengers at most.")
    open_count = db.scalar(select(func.count(PrivateRequest.id)).where(
        PrivateRequest.passenger_user_id == current_user.id, PrivateRequest.status.in_(OPEN_STATUSES)))
    if open_count >= MAX_OPEN_REQUESTS:
        raise HTTPException(status_code=409, detail="You have 3 open requests. Book or cancel one first.")
    destination = _clean(payload.destination, 120)
    req = PrivateRequest(passenger_user_id=current_user.id, driver_id=driver.id,
                         origin=_clean(payload.origin, 80) or "Ado-Ekiti", destination=destination,
                         wanted_at=wanted, seats=payload.seats, status="open", updated_at=now, kind=payload.kind)
    db.add(req)
    db.flush()
    note = _clean(payload.message, 600)
    what = "a car" if payload.kind == "ride" else "a private car"
    _say(db, req, current_user, note or f"Hello, I'd like {what} to {destination} for {payload.seats} "
                                        f"{'person' if payload.seats == 1 else 'people'}.")
    travel._audit(db, current_user.id, "travel.private_request_created", "private_request", req.id,
                  f"To {destination}.")
    from app import notifications  # avoid an import cycle

    notifications.admin_new_private_request(db, req, current_user, found[1].full_name or "a driver")
    travel._notify(db, found[1].id, "New car ride request" if payload.kind == "ride" else "New private trip request",
                   f"{_first(current_user)} wants {what} to {destination}. Reply in Travel trips.",
                   url="/driver/travel")
    db.commit()
    return request_view(db, req, current_user)


@router.get("/travel/private-requests")
def my_requests(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    _tidy(db)
    rows = db.scalars(select(PrivateRequest).where(PrivateRequest.passenger_user_id == current_user.id)
                      .order_by(PrivateRequest.id.desc()).limit(20)).all()
    return [request_view(db, r, current_user) for r in rows]


class MessageIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str = Field(min_length=1, max_length=600)


@router.post("/travel/private-requests/{request_id}/messages", status_code=201)
def passenger_message(request_id: int, payload: MessageIn, current_user: User = Depends(get_current_user),
                      db: Session = Depends(get_db)) -> dict:
    req = _passenger_request(db, request_id, current_user)
    if req.status not in OPEN_STATUSES:
        raise HTTPException(status_code=409, detail="This request is closed.")
    body = _clean(payload.body, 600)
    if not body:
        raise HTTPException(status_code=422, detail="Type a message.")
    _say(db, req, current_user, body)
    driver = db.get(Driver, req.driver_id)
    travel._notify(db, driver.user_id, f"Message from {_first(current_user)}", hide_numbers(body)[:140],
                   url="/driver/travel")
    from app import notifications  # avoid an import cycle

    notifications.admin_chat(db, f"Driver request #{req.id} chat", f"private-{req.id}", current_user, body,
                             "/admin/travel")
    db.commit()
    return request_view(db, req, current_user)


@router.post("/travel/private-requests/{request_id}/cancel")
def cancel_request(request_id: int, current_user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> dict:
    req = _passenger_request(db, request_id, current_user)
    if req.status not in OPEN_STATUSES:
        raise HTTPException(status_code=409, detail="This request is closed.")
    req.status = "cancelled"
    _say(db, req, None, "The passenger cancelled this request.")
    db.commit()
    return request_view(db, req, current_user)


def _offer_departure(db: Session, req: PrivateRequest) -> TravelDeparture:
    """The agreed trip as a departure, not saved: what the booking form shows and books."""
    driver = db.get(Driver, req.driver_id)
    car = driver_car(db, driver) if driver else None
    if car is None:
        raise HTTPException(status_code=409, detail="This driver has no approved car right now.")
    price = travel._money(req.offer_price)
    if req.kind == "ride":
        # A car ride in Ekiti: paid in full, refundable up to 2 hours before.
        return TravelDeparture(
            origin=req.origin, pickup_spot=req.offer_pickup or "Agreed with your driver in the chat",
            destination=req.destination, departs_at=req.offer_departs_at,
            seats_total=max(1, min(car.capacity, HIRE_SEATS)), price_per_seat=price, private_price=price,
            sell_seats=False, allow_deposit=False, deposit_percent=100, balance_due_hours=0, refund_cutoff_hours=2,
            driver_id=driver.id, vehicle_id=car.id, status="open", private_request_id=req.id, local_ride=True,
            notes="Car ride agreed in the EkiMove app chat.")
    return TravelDeparture(
        origin=req.origin, pickup_spot=req.offer_pickup or "Agreed with your driver in the chat",
        destination=req.destination, departs_at=req.offer_departs_at, seats_total=max(1, min(car.capacity, HIRE_SEATS)),
        price_per_seat=price, private_price=price, sell_seats=False, allow_deposit=True, deposit_percent=30,
        balance_due_hours=0, refund_cutoff_hours=24, driver_id=driver.id, vehicle_id=car.id, status="open",
        private_request_id=req.id, notes="Private trip agreed in the EkiMove app chat.",
    )


@router.get("/travel/private-requests/{request_id}/offer")
def offer_trip(request_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    req = _passenger_request(db, request_id, current_user)
    if req.status != "offered":
        raise HTTPException(status_code=409, detail="There's no offer to accept yet.")
    dep = _offer_departure(db, req)
    view = travel.departure_view(db, dep)
    busy = _busy(db, req, dep.vehicle_id, travel._aware(dep.departs_at), dep.driver_id)
    view.update(id=f"offer-{req.id}", private_available=not busy, shared_available=False, bookable=not busy)
    return {"available": not busy, "departure": view}


class AcceptIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    seats: int = Field(ge=1, le=HIRE_SEATS)
    traveller_names: list[str] = Field(min_length=1, max_length=HIRE_SEATS)
    payment_option: str = "full"
    matric_number: str | None = Field(default=None, max_length=40)
    kin_phone: str | None = Field(default=None, max_length=20)
    share_with_school: bool = False
    email: str | None = Field(default=None, max_length=254)


@router.post("/travel/private-requests/{request_id}/book", status_code=201)
def accept_offer(request_id: int, payload: AcceptIn, current_user: User = Depends(get_current_user),
                 db: Session = Depends(get_db)) -> dict:
    req = _passenger_request(db, request_id, current_user)
    req = db.scalar(select(PrivateRequest).where(PrivateRequest.id == req.id).with_for_update())
    if req.status != "offered":
        raise HTTPException(status_code=409, detail="There's no offer to accept.")
    dep = _offer_departure(db, req)
    when = travel._aware(dep.departs_at)
    if travel._now() >= travel.booking_closes(dep):
        raise HTTPException(status_code=409, detail="This offer's time has passed. Ask the driver for a new one.")
    if _busy(db, req, dep.vehicle_id, when, dep.driver_id):
        raise HTTPException(status_code=409, detail="The driver has been booked for another trip at that time. "
                                                    "Ask them for a new time.")
    dep.created_by_user_id = current_user.id
    db.add(dep)
    db.flush()
    result = travel.book_seats(travel.BookingIn(departure_id=dep.id, trip_type="private", pickup_mode="spot",
                                                **payload.model_dump()), current_user, db)
    req.status, req.booking_id = "booked", result["booking"]["id"]
    # Nobody else can book this car-trip: it isn't on the public timetable.
    _say(db, req, None, "Booked in the app. The ticket was emailed to the passenger, who pays in the app to "
                        "keep the trip.")
    driver = db.get(Driver, req.driver_id)
    travel._notify(db, driver.user_id, "Private trip booked",
                   f"{_first(current_user)} booked your offer to {req.destination}.", url="/driver/travel")
    db.commit()
    return result


def reopen_lapsed(db: Session) -> bool:
    """A booked offer whose booking expired or was cancelled goes back to 'offered'."""
    changed = False
    rows = db.scalars(select(PrivateRequest).where(PrivateRequest.status == "booked",
                                                   PrivateRequest.booking_id.is_not(None))).all()
    for req in rows:
        booking = db.get(TravelBooking, req.booking_id)
        if booking is not None and booking.status in ("expired", "cancelled"):
            req.status, req.booking_id = "offered", None
            changed = True
    return changed


def _tidy(db: Session) -> None:
    """Free unpaid or cancelled offers before showing requests."""
    travel.expire_holds(db)
    from app.private_hire import cancel_empty_hires
    if reopen_lapsed(db) | cancel_empty_hires(db):
        db.commit()


# Drivers --------------------------------------------------------------------------------------------------

def _driver_request(db: Session, request_id: int, user: User) -> tuple[PrivateRequest, Driver]:
    driver = db.scalar(select(Driver).where(Driver.user_id == user.id))
    req = db.get(PrivateRequest, request_id)
    if driver is None or req is None or req.driver_id != driver.id:
        raise HTTPException(status_code=404, detail="Request not found.")
    return req, driver


@router.get("/driver/private-requests")
def driver_requests(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    _tidy(db)
    driver = db.scalar(select(Driver).where(Driver.user_id == current_user.id))
    if driver is None:
        return []
    rows = db.scalars(select(PrivateRequest).where(PrivateRequest.driver_id == driver.id)
                      .order_by(PrivateRequest.id.desc()).limit(30)).all()
    return [request_view(db, r, current_user) for r in rows]


@router.post("/driver/private-requests/{request_id}/messages", status_code=201)
def driver_message(request_id: int, payload: MessageIn, current_user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> dict:
    req, _driver = _driver_request(db, request_id, current_user)
    if req.status not in OPEN_STATUSES:
        raise HTTPException(status_code=409, detail="This request is closed.")
    body = _clean(payload.body, 600)
    if not body:
        raise HTTPException(status_code=422, detail="Type a message.")
    _say(db, req, current_user, body)
    travel._notify(db, req.passenger_user_id, f"Message from {_first(current_user)}, your driver",
                   hide_numbers(body)[:140], url="/travel")
    from app import notifications  # avoid an import cycle

    notifications.admin_chat(db, f"Driver request #{req.id} chat", f"private-{req.id}", current_user, body,
                             "/admin/travel")
    db.commit()
    return request_view(db, req, current_user)


class OfferIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    departs_at: str = Field(max_length=40)
    price: Decimal = Field(gt=0, le=5_000_000)
    pickup: str = Field(default="", max_length=160)


@router.post("/driver/private-requests/{request_id}/offer")
def send_offer(request_id: int, payload: OfferIn, current_user: User = Depends(get_current_user),
               db: Session = Depends(get_db)) -> dict:
    from datetime import datetime
    req, driver = _driver_request(db, request_id, current_user)
    if req.status not in OPEN_STATUSES:
        raise HTTPException(status_code=409, detail="This request is closed.")
    try:
        when = _when(datetime.fromisoformat(str(payload.departs_at)))
    except ValueError:
        raise HTTPException(status_code=422, detail="Choose the date and time of the trip.") from None
    notice = LOCAL_OFFER_NOTICE if req.kind == "ride" else MIN_OFFER_NOTICE
    if when < travel._now() + notice:
        raise HTTPException(status_code=422, detail=f"Offer a time at least {int(notice.total_seconds() // 3600)} "
                                                    f"hour{'s' if notice > timedelta(hours=1) else ''} from now, so "
                                                    "the passenger has time to pay.")
    car = driver_car(db, driver)
    if car is None:
        raise HTTPException(status_code=409, detail="You need an approved car to send an offer.")
    if _busy(db, req, car.id, when, driver.id):
        raise HTTPException(status_code=409, detail="You already have a booked trip near that time.")
    req.offer_price, req.offer_departs_at = travel._money(payload.price), when
    req.offer_pickup = _clean(payload.pickup, 160) or None
    req.status = "offered"
    local = when.astimezone(travel.LAGOS).strftime("%a %d %b, %H:%M")
    _say(db, req, current_user, f"Offer: {req.origin} to {req.destination}, {local}, "
                                f"₦{int(req.offer_price):,} for the whole car"
                                + (f". Pickup: {req.offer_pickup}" if req.offer_pickup else "") + ".")
    travel._notify(db, req.passenger_user_id, "Your driver sent an offer",
                   f"₦{int(req.offer_price):,} to {req.destination}, {local}. Accept and pay in the app.",
                   url="/travel")
    db.commit()
    return request_view(db, req, current_user)


@router.post("/driver/private-requests/{request_id}/decline")
def decline_request(request_id: int, current_user: User = Depends(get_current_user),
                    db: Session = Depends(get_db)) -> dict:
    req, _driver = _driver_request(db, request_id, current_user)
    if req.status not in OPEN_STATUSES:
        raise HTTPException(status_code=409, detail="This request is closed.")
    req.status = "declined"
    _say(db, req, None, "The driver can't take this trip. Try another driver.")
    travel._notify(db, req.passenger_user_id, "Driver can't take your trip",
                   f"{_first(current_user)} can't take your trip to {req.destination}. Try another driver.",
                   url="/travel")
    db.commit()
    return request_view(db, req, current_user)


# Admin ------------------------------------------------------------------------------------------------------

@router.get("/admin/travel/private-drivers")
def admin_private_drivers(db: Session = Depends(get_db), _staff: User = Depends(require_staff("travel"))) -> list[dict]:
    rows = db.execute(select(Driver, User).join(User, User.id == Driver.user_id)
                      .where(Driver.verification_status == "approved").order_by(User.full_name)).all()
    out = []
    for driver, user in rows:
        car = driver_car(db, driver)
        if car is None:
            continue
        out.append({"driver_id": driver.id, "name": user.full_name, "phone": user.phone,
                    "vehicle_name": vehicle_name(car), "plate_number": car.plate_number,
                    "listed": driver.private_listed, "on_trip": on_trip(db, driver)})
    return out


class ListedIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    listed: bool


@router.put("/admin/travel/private-drivers/{driver_id}")
def set_listed(driver_id: int, payload: ListedIn, db: Session = Depends(get_db),
               staff: User = Depends(require_staff("travel"))) -> dict:
    driver = db.get(Driver, driver_id)
    if driver is None or driver.verification_status != "approved":
        raise HTTPException(status_code=404, detail="Driver not found.")
    driver.private_listed = payload.listed
    travel._audit(db, staff.id, "travel.private_driver_listed", "driver", driver.id,
                  "Shown to private passengers." if payload.listed else "Hidden from private passengers.")
    db.commit()
    return {"driver_id": driver.id, "listed": driver.private_listed}


@router.get("/admin/travel/private-requests")
def admin_requests(db: Session = Depends(get_db), staff: User = Depends(require_staff("travel"))) -> list[dict]:
    rows = db.scalars(select(PrivateRequest).order_by(PrivateRequest.id.desc()).limit(50)).all()
    return [request_view(db, r, staff) for r in rows]
