"""Car by the hour: a car and driver for 2 to 10 hours anywhere in Ekiti.

1. The passenger picks a start time, how many hours, and drops a pickup pin. The price is the hourly
   rate times the hours (a full day costs less per hour), plus a pickup charge when the pin is outside
   Ado-Ekiti (the driver drives there and back). Nothing is paid yet.
2. The hire is offered to one approved driver at a time (the one who has waited longest since their
   last hire, and is free then). They accept or decline within a set time (15 minutes by default);
   declining or not answering moves it to the next driver. EkiMove can also assign a driver from the
   admin. If nobody takes it before the start, it's cancelled.
3. Once a driver is assigned, the passenger pays in full with Paystack within an hour (EkiMove holds the
   money); unpaid hires are cancelled and the driver is freed. After paying they can call and chat with
   the driver.
4. On the day it runs like a private travel trip: on my way, check-in code, live tracking, SOS, and the
   driver is paid when they end the hire.

Each hire is stored as a private travel departure (hire_hours set) with one whole-car booking, so
payment, refunds, tickets, tracking and payouts are the ones travel already uses.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import travel
from app.auth import get_current_user, require_staff, require_super_admin
from app.database import get_db
from app.driver_applications import vehicle_name
from app.models import AppSetting, Driver, HireMessage, TravelBooking, TravelDeparture, User, Vehicle

router = APIRouter(prefix="/api/v1", tags=["hourly hire"])

SETTINGS_KEY = "hourly_hire"
DEFAULTS = {
    "enabled": True,
    "hourly_rate": 15000,          # Naira an hour, pickup within Ado-Ekiti
    "full_day_charged_hours": 8,   # a full day (10 hours) costs this many hours
    "km_per_hour": 15,             # driving included per hour (shown to passengers)
    "outside_per_km": 400,         # pickup outside Ado-Ekiti: per road km beyond the town (there and back)
    "accept_minutes": 15,          # how long a driver has to accept or decline
    "min_notice_hours": 2,
}
DURATIONS = (1, 2, 3, 4, 6, 10)
FULL_DAY = 10
TOWN_RADIUS_KM = 10                # pins within this of Ado-Ekiti's centre have no pickup charge
MAX_PICKUP_KM = 90                 # Ekiti only
MAX_AHEAD = timedelta(days=30)
REFUND_CUTOFF_HOURS = 6
BUFFER = timedelta(hours=1)        # free time a driver needs around another trip
PAY_WINDOW = timedelta(hours=1)    # time to pay once a driver is assigned
STOP_LOOKING = timedelta(minutes=30)  # no driver this close to the start: cancel
TRAVEL_TRIP_HOURS = 8              # how long an ordinary travel trip keeps a driver away


def hire_settings(db: Session) -> dict:
    out = dict(DEFAULTS)
    row = db.get(AppSetting, SETTINGS_KEY)
    if row is not None:
        try:
            saved = json.loads(row.value)
            out.update({k: type(DEFAULTS[k])(saved[k]) for k in DEFAULTS if k in saved})
        except (ValueError, TypeError):
            pass
    return out


def charged_hours(hours: int, settings: dict) -> int:
    return settings["full_day_charged_hours"] if hours == FULL_DAY else hours


def pickup_charge(lat: float, lng: float, settings: dict) -> tuple[Decimal, float]:
    """The extra for a pickup outside Ado-Ekiti, and the road km beyond the town it covers."""
    straight = travel._km_from_ado(lat, lng)
    if straight > MAX_PICKUP_KM:
        raise HTTPException(status_code=422, detail="Car by the hour is for pickups in Ekiti. Check your pin, "
                                                    "or call EkiMove.")
    if straight <= TOWN_RADIUS_KM:
        return Decimal("0.00"), 0.0
    extra = (Decimal(str(straight)) - TOWN_RADIUS_KM) * travel.ROAD_FACTOR
    return travel._round_up_100(extra * settings["outside_per_km"]), round(float(extra), 1)


def quote(hours: int, lat: float, lng: float, settings: dict) -> dict:
    if hours not in DURATIONS:
        raise HTTPException(status_code=422, detail="Choose 1, 2, 3, 4, 6 or 10 hours.")
    charged = charged_hours(hours, settings)
    hire = travel._money(Decimal(settings["hourly_rate"]) * charged)
    pickup, extra_km = pickup_charge(lat, lng, settings)
    return {"hours": hours, "charged_hours": charged, "hourly_rate": str(travel._money(settings["hourly_rate"])),
            "hire_price": str(hire), "pickup_fee": str(pickup), "pickup_extra_km": extra_km,
            "total": str(hire + pickup), "km_included": settings["km_per_hour"] * hours}


LOCAL_RIDE_HOURS = 3               # how long a car ride agreed in the chat keeps a driver busy


def _ends(dep: TravelDeparture) -> datetime:
    hours = dep.hire_hours or (LOCAL_RIDE_HOURS if dep.local_ride else TRAVEL_TRIP_HOURS)
    return travel._aware(dep.departs_at) + timedelta(hours=hours)


def driver_free(db: Session, driver_id: int, start: datetime, hours: int, skip_id: int | None = None) -> bool:
    """No other trip (with bookings) or hire offer overlaps this time, with an hour either side."""
    end = start + timedelta(hours=hours)
    others = db.scalars(select(TravelDeparture).where(
        (TravelDeparture.driver_id == driver_id) | (TravelDeparture.hire_offer_driver_id == driver_id),
        TravelDeparture.status.in_(("open", "closed", "departed")),
        TravelDeparture.departs_at < end + BUFFER,
        TravelDeparture.departs_at > start - BUFFER - timedelta(hours=TRAVEL_TRIP_HOURS))).all()
    for dep in others:
        if dep.id == skip_id:
            continue
        if travel._aware(dep.departs_at) - BUFFER < end and _ends(dep) + BUFFER > start:
            if dep.status == "departed" or dep.hire_offer_driver_id == driver_id or travel._has_booking(db, dep.id):
                return False
    return True


def listed_drivers(db: Session) -> list[tuple[Driver, Vehicle]]:
    rows = db.execute(select(Driver, Vehicle).join(Vehicle, Vehicle.driver_id == Driver.id)
                      .join(User, User.id == Driver.user_id)
                      .where(Driver.hire_listed.is_(True), Driver.verification_status == "approved",
                             User.is_active.is_(True), Vehicle.is_approved.is_(True), Vehicle.vehicle_type.in_(("car", "standard")))
                      .order_by(Driver.id, Vehicle.id)).all()
    seen, out = set(), []
    for driver, vehicle in rows:
        if driver.id not in seen:
            seen.add(driver.id)
            out.append((driver, vehicle))
    return out


def _declined(dep: TravelDeparture) -> set[int]:
    try:
        return set(json.loads(dep.hire_declined or "[]"))
    except ValueError:
        return set()


def offer_next(db: Session, dep: TravelDeparture) -> None:
    """Offer the hire to the next free driver (longest wait since their last hire), or cancel it."""
    settings = hire_settings(db)
    declined = _declined(dep)
    start = travel._aware(dep.departs_at)
    choices = []
    for driver, _vehicle in listed_drivers(db):
        if driver.id in declined or not driver_free(db, driver.id, start, dep.hire_hours, skip_id=dep.id):
            continue
        last = db.scalar(select(func.max(TravelDeparture.departs_at)).where(
            TravelDeparture.driver_id == driver.id, TravelDeparture.hire_hours.is_not(None)))
        choices.append((travel._aware(last) if last else datetime.min.replace(tzinfo=timezone.utc), driver.id, driver))
    if not choices or travel._now() >= start - STOP_LOOKING:
        _no_driver(db, dep)
        return
    choices.sort(key=lambda c: (c[0], c[1]))
    driver = choices[0][2]
    minutes = settings["accept_minutes"]
    expires = travel._now() + timedelta(minutes=minutes)
    dep.hire_status, dep.hire_offer_driver_id, dep.hire_offer_expires_at = "offered", driver.id, expires
    user = db.get(User, driver.user_id)
    if user is not None:
        travel._notify(db, user.id, "Car hire request",
                       f"{dep.hire_hours} hour{'' if dep.hire_hours == 1 else 's'} from {_when_text(dep)}. Accept or decline within {minutes} minutes.",
                       url="/driver/travel")


def _passenger_booking(db: Session, dep: TravelDeparture) -> TravelBooking | None:
    return db.scalar(select(TravelBooking).where(TravelBooking.departure_id == dep.id).order_by(TravelBooking.id).limit(1))


def _no_driver(db: Session, dep: TravelDeparture) -> None:
    dep.hire_status, dep.hire_offer_driver_id, dep.hire_offer_expires_at = "no_driver", None, None
    travel._set_status(db, dep, "cancelled", None)
    booking = _passenger_booking(db, dep)
    if booking is not None:
        travel._notify(db, booking.user_id, "No driver for your car hire",
                       f"Sorry, no driver could take your {dep.hire_hours}-hour hire on {_when_text(dep)}. "
                       "Nothing was charged. Please try another time, or call EkiMove.", url="/hire")
    travel._audit(db, None, "hire.no_driver", "travel_departure", dep.id, "No driver could take the hire.")


def confirm_driver(db: Session, dep: TravelDeparture, driver: Driver, vehicle: Vehicle, by_admin: User | None) -> None:
    """The hire has its driver: the passenger now has a short time to pay."""
    now = travel._now()
    start = travel._aware(dep.departs_at)
    dep.driver_id, dep.vehicle_id = driver.id, vehicle.id
    dep.seats_total = max(1, min(4, vehicle.capacity, dep.seats_total))
    dep.hire_status, dep.hire_offer_driver_id, dep.hire_offer_expires_at = "accepted", None, None
    dep.hire_pay_by = max(now + timedelta(minutes=15), min(now + PAY_WINDOW, start - timedelta(minutes=15)))
    user = db.get(User, driver.user_id)
    first = (user.full_name or "Your driver").split()[0] if user else "Your driver"
    booking = _passenger_booking(db, dep)
    if booking is not None:
        pay_by = f"{dep.hire_pay_by.astimezone(travel.LAGOS):%I:%M %p}".lstrip("0")
        travel._notify(db, booking.user_id, "A driver is ready: pay to confirm",
                       f"{first} will drive you for {dep.hire_hours} hour{'' if dep.hire_hours == 1 else 's'} from {_when_text(dep)}. "
                       f"Pay {travel._naira(travel.due_now(booking))} with Paystack by {pay_by} to confirm.", url="/hire")
    if by_admin is not None and user is not None:
        travel._notify(db, user.id, "EkiMove gave you a car hire",
                       f"{dep.hire_hours} hour{'' if dep.hire_hours == 1 else 's'} from {_when_text(dep)}. See Travel trips.", url="/driver/travel")


def _when_text(dep: TravelDeparture) -> str:
    return f"{travel._aware(dep.departs_at).astimezone(travel.LAGOS):%a %d %b, %I:%M %p}".replace(" 0", " ")


def pending_hire_count(db: Session, driver_id: int) -> int:
    return db.scalar(select(func.count(TravelDeparture.id)).where(
        TravelDeparture.hire_status == "offered", TravelDeparture.hire_offer_driver_id == driver_id)) or 0


def advance_hires(db: Session) -> None:
    """Move unanswered offers on, and clear offers on hires that ended (unpaid or cancelled)."""
    now = travel._now()
    changed = False
    for dep in db.scalars(select(TravelDeparture).where(
            TravelDeparture.hire_status.in_(("searching", "offered", "accepted")))).all():
        if dep.status == "completed":
            dep.hire_status = "done"
            changed = True
        elif dep.status == "cancelled":
            if dep.hire_status == "accepted" and dep.driver_id:
                driver = db.get(Driver, dep.driver_id)
                if driver is not None:
                    travel._notify(db, driver.user_id, "Car hire cancelled",
                                   f"The {dep.hire_hours}-hour hire on {_when_text(dep)} was cancelled.",
                                   url="/driver/travel")
            dep.hire_status = "cancelled"
            dep.hire_offer_driver_id = dep.hire_offer_expires_at = None
            changed = True
        elif dep.hire_status == "accepted" and dep.status in ("open", "closed") and dep.hire_pay_by \
                and travel._aware(dep.hire_pay_by) <= now:
            booking = _passenger_booking(db, dep)
            if booking is not None and booking.status == "awaiting_payment" and travel._money(booking.amount_paid) == 0:
                booking.status = "expired"
                travel._notify(db, booking.user_id, "Car hire cancelled",
                               f"Your {dep.hire_hours}-hour hire on {_when_text(dep)} wasn't paid in time, so the "
                               "driver was freed. You can book again.", url="/hire")
                travel._set_status(db, dep, "cancelled", None)   # notifies the driver on the next pass
                changed = True
        elif dep.hire_status in ("searching", "offered") and travel._now() >= travel._aware(dep.departs_at) - STOP_LOOKING:
            _no_driver(db, dep)
            changed = True
        elif dep.hire_status == "offered" and (travel._aware(dep.hire_offer_expires_at) or now) <= now:
            dep.hire_declined = json.dumps(sorted(_declined(dep) | {dep.hire_offer_driver_id}))
            offer_next(db, dep)
            changed = True
    if changed:
        db.commit()


def hire_view(db: Session, dep: TravelDeparture) -> dict:
    driver = db.get(Driver, dep.hire_offer_driver_id) if dep.hire_offer_driver_id else None
    return {"departure_id": dep.id, "hours": dep.hire_hours, "status": dep.hire_status,
            "starts_at": travel._iso(travel._aware(dep.departs_at)), "ends_at": travel._iso(_ends(dep)),
            "offer_expires_at": travel._iso(travel._aware(dep.hire_offer_expires_at)),
            "pay_by": travel._iso(travel._aware(dep.hire_pay_by)),
            "offered_to": (db.get(User, driver.user_id).full_name if driver else None)}


# Passengers -------------------------------------------------------------------------------------------------

@router.get("/hire/options")
def hire_options(db: Session = Depends(get_db)) -> dict:
    s = hire_settings(db)
    return {"enabled": bool(s["enabled"] and listed_drivers(db)), "hourly_rate": str(travel._money(s["hourly_rate"])),
            "durations": list(DURATIONS), "full_day_hours": FULL_DAY, "full_day_charged_hours": s["full_day_charged_hours"],
            "km_per_hour": s["km_per_hour"], "min_notice_hours": s["min_notice_hours"],
            "accept_minutes": s["accept_minutes"], "refund_cutoff_hours": REFUND_CUTOFF_HOURS}


class QuoteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    hours: int
    pickup_latitude: float = Field(ge=-90, le=90)
    pickup_longitude: float = Field(ge=-180, le=180)


@router.post("/hire/quote")
def hire_quote(payload: QuoteIn, db: Session = Depends(get_db)) -> dict:
    return quote(payload.hours, payload.pickup_latitude, payload.pickup_longitude, hire_settings(db))


class HireIn(QuoteIn):
    starts_at: datetime            # Nigerian time when no zone is given
    passengers: int = Field(default=1, ge=1, le=4)
    traveller_name: str | None = Field(default=None, max_length=120)
    pickup_address: str | None = Field(default=None, max_length=200)
    notes: str | None = Field(default=None, max_length=500)
    email: str | None = Field(default=None, max_length=254)


@router.post("/hire/bookings", status_code=201)
def book_hire(payload: HireIn, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    s = hire_settings(db)
    if not s["enabled"]:
        raise HTTPException(status_code=409, detail="Car by the hour isn't available right now.")
    start = (payload.starts_at.replace(tzinfo=travel.LAGOS) if payload.starts_at.tzinfo is None
             else payload.starts_at).astimezone(timezone.utc)
    now = travel._now()
    if start < now + timedelta(hours=s["min_notice_hours"]):
        raise HTTPException(status_code=422, detail=f"Book at least {s['min_notice_hours']} hours ahead. "
                                                    "Choose a later start time.")
    if start > now + MAX_AHEAD:
        raise HTTPException(status_code=422, detail="Car by the hour can be booked up to 30 days ahead.")
    price = quote(payload.hours, payload.pickup_latitude, payload.pickup_longitude, s)
    # One booking at a time, so two hires aren't offered to the same driver at once.
    db.execute(select(AppSetting.key).where(AppSetting.key == SETTINGS_KEY).with_for_update())
    if not any(driver_free(db, d.id, start, payload.hours) for d, _ in listed_drivers(db)):
        raise HTTPException(status_code=409, detail="No driver is free for that time. Try another time, or call EkiMove.")
    hire = Decimal(price["hire_price"])
    notes = (payload.notes or "").strip()
    dep = TravelDeparture(
        origin="Ado-Ekiti", pickup_spot="Your pickup pin", destination=f"Car by the hour ({payload.hours} hours)",
        drop_off="Wherever you plan, within Ekiti", departs_at=start, seats_total=4, price_per_seat=hire,
        private_price=hire, sell_seats=False, allow_deposit=False, deposit_percent=100, balance_due_hours=0,
        refund_cutoff_hours=REFUND_CUTOFF_HOURS, home_pickup_fee=Decimal(price["pickup_fee"]),
        home_pickup_per_km=Decimal("0"), home_pickup_max_km=MAX_PICKUP_KM * 2,
        notes=f"Passenger's plan: {notes}" if notes else None, status="open",
        hire_hours=payload.hours, hire_status="searching", created_by_user_id=current_user.id)
    db.add(dep)
    db.flush()
    name = (payload.traveller_name or current_user.full_name or "Passenger").strip()
    result = travel.book_seats(travel.BookingIn(
        departure_id=dep.id, seats=payload.passengers, trip_type="private",
        traveller_names=[name] + [f"{name} (guest {i})" for i in range(1, payload.passengers)],
        payment_option="full", email=payload.email, pickup_mode="home", pickup_address=payload.pickup_address,
        pickup_latitude=payload.pickup_latitude, pickup_longitude=payload.pickup_longitude), current_user, db)
    dep = db.get(TravelDeparture, dep.id)
    offer_next(db, dep)
    travel._audit(db, current_user.id, "hire.booked", "travel_departure", dep.id, f"{payload.hours} hours.")
    db.commit()
    result["hire"] = hire_view(db, dep)
    return result


@router.get("/hire/bookings")
def my_hires(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    advance_hires(db)
    rows = db.execute(select(TravelBooking, TravelDeparture)
                      .join(TravelDeparture, TravelDeparture.id == TravelBooking.departure_id)
                      .where(TravelBooking.user_id == current_user.id, TravelDeparture.hire_hours.is_not(None))
                      .order_by(TravelDeparture.departs_at.desc()).limit(20)).all()
    out = []
    for booking, dep in rows:
        view = travel.booking_view(db, booking)
        view["hire"] = hire_view(db, dep)
        view["hire"]["driver"] = driver_contact(db, dep, booking)
        out.append(view)
    return out


MAX_HOURS = 12


class AddTimeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    hours: int = Field(ge=1, le=4)


@router.post("/hire/bookings/{booking_id}/add-time")
def add_time(booking_id: int, payload: AddTimeIn, current_user: User = Depends(get_current_user),
             db: Session = Depends(get_db)) -> dict:
    """More hours on a confirmed hire, at the hourly rate. The extra is paid like the rest of the booking
    (it shows as the amount to pay on the ticket), and the driver is told."""
    booking = db.get(TravelBooking, booking_id, with_for_update=True)
    dep = db.get(TravelDeparture, booking.departure_id) if booking else None
    if booking is None or booking.user_id != current_user.id or dep is None or dep.hire_hours is None:
        raise HTTPException(status_code=404, detail="Hire not found.")
    if dep.hire_status != "accepted" or dep.status not in ("open", "closed", "departed") \
            or booking.status not in travel.ACTIVE:
        raise HTTPException(status_code=409, detail="You can add time once a driver has accepted, until the hire ends.")
    if travel._now() >= _ends(dep):
        raise HTTPException(status_code=409, detail="This hire has already ended. Book a new one.")
    hours = dep.hire_hours + payload.hours
    if hours > MAX_HOURS:
        raise HTTPException(status_code=422, detail=f"A hire can be up to {MAX_HOURS} hours. Book a new one for more.")
    if not driver_free(db, dep.driver_id, travel._aware(dep.departs_at), hours, skip_id=dep.id):
        raise HTTPException(status_code=409, detail="Your driver has another trip after this one. Call EkiMove "
                                                    "and we'll help.")
    extra = travel._money(Decimal(hire_settings(db)["hourly_rate"]) * payload.hours)
    dep.hire_hours = hours
    dep.destination = f"Car by the hour ({hours} hours)"
    dep.private_price = travel._money(dep.private_price) + extra
    dep.price_per_seat = dep.private_price
    booking.amount_total = travel._money(booking.amount_total) + extra
    if booking.status == "paid":
        booking.status = "reserved"   # part paid: the extra is now due
    driver = db.get(Driver, dep.driver_id)
    if driver is not None:
        travel._notify(db, driver.user_id, "Hire extended",
                       f"The passenger added {payload.hours} hour{'s' if payload.hours > 1 else ''}. "
                       f"The hire now runs {hours} hours.", url="/driver/travel")
    travel._audit(db, current_user.id, "hire.extended", "travel_booking", booking.id,
                  f"+{payload.hours} h, +{extra}.")
    db.commit()
    view = travel.booking_view(db, booking)
    view["hire"] = hire_view(db, dep)
    return view


CHAT_AFTER_END = timedelta(hours=6)


def driver_contact(db: Session, dep: TravelDeparture, booking: TravelBooking) -> dict | None:
    """After paying, the passenger can call their driver (and chat in the app)."""
    if booking.status not in travel.CONFIRMED or not dep.driver_id or dep.status == "cancelled":
        return None
    driver = db.get(Driver, dep.driver_id)
    user = db.get(User, driver.user_id) if driver else None
    vehicle = db.get(Vehicle, dep.vehicle_id) if dep.vehicle_id else None
    if user is None:
        return None
    return {"name": user.full_name, "phone": user.phone, "vehicle": vehicle_name(vehicle) if vehicle else None,
            "plate": vehicle.plate_number if vehicle else None}


def _chat_access(db: Session, departure_id: int, user: User) -> tuple[TravelDeparture, TravelBooking]:
    dep = db.get(TravelDeparture, departure_id)
    booking = _passenger_booking(db, dep) if dep is not None and dep.hire_hours else None
    if booking is None:
        raise HTTPException(status_code=404, detail="Hire not found.")
    driver = db.get(Driver, dep.driver_id) if dep.driver_id else None
    if user.id not in (booking.user_id, driver.user_id if driver else None):
        raise HTTPException(status_code=404, detail="Hire not found.")
    if booking.status not in travel.CONFIRMED or driver is None:
        raise HTTPException(status_code=409, detail="The chat opens once the hire is paid.")
    return dep, booking


def _messages(db: Session, dep: TravelDeparture, user: User) -> list[dict]:
    rows = db.scalars(select(HireMessage).where(HireMessage.departure_id == dep.id).order_by(HireMessage.id)).all()
    names = {}
    out = []
    for m in rows:
        if m.sender_user_id not in names:
            sender = db.get(User, m.sender_user_id)
            names[m.sender_user_id] = (sender.full_name or "").split()[0] if sender and sender.full_name else ""
        out.append({"id": m.id, "body": m.body, "mine": m.sender_user_id == user.id,
                    "sender": names[m.sender_user_id], "created_at": travel._iso(travel._aware(m.created_at))})
    return out


@router.get("/hire/{departure_id}/messages")
def hire_messages(departure_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    dep, _booking = _chat_access(db, departure_id, current_user)
    open_now = travel._now() < _ends(dep) + CHAT_AFTER_END and dep.status != "cancelled"
    return {"messages": _messages(db, dep, current_user), "open": open_now}


class ChatIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: str = Field(min_length=1, max_length=600)


@router.post("/hire/{departure_id}/messages", status_code=201)
def send_hire_message(departure_id: int, payload: ChatIn, current_user: User = Depends(get_current_user),
                      db: Session = Depends(get_db)) -> dict:
    dep, booking = _chat_access(db, departure_id, current_user)
    if travel._now() >= _ends(dep) + CHAT_AFTER_END or dep.status == "cancelled":
        raise HTTPException(status_code=409, detail="This chat has closed.")
    body = " ".join(payload.body.split())[:600]
    if not body:
        raise HTTPException(status_code=422, detail="Type a message.")
    db.add(HireMessage(departure_id=dep.id, sender_user_id=current_user.id, body=body))
    driver = db.get(Driver, dep.driver_id)
    to_driver = current_user.id == booking.user_id
    first = (current_user.full_name or "").split()[0] if current_user.full_name else "EkiMove"
    travel._notify(db, driver.user_id if to_driver else booking.user_id, f"Message from {first}", body[:140],
                   url="/driver/travel" if to_driver else "/hire")
    from app import notifications  # avoid an import cycle

    notifications.admin_chat(db, f"Car hire #{booking.id} chat", f"hire-{dep.id}", current_user, body, "/admin/travel")
    db.commit()
    return {"messages": _messages(db, dep, current_user), "open": True}


# Drivers ----------------------------------------------------------------------------------------------------

def _my_driver(db: Session, user: User) -> Driver:
    driver = db.scalar(select(Driver).where(Driver.user_id == user.id))
    if driver is None:
        raise HTTPException(status_code=403, detail="Drivers only.")
    return driver


@router.get("/driver/hire-offers")
def my_offers(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    advance_hires(db)
    driver = _my_driver(db, current_user)
    deps = db.scalars(select(TravelDeparture).where(TravelDeparture.hire_status == "offered",
                                                    TravelDeparture.hire_offer_driver_id == driver.id)).all()
    out = []
    for dep in deps:
        booking = db.scalar(select(TravelBooking).where(TravelBooking.departure_id == dep.id)
                            .order_by(TravelBooking.id).limit(1))
        out.append({**hire_view(db, dep), "pickup_address": booking.pickup_address if booking else None,
                    "pickup_map_url": travel.booking_view(db, booking).get("pickup_map_url") if booking else None,
                    "passengers": booking.seats if booking else 1, "notes": dep.notes,
                    "pay": str(travel._money(dep.private_price) + travel._money(booking.pickup_fee if booking else 0))})
    return out


def _offer(db: Session, departure_id: int, driver: Driver) -> TravelDeparture:
    dep = db.get(TravelDeparture, departure_id, with_for_update=True)
    if dep is None or dep.hire_status != "offered" or dep.hire_offer_driver_id != driver.id:
        raise HTTPException(status_code=409, detail="This hire is no longer waiting for you.")
    return dep


@router.post("/driver/hire-offers/{departure_id}/accept")
def accept_offer(departure_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    advance_hires(db)
    driver = _my_driver(db, current_user)
    dep = _offer(db, departure_id, driver)
    vehicle = next((v for d, v in listed_drivers(db) if d.id == driver.id), None)
    if vehicle is None:
        raise HTTPException(status_code=409, detail="You need an approved car listed for car hire.")
    confirm_driver(db, dep, driver, vehicle, None)
    travel._audit(db, current_user.id, "hire.accepted", "travel_departure", dep.id, f"Driver {driver.id} accepted.")
    db.commit()
    return hire_view(db, dep)


@router.post("/driver/hire-offers/{departure_id}/decline")
def decline_offer(departure_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    advance_hires(db)
    driver = _my_driver(db, current_user)
    dep = _offer(db, departure_id, driver)
    dep.hire_declined = json.dumps(sorted(_declined(dep) | {driver.id}))
    travel._audit(db, current_user.id, "hire.declined", "travel_departure", dep.id, f"Driver {driver.id} declined.")
    offer_next(db, dep)
    db.commit()
    return {"declined": True}


# Admin ------------------------------------------------------------------------------------------------------

@router.get("/admin/hire")
def admin_hire(_: User = Depends(require_staff("travel")), db: Session = Depends(get_db)) -> dict:
    advance_hires(db)
    drivers = db.execute(select(Driver, User).join(User, User.id == Driver.user_id)
                         .where(Driver.verification_status == "approved", User.is_active.is_(True))
                         .order_by(User.full_name)).all()
    cars = {}
    for v in db.scalars(select(Vehicle).where(Vehicle.vehicle_type.in_(("car", "standard")), Vehicle.is_approved.is_(True))).all():
        cars.setdefault(v.driver_id, v)
    hires = db.scalars(select(TravelDeparture).where(TravelDeparture.hire_hours.is_not(None))
                       .order_by(TravelDeparture.departs_at.desc()).limit(30)).all()
    return {
        "settings": hire_settings(db),
        "drivers": [{"driver_id": d.id, "name": u.full_name, "listed": d.hire_listed,
                     "car": vehicle_name(cars[d.id]) if d.id in cars else None}
                    for d, u in drivers if d.id in cars],
        "hires": [{**hire_view(db, dep), "status_label": dep.status,
                   "driver": (db.get(User, db.get(Driver, dep.driver_id).user_id).full_name if dep.driver_id else None)}
                  for dep in hires],
    }


class AssignIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    driver_id: int


@router.post("/admin/hire/{departure_id}/assign")
def assign_driver(departure_id: int, payload: AssignIn, current_user: User = Depends(require_staff("travel")),
                  db: Session = Depends(get_db)) -> dict:
    """EkiMove picks the driver itself (they don't need to be ticked for hires)."""
    advance_hires(db)
    dep = db.get(TravelDeparture, departure_id, with_for_update=True)
    if dep is None or dep.hire_hours is None:
        raise HTTPException(status_code=404, detail="Hire not found.")
    if dep.hire_status not in ("searching", "offered") or dep.status != "open":
        raise HTTPException(status_code=409, detail="This hire already has a driver, or has ended.")
    driver = db.get(Driver, payload.driver_id)
    vehicle = db.scalar(select(Vehicle).where(Vehicle.driver_id == payload.driver_id, Vehicle.is_approved.is_(True),
                                              Vehicle.vehicle_type.in_(("car", "standard"))).order_by(Vehicle.id).limit(1))
    if driver is None or driver.verification_status != "approved" or vehicle is None:
        raise HTTPException(status_code=422, detail="Choose an approved driver with an approved car.")
    if not driver_free(db, driver.id, travel._aware(dep.departs_at), dep.hire_hours, skip_id=dep.id):
        raise HTTPException(status_code=409, detail="That driver has another trip at that time.")
    confirm_driver(db, dep, driver, vehicle, current_user)
    travel._audit(db, current_user.id, "hire.assigned", "travel_departure", dep.id, f"Assigned to driver {driver.id}.")
    db.commit()
    return hire_view(db, dep)


class SettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool
    hourly_rate: int = Field(ge=500, le=500_000)
    full_day_charged_hours: int = Field(ge=4, le=10)
    km_per_hour: int = Field(ge=1, le=100)
    outside_per_km: int = Field(ge=0, le=10_000)
    accept_minutes: int = Field(ge=5, le=120)
    min_notice_hours: int = Field(ge=1, le=48)


@router.put("/admin/hire/settings")
def save_settings(payload: SettingsIn, current_user: User = Depends(require_super_admin),
                  db: Session = Depends(get_db)) -> dict:
    row = db.get(AppSetting, SETTINGS_KEY)
    value = json.dumps(payload.model_dump())
    if row is None:
        db.add(AppSetting(key=SETTINGS_KEY, value=value))
    else:
        row.value = value
    travel._audit(db, current_user.id, "hire.settings", "app_setting", SETTINGS_KEY, value)
    db.commit()
    return hire_settings(db)


class ListedIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    listed: bool


@router.put("/admin/hire/drivers/{driver_id}")
def list_driver(driver_id: int, payload: ListedIn, current_user: User = Depends(require_staff("travel")),
                db: Session = Depends(get_db)) -> dict:
    driver = db.get(Driver, driver_id)
    if driver is None:
        raise HTTPException(status_code=404, detail="Driver not found.")
    driver.hire_listed = payload.listed
    travel._audit(db, current_user.id, "hire.driver_listed", "driver", driver.id, f"Listed: {payload.listed}.")
    db.commit()
    return {"driver_id": driver.id, "listed": driver.hire_listed}

