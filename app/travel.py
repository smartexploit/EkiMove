"""Student travel: seats on scheduled buses (e.g. EKSU to Lagos for the holidays).

How it works
- Staff create *departures*: the school (origin), pickup spot, destination,
  date and time, seats, price per seat, and whether a deposit is allowed.
- A student books seats. The seats are held for HOLD_MINUTES while they pay.
  They pay in full, or a deposit (e.g. 50%) and the balance before
  ``balance_due_hours`` ahead of departure.
- Money that lands in the student's personal account number is matched to
  the booking automatically (see instant_payments.paystack_webhook). When
  card payments are switched on, students can also pay through Interswitch
  checkout (see travel_card). Staff can record cash or transfers by hand.
- On the day the student shows the ticket code at the bus; the driver (or
  staff) checks them in. Only fully paid tickets can board.
- When the trip is completed, the bus driver is credited the money collected
  minus EkiMove's commission, and paid out like other earnings.
- Schools get a report: travellers by destination and day. Names are only
  included for students who agreed to share them with their school.
"""

from __future__ import annotations

import csv
import json
import io
import secrets
from datetime import date, datetime, time, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth import get_current_user, require_staff
from app.config import settings
from app.database import get_db
from app.driver_applications import vehicle_name
from app.ticket_emails import clean_email, queue_ticket_email
from app.models import (AppSetting, AuditLog, Driver, EarningEntry, Incident, TravelBooking, TravelDeparture, TravelPayment, User,
                        Vehicle)

router = APIRouter(prefix="/api/v1", tags=["student travel"])

LAGOS = ZoneInfo("Africa/Lagos")
HOLD_MINUTES = 60                 # unpaid bookings keep their seats this long
BOOKING_CLOSES_HOURS = 2          # no new bookings this close to departure
LOCAL_RIDE_CLOSES = timedelta(minutes=30)  # a car ride agreed in the chat can be booked until shortly before
MAX_SEATS_PER_BOOKING = 4
ACTIVE = ("awaiting_payment", "reserved", "paid")
CONFIRMED = ("reserved", "paid")
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
# Vehicles that can run a travel departure: buses, and cars for smaller groups.
TRAVEL_VEHICLE_TYPES = ("bus", "car", "standard")
CENT = Decimal("0.01")
SHARE_GRACE = timedelta(hours=6)        # a family link keeps working this long after arrival
SOS_OPENS_BEFORE = timedelta(hours=2)   # SOS shows on the ticket from shortly before departure
LOCATION_STALE = timedelta(minutes=10)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _iso(value: datetime | None) -> str | None:
    value = _aware(value)
    return value.isoformat() if value else None


def _money(value) -> Decimal:
    return Decimal(str(value or 0)).quantize(CENT, rounding=ROUND_HALF_UP)


def _naira(value) -> str:
    return f"NGN {_money(value):,.0f}"


def _audit(db: Session, actor_id: int | None, action: str, entity_type: str, entity_id, details: str) -> None:
    db.add(AuditLog(actor_user_id=actor_id, action=action, entity_type=entity_type,
                    entity_id=str(entity_id), details=details))


def _notify(db: Session, user_ids, title: str, body: str, url: str = "/travel") -> None:
    from app.push import notify  # avoid an import cycle

    notify(db, user_ids, title, body, url=url, tag="travel")


# ---------------------------------------------------------------- rules

def balance_deadline(dep: TravelDeparture) -> datetime:
    return _aware(dep.departs_at) - timedelta(hours=dep.balance_due_hours)


def refund_cutoff(dep: TravelDeparture) -> datetime:
    return _aware(dep.departs_at) - timedelta(hours=dep.refund_cutoff_hours)


def booking_closes(dep: TravelDeparture) -> datetime:
    if dep.local_ride:
        return _aware(dep.departs_at) - LOCAL_RIDE_CLOSES
    return _aware(dep.departs_at) - timedelta(hours=BOOKING_CLOSES_HOURS)


def deposit_available(dep: TravelDeparture, now: datetime | None = None) -> bool:
    return bool(dep.allow_deposit and dep.deposit_percent < 100 and (now or _now()) < balance_deadline(dep))


HOME_PICKUP_RADIUS_KM = 15  # within this distance of Ado-Ekiti's centre, home pickup is the base fee
DROPOFF_FREE_KM = 5          # a home drop-off within this road distance of the drop-off point is the base fee
ROAD_FACTOR = Decimal("1.3")  # straight-line distance to an estimate of the road distance
PICKUP_CHANGE_CUTOFF = timedelta(hours=2)  # the home address can change until this long before departure


def _km_from_ado(lat: float, lng: float) -> float:
    from app.geocode import ADO_EKITI_CENTER, _km  # avoid an import cycle
    return _km(lat, lng, *ADO_EKITI_CENTER)


def clean_pickup_address(text: str | None) -> str | None:
    clean = " ".join(str(text or "").split())
    return clean or None


def maps_link(lat: float | None, lng: float | None) -> str | None:
    if lat is None or lng is None:
        return None
    return f"https://www.google.com/maps/dir/?api=1&destination={lat:.6f},{lng:.6f}"


# Admin switches for the three ways to book. Turning one off hides it from passengers;
# bookings already made are not touched.
TRAVEL_OPTIONS_KEY = "travel_options"
TRAVEL_OPTIONS = ("shared", "private", "bus")
# A car offered on several routes: once one of them is booked, the others within this window close.
CAR_LINK_WINDOW = timedelta(hours=12)


def travel_options(db: Session) -> dict:
    out = {k: True for k in TRAVEL_OPTIONS}
    row = db.get(AppSetting, TRAVEL_OPTIONS_KEY)
    if row is not None:
        try:
            saved = json.loads(row.value)
            out.update({k: bool(saved[k]) for k in TRAVEL_OPTIONS if k in saved})
        except (ValueError, TypeError):
            pass
    return out


def vehicle_kind(db: Session, dep: TravelDeparture) -> str:
    vehicle = db.get(Vehicle, dep.vehicle_id) if dep.vehicle_id else None
    return "bus" if vehicle is not None and vehicle.vehicle_type == "bus" else "car"


def linked_departures(db: Session, dep: TravelDeparture) -> list[TravelDeparture]:
    """Other trips offered with the same vehicle around the same time."""
    if dep.vehicle_id is None:
        return []
    return list(db.scalars(select(TravelDeparture).where(
        TravelDeparture.vehicle_id == dep.vehicle_id, TravelDeparture.id != dep.id,
        TravelDeparture.status.in_(("open", "closed", "departed")),
        TravelDeparture.departs_at > _aware(dep.departs_at) - CAR_LINK_WINDOW,
        TravelDeparture.departs_at < _aware(dep.departs_at) + CAR_LINK_WINDOW,
    ).order_by(TravelDeparture.departs_at)).all())


def _has_booking(db: Session, departure_id: int) -> bool:
    return db.scalar(select(TravelBooking.id).where(TravelBooking.departure_id == departure_id,
                                                    TravelBooking.status.in_(ACTIVE)).limit(1)) is not None


def car_taken_by(db: Session, dep: TravelDeparture) -> TravelDeparture | None:
    """The other trip this vehicle is already booked for, if any."""
    for other in linked_departures(db, dep):
        if other.status == "departed" or _has_booking(db, other.id):
            return other
    return None


def _km_between(a: tuple, b: tuple) -> float:
    from app.geocode import _km  # avoid an import cycle
    return _km(a[0], a[1], b[0], b[1])


def _round_up_100(amount: Decimal) -> Decimal:
    return _money((amount / 100).to_integral_value(rounding="ROUND_CEILING") * 100)


def home_pickup_price(dep: TravelDeparture, lat: float, lng: float) -> tuple[Decimal, float]:
    """The pickup fee for a pin, and the extra road km charged. Raises if the pin is too far."""
    straight = _km_from_ado(lat, lng)
    if straight <= HOME_PICKUP_RADIUS_KM:
        return _money(dep.home_pickup_fee), 0.0
    road = Decimal(str(straight)) * ROAD_FACTOR
    if dep.home_pickup_per_km is None:
        raise HTTPException(status_code=422, detail="Home pickup on this trip is only within Ado-Ekiti. "
                                                    f"Meet the car at {dep.pickup_spot}.")
    if road > dep.home_pickup_max_km:
        raise HTTPException(status_code=422, detail=f"Home pickup goes up to about {dep.home_pickup_max_km} km "
                                                    f"from Ado-Ekiti. Meet the car at {dep.pickup_spot}, or call "
                                                    "EkiMove to arrange it.")
    extra = road - Decimal(HOME_PICKUP_RADIUS_KM) * ROAD_FACTOR
    fee = _round_up_100(_money(dep.home_pickup_fee) + extra * _money(dep.home_pickup_per_km))
    return fee, round(float(extra), 1)


def home_dropoff_price(dep: TravelDeparture, lat: float, lng: float) -> tuple[Decimal, float]:
    """The drop-off fee for a pin at the destination, and the extra road km charged."""
    road = Decimal(str(_km_between((dep.drop_off_latitude, dep.drop_off_longitude), (lat, lng)))) * ROAD_FACTOR
    if road > dep.home_dropoff_max_km:
        raise HTTPException(status_code=422, detail=f"Home drop-off goes up to about {dep.home_dropoff_max_km} km "
                                                    f"from {dep.drop_off or dep.destination}. Check your pin, or "
                                                    "call EkiMove to arrange it.")
    extra = max(Decimal("0"), road - DROPOFF_FREE_KM)
    fee = _money(dep.home_dropoff_fee) + extra * _money(dep.home_dropoff_per_km or 0)
    return _round_up_100(fee), round(float(extra), 1)


def dropoff_offered(dep: TravelDeparture) -> bool:
    return (dep.home_dropoff_fee is not None and dep.drop_off_latitude is not None
            and dep.drop_off_longitude is not None)


def deposit_per_seat(dep: TravelDeparture) -> Decimal:
    return _money(Decimal(dep.price_per_seat) * dep.deposit_percent / 100)


def private_deposit(dep: TravelDeparture) -> Decimal | None:
    if dep.private_price is None:
        return None
    return _money(Decimal(dep.private_price) * dep.deposit_percent / 100)


def balance(booking: TravelBooking) -> Decimal:
    return max(_money(booking.amount_total) - _money(booking.amount_paid), Decimal("0.00"))


def due_now(booking: TravelBooking) -> Decimal:
    """What the student should transfer next."""
    if booking.status not in ACTIVE:
        return Decimal("0.00")
    if _money(booking.amount_paid) == 0 and booking.payment_option == "deposit":
        return _money(booking.deposit_amount)
    return balance(booking)


def expire_holds(db: Session) -> None:
    """Free the seats of bookings that were never paid for."""
    from app.travel_card import checkout_in_progress  # avoid an import cycle

    cutoff = _now() - timedelta(minutes=HOLD_MINUTES)
    # Car hires are paid after a driver accepts, so their payment time is handled in app.hourly_hire.
    stale = db.scalars(select(TravelBooking).join(TravelDeparture, TravelDeparture.id == TravelBooking.departure_id)
                       .where(TravelBooking.status == "awaiting_payment", TravelBooking.created_at < cutoff,
                              TravelDeparture.hire_hours.is_(None))).all()
    for booking in stale:
        # Keep the seats while the student is in the middle of paying by card.
        if _money(booking.amount_paid) == 0 and not checkout_in_progress(db, booking.id):
            booking.status = "expired"
    from app.private_hire import cancel_empty_hires  # avoid an import cycle
    from app.private_requests import reopen_lapsed  # avoid an import cycle
    if reopen_lapsed(db) | cancel_empty_hires(db) or stale:
        db.commit()


def seats_taken(db: Session, departure_id: int) -> int:
    """Seats no one else can book. A private trip takes the whole vehicle."""
    if db.scalar(select(TravelBooking.id).where(
            TravelBooking.departure_id == departure_id, TravelBooking.status.in_(ACTIVE),
            TravelBooking.trip_type == "private").limit(1)) is not None:
        dep = db.get(TravelDeparture, departure_id)
        return dep.seats_total if dep else 0
    return int(db.scalar(select(func.coalesce(func.sum(TravelBooking.seats), 0)).where(
        TravelBooking.departure_id == departure_id, TravelBooking.status.in_(ACTIVE))) or 0)


def seats_needed(dep: TravelDeparture, booking: TravelBooking) -> int:
    """Free seats a booking needs: all of them for a private trip."""
    return dep.seats_total if booking.trip_type == "private" else booking.seats


def is_car(db: Session, dep: TravelDeparture) -> bool:
    vehicle = db.get(Vehicle, dep.vehicle_id) if dep.vehicle_id else None
    return vehicle is None or vehicle.vehicle_type != "bus"


def _new_code(db: Session) -> str:
    while True:
        code = "EKT" + "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))
        if db.scalar(select(TravelBooking.id).where(TravelBooking.ticket_code == code)) is None:
            return code


def apply_payment(db: Session, booking: TravelBooking, amount: Decimal, method: str,
                  reference: str | None, actor_id: int | None) -> None:
    amount = _money(amount)
    db.add(TravelPayment(booking_id=booking.id, amount=amount, method=method, reference=reference,
                         recorded_by_user_id=actor_id))
    booking.amount_paid = _money(booking.amount_paid) + amount
    booking.status = "paid" if balance(booking) == 0 else "reserved"
    dep = db.get(TravelDeparture, booking.departure_id)
    _audit(db, actor_id, "travel.payment", "travel_booking", booking.id,
           f"{_naira(amount)} received ({method}) for ticket {booking.ticket_code}.")
    queue_ticket_email(db, booking, "payment")
    if booking.status == "paid":
        body = f"Your seat to {dep.destination} is fully paid. Show ticket {booking.ticket_code} to your driver when you board."
    else:
        body = (f"Deposit received. Pay the balance of {_naira(balance(booking))} before "
                f"{balance_deadline(dep).astimezone(LAGOS):%a %d %b, %I:%M %p}.")
    _notify(db, booking.user_id, "Payment received", body)


def match_deposit(db: Session, deposit) -> TravelBooking | None:
    """A transfer into a student's account: the oldest booking expecting exactly this amount."""
    if deposit.user_id is None:
        return None
    bookings = db.scalars(select(TravelBooking).where(
        TravelBooking.user_id == deposit.user_id,
        TravelBooking.status.in_(("awaiting_payment", "reserved"))).order_by(TravelBooking.id)).all()
    amount = _money(deposit.amount)
    for booking in bookings:
        dep = db.get(TravelDeparture, booking.departure_id)
        if dep is None:
            continue
        if dep.hire_hours:
            # A car hire is paid only once a driver has accepted it (extra time can be paid on the road).
            if dep.hire_status != "accepted" or dep.status not in ("open", "closed", "departed"):
                continue
        elif dep.status not in ("open", "closed"):
            continue
        if amount in (due_now(booking), balance(booking)) and amount > 0:
            apply_payment(db, booking, amount, "bank_transfer", f"{deposit.provider}:{deposit.reference}", None)
            deposit.travel_booking_id = booking.id
            deposit.status = "matched"
            return booking
    return None


# ---------------------------------------------------------------- safety

def bus_location(db: Session, dep: TravelDeparture, on_way: bool = False) -> dict | None:
    """Where the vehicle is: the driver's phone location while it is on the road, or on its way
    to collect a home-pickup passenger."""
    if dep.driver_id is None or not (dep.status == "departed" or (on_way and dep.status in ("open", "closed"))):
        return None
    driver = db.get(Driver, dep.driver_id)
    if driver is None or driver.last_latitude is None or driver.last_longitude is None:
        return None
    updated = _aware(driver.location_updated_at)
    return {"latitude": driver.last_latitude, "longitude": driver.last_longitude, "updated_at": _iso(updated),
            "stale": updated is None or _now() - updated > LOCATION_STALE}


def sos_open(dep: TravelDeparture, booking: TravelBooking) -> bool:
    if booking.status not in CONFIRMED:
        return False
    if dep.status == "departed":
        return True
    return dep.status in ("open", "closed") and _now() >= _aware(dep.departs_at) - SOS_OPENS_BEFORE


def _bus_details(db: Session, dep: TravelDeparture) -> dict:
    name = plate = about = None
    if dep.driver_id:
        driver = db.get(Driver, dep.driver_id)
        user = db.get(User, driver.user_id) if driver else None
        name = user.full_name if user else None
    if dep.vehicle_id:
        vehicle = db.get(Vehicle, dep.vehicle_id)
        plate = vehicle.plate_number if vehicle else None
        about = vehicle_name(vehicle)
    return {"driver_name": name, "plate_number": plate, "vehicle_name": about}


def _driver_preview(db: Session, dep: TravelDeparture) -> dict | None:
    """What a traveller sees before paying: first name, rating and the vehicle (no plate or phone)."""
    if not dep.driver_id:
        return None
    from app.trips import rating_summary  # avoid an import cycle

    driver = db.get(Driver, dep.driver_id)
    user = db.get(User, driver.user_id) if driver else None
    if user is None:
        return None
    vehicle = db.get(Vehicle, dep.vehicle_id) if dep.vehicle_id else None
    rating = rating_summary(db, user.id)
    return {
        "first_name": (user.full_name or "").split()[0] if user.full_name else None,
        "rating": rating["average"], "ratings": rating["count"], "verified": True,
        "vehicle_name": vehicle_name(vehicle),
        "vehicle_kind": (None if vehicle is None else "bus" if vehicle.vehicle_type == "bus" else "car"),
        "vehicle_seats": vehicle.capacity if vehicle else None,
    }


def company_view() -> dict:
    return {"name": settings.company_legal_name, "rc_number": settings.company_rc_number,
            "support_phone": settings.support_phone, "support_whatsapp": settings.support_whatsapp}


# ---------------------------------------------------------------- views

def departure_view(db: Session, dep: TravelDeparture, now: datetime | None = None,
                   options: dict | None = None) -> dict:
    now = now or _now()
    options = options or travel_options(db)
    taken = seats_taken(db, dep.id)
    left = max(dep.seats_total - taken, 0)
    kind = vehicle_kind(db, dep)
    taken_by = car_taken_by(db, dep) if taken == 0 else None
    open_now = dep.status == "open" and now < booking_closes(dep) and taken_by is None
    shared_on = dep.sell_seats and options["bus" if kind == "bus" else "shared"]
    private_ok = dep.private_price is not None and kind == "car"
    private_on = private_ok and options["private"]
    shared_available = open_now and shared_on and left > 0
    private_available = bool(open_now and private_on and taken == 0)
    return {
        "id": dep.id, "origin": dep.origin, "pickup_spot": dep.pickup_spot,
        "destination": dep.destination, "drop_off": dep.drop_off,
        "departs_at": _iso(dep.departs_at), "seats_total": dep.seats_total, "seats_left": left,
        "price_per_seat": str(_money(dep.price_per_seat)),
        "deposit_available": deposit_available(dep, now), "deposit_percent": dep.deposit_percent,
        "deposit_per_seat": str(deposit_per_seat(dep)),
        "balance_due_at": _iso(balance_deadline(dep)), "refund_cutoff_at": _iso(refund_cutoff(dep)),
        "booking_closes_at": _iso(booking_closes(dep)),
        "bookable": shared_available or private_available,
        "kind": kind,
        "sell_seats": dep.sell_seats,
        "private_route_id": dep.private_route_id,
        "private_request_id": dep.private_request_id,
        "shared_route_id": dep.shared_route_id,
        "hire_hours": dep.hire_hours,
        "local_ride": bool(dep.local_ride),
        "hire_status": dep.hire_status,
        "shared_available": shared_available,
        "private_price": str(_money(dep.private_price)) if private_ok else None,
        "private_deposit": str(private_deposit(dep)) if private_ok else None,
        # The whole car can only be booked while nobody has a seat in it yet.
        "private_available": private_available,
        # Booked for another route at the same time, or every way to book it is switched off.
        "car_taken": taken_by is not None,
        "paused": not (shared_on or private_on),
        "home_pickup_fee": (str(_money(dep.home_pickup_fee))
                            if private_ok and dep.home_pickup_fee is not None else None),
        "home_pickup_per_km": (str(_money(dep.home_pickup_per_km))
                               if private_ok and dep.home_pickup_fee is not None and dep.home_pickup_per_km is not None
                               else None),
        "home_pickup_max_km": dep.home_pickup_max_km,
        "drop_off_latitude": dep.drop_off_latitude, "drop_off_longitude": dep.drop_off_longitude,
        "home_dropoff_fee": str(_money(dep.home_dropoff_fee)) if private_ok and dropoff_offered(dep) else None,
        "home_dropoff_per_km": (str(_money(dep.home_dropoff_per_km))
                                if private_ok and dropoff_offered(dep) and dep.home_dropoff_per_km is not None else None),
        "home_dropoff_max_km": dep.home_dropoff_max_km,
        "operator_name": dep.operator_name, "notes": dep.notes, "status": dep.status,
        "driver": _driver_preview(db, dep),
    }


def pickup_view(booking: TravelBooking) -> dict:
    home = booking.pickup_mode == "home"
    return {
        "pickup_mode": booking.pickup_mode,
        "pickup_address": booking.pickup_address if home else None,
        "pickup_latitude": booking.pickup_latitude if home else None,
        "pickup_longitude": booking.pickup_longitude if home else None,
        "pickup_map_url": maps_link(booking.pickup_latitude, booking.pickup_longitude) if home else None,
        "pickup_fee": str(_money(booking.pickup_fee)),
        "driver_on_way_at": _iso(booking.driver_on_way_at),
        "dropoff_mode": booking.dropoff_mode,
        "dropoff_address": booking.dropoff_address if booking.dropoff_mode == "home" else None,
        "dropoff_latitude": booking.dropoff_latitude if booking.dropoff_mode == "home" else None,
        "dropoff_longitude": booking.dropoff_longitude if booking.dropoff_mode == "home" else None,
        "dropoff_map_url": (maps_link(booking.dropoff_latitude, booking.dropoff_longitude)
                            if booking.dropoff_mode == "home" else None),
        "dropoff_fee": str(_money(booking.dropoff_fee)),
    }


def can_change_pickup(dep: TravelDeparture, booking: TravelBooking, now: datetime | None = None) -> bool:
    now = now or _now()
    return (booking.pickup_mode == "home" and booking.status in ACTIVE and dep.status in ("open", "closed")
            and booking.driver_on_way_at is None and now < _aware(dep.departs_at) - PICKUP_CHANGE_CUTOFF)


def booking_view(db: Session, booking: TravelBooking, dep: TravelDeparture | None = None) -> dict:
    dep = dep or db.get(TravelDeparture, booking.departure_id)
    now = _now()
    can_cancel = booking.status in ACTIVE and dep.status in ("open", "closed")
    refund_if_cancelled = (_money(booking.amount_paid)
                           if can_cancel and now < refund_cutoff(dep) else Decimal("0.00"))
    return {
        "id": booking.id, "ticket_code": booking.ticket_code, "status": booking.status,
        "seats": booking.seats, "traveller_names": booking.traveller_names or [],
        "trip_type": booking.trip_type,
        "payment_option": booking.payment_option,
        "amount_total": str(_money(booking.amount_total)), "deposit_amount": str(_money(booking.deposit_amount)),
        "amount_paid": str(_money(booking.amount_paid)), "balance": str(balance(booking)),
        "due_now": str(due_now(booking)),
        "hold_expires_at": (_iso(_aware(dep.hire_pay_by)) if dep.hire_hours else
                            _iso(_aware(booking.created_at) + timedelta(minutes=HOLD_MINUTES))
                            if booking.status == "awaiting_payment" and booking.created_at else None),
        "checked_in": booking.checked_in_at is not None, "checked_in_at": _iso(booking.checked_in_at),
        "share_with_school": booking.share_with_school, "matric_number": booking.matric_number,
        "can_cancel": can_cancel, "refund_if_cancelled": str(refund_if_cancelled),
        "refund_amount": str(_money(booking.refund_amount)) if booking.refund_amount is not None else None,
        "refund_status": booking.refund_status,
        "created_at": _iso(booking.created_at),
        "departure": departure_view(db, dep, now),
        "bus": _bus_details(db, dep) if booking.status in CONFIRMED else None,
        "bus_location": (bus_location(db, dep, on_way=booking.driver_on_way_at is not None)
                         if booking.status in CONFIRMED else None),
        **pickup_view(booking),
        "can_change_pickup": can_change_pickup(dep, booking, now),
        "departed_at": _iso(dep.departed_at), "completed_at": _iso(dep.completed_at),
        "share_path": f"/bus/{booking.share_token}" if booking.share_token else None,
        "sos_available": sos_open(dep, booking),
        "ticket_email": booking.ticket_email,
    }


def _payment_options() -> dict:
    from app.instant_payments import instant_transfers_enabled  # avoid an import cycle

    bank = None
    if settings.bank_transfer_account_number:
        bank = {"bank_name": settings.bank_transfer_bank_name,
                "account_number": settings.bank_transfer_account_number,
                "account_name": settings.bank_transfer_account_name}
    from app.interswitch_payments import card_payments_enabled  # avoid an import cycle

    from app.instant_payments import paystack_configured  # avoid an import cycle

    if paystack_configured():
        # Paystack's checkout (card, transfer, USSD), and the passenger's own account number
        # when that's switched on. Never EkiMove's manual bank details.
        return {"paystack": True, "instant": instant_transfers_enabled(), "bank": None, "card": False}
    return {"paystack": False, "instant": instant_transfers_enabled(), "bank": bank, "card": card_payments_enabled()}


# ---------------------------------------------------------------- students

@router.get("/travel/departures")
def list_departures(origin: str | None = Query(default=None, max_length=80),
                    destination: str | None = Query(default=None, max_length=80),
                    db: Session = Depends(get_db)) -> dict:
    """Upcoming departures open for booking (no sign-in needed to look)."""
    expire_holds(db)
    now = _now()
    query = select(TravelDeparture).where(TravelDeparture.status == "open", TravelDeparture.private_route_id.is_(None),
                                          TravelDeparture.private_request_id.is_(None),
                                          TravelDeparture.hire_hours.is_(None),
                                          TravelDeparture.departs_at > now).order_by(TravelDeparture.departs_at)
    rows = [d for d in db.scalars(query).all() if now < booking_closes(d)]
    origins = sorted({d.origin for d in rows})
    destinations = sorted({d.destination for d in rows})
    if origin:
        rows = [d for d in rows if d.origin.lower() == origin.lower()]
    if destination:
        rows = [d for d in rows if d.destination.lower() == destination.lower()]
    options = travel_options(db)
    views = [departure_view(db, d, now, options) for d in rows]
    views = [v for v in views if not v["car_taken"] and not v["paused"]]
    return {"departures": views, "origins": origins, "destinations": destinations, "company": company_view(),
            "options": options}


class BookingIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    departure_id: int
    seats: int = Field(ge=1, le=MAX_SEATS_PER_BOOKING)
    # "shared": pay per seat. "private": book the whole car (cars with a whole-car price only).
    trip_type: Literal["shared", "private"] = "shared"
    traveller_names: list[str] = Field(min_length=1, max_length=MAX_SEATS_PER_BOOKING)
    payment_option: Literal["full", "deposit"] = "full"
    matric_number: str | None = Field(default=None, max_length=40)
    kin_phone: str | None = Field(default=None, max_length=32)
    share_with_school: bool = False
    # Where to email the ticket; the account's email when left out.
    email: str | None = Field(default=None, max_length=254)
    # Private trips only: "home" has the driver collect the group at this address in Ado-Ekiti.
    pickup_mode: Literal["spot", "home"] = "spot"
    pickup_address: str | None = Field(default=None, max_length=200)
    pickup_latitude: float | None = Field(default=None, ge=-90, le=90)
    pickup_longitude: float | None = Field(default=None, ge=-180, le=180)
    # Private trips only: "home" takes the group on to this address at the destination.
    dropoff_mode: Literal["spot", "home"] = "spot"
    dropoff_address: str | None = Field(default=None, max_length=200)
    dropoff_latitude: float | None = Field(default=None, ge=-90, le=90)
    dropoff_longitude: float | None = Field(default=None, ge=-180, le=180)

    @field_validator("traveller_names")
    @classmethod
    def _names(cls, names: list[str]) -> list[str]:
        clean = [" ".join(str(n).split()) for n in names]
        if any(not (2 <= len(n) <= 80) for n in clean):
            raise ValueError("Give each traveller's full name.")
        return clean


@router.post("/travel/bookings", status_code=201)
def book_seats(payload: BookingIn, current_user: User = Depends(get_current_user),
               db: Session = Depends(get_db)) -> dict:
    if current_user.role not in ("passenger", "driver"):
        raise HTTPException(status_code=403, detail="Use a passenger account to book seats.")
    if len(payload.traveller_names) != payload.seats:
        raise HTTPException(status_code=422, detail="Give one name for each seat.")
    ticket_email = clean_email(payload.email) if payload.email else clean_email(current_user.email)
    if payload.email and ticket_email is None:
        raise HTTPException(status_code=422, detail="Check the email address for your ticket.")
    expire_holds(db)
    dep = db.scalar(select(TravelDeparture).where(TravelDeparture.id == payload.departure_id).with_for_update())
    now = _now()
    if dep is None or dep.status != "open" or now >= booking_closes(dep):
        raise HTTPException(status_code=409, detail="Booking for this departure has closed.")
    if payload.payment_option == "deposit" and not deposit_available(dep, now):
        raise HTTPException(status_code=409, detail="A deposit isn't possible for this departure any more. "
                                                    "Please pay in full.")
    if dep.vehicle_id is not None:
        # One booking at a time per vehicle, so a car offered on two routes can't be sold to both.
        db.execute(select(Vehicle.id).where(Vehicle.id == dep.vehicle_id).with_for_update())
    taken = seats_taken(db, dep.id)
    left = dep.seats_total - taken
    if taken == 0 and car_taken_by(db, dep) is not None:
        raise HTTPException(status_code=409, detail="This car has just been booked for another trip. "
                                                    "Choose another departure.")
    options = travel_options(db)
    kind = vehicle_kind(db, dep)
    if payload.trip_type == "private" and not options["private"]:
        raise HTTPException(status_code=409, detail="Private cars aren't available right now. Book a seat instead.")
    if payload.trip_type == "shared" and not (dep.sell_seats and options["bus" if kind == "bus" else "shared"]):
        raise HTTPException(status_code=409, detail=("This car is for private trips only. Choose the private car."
                                                     if not dep.sell_seats else
                                                     "Seats on this trip aren't available right now."))
    if payload.trip_type == "private":
        if dep.private_price is None or not is_car(db, dep):
            raise HTTPException(status_code=409, detail="This trip can only be booked by the seat.")
        if taken > 0:
            raise HTTPException(status_code=409, detail="Someone has already booked a seat in this car, so it "
                                                        "can't be booked as a private trip. Book a shared seat "
                                                        "or choose another departure.")
        if payload.seats > dep.seats_total:
            raise HTTPException(status_code=409, detail=f"This car takes {dep.seats_total} passengers at most.")
        total = _money(dep.private_price)
        deposit = private_deposit(dep)
    elif payload.pickup_mode == "home" or payload.dropoff_mode == "home":
        raise HTTPException(status_code=409, detail="Home pickup and drop-off are only for private cars. Shared "
                                                    "trips use the pickup and drop-off points.")
    else:
        if payload.seats > left:
            raise HTTPException(status_code=409, detail=(
                f"Only {left} seat{'s' if left != 1 else ''} left on this departure."
                if left > 0 else "This departure is full. Choose another one."))
        total = _money(Decimal(dep.price_per_seat) * payload.seats)
        deposit = _money(deposit_per_seat(dep) * payload.seats)
    door = door_to_door(dep, payload)
    home, away = door["pickup"], door["dropoff"]
    pickup_fee, dropoff_fee = door["pickup_fee"], door["dropoff_fee"]
    extras = pickup_fee + dropoff_fee
    total = _money(total + extras)
    deposit = _money(deposit + extras * dep.deposit_percent / 100)
    booking = TravelBooking(
        departure_id=dep.id, user_id=current_user.id, ticket_code=_new_code(db), seats=payload.seats,
        trip_type=payload.trip_type,
        traveller_names=payload.traveller_names, payment_option=payload.payment_option,
        amount_total=total, deposit_amount=deposit,
        amount_paid=Decimal("0.00"), status="awaiting_payment",
        matric_number=(payload.matric_number or "").strip().upper() or None,
        kin_phone=(payload.kin_phone or "").strip() or None, share_with_school=payload.share_with_school,
        ticket_email=ticket_email, created_at=now,
        pickup_mode=payload.pickup_mode, pickup_fee=pickup_fee,
        pickup_address=home[0] if home else None,
        pickup_latitude=home[1] if home else None, pickup_longitude=home[2] if home else None,
        dropoff_mode=payload.dropoff_mode, dropoff_fee=dropoff_fee,
        dropoff_address=away[0] if away else None,
        dropoff_latitude=away[1] if away else None, dropoff_longitude=away[2] if away else None,
    )
    if total == 0:
        booking.status = "paid"
    db.add(booking)
    db.flush()
    _audit(db, current_user.id, "travel.booked", "travel_booking", booking.id,
           (f"Private car for {payload.seats} to {dep.destination} ({booking.ticket_code})."
            if payload.trip_type == "private" else
            f"{payload.seats} seat(s) to {dep.destination} ({booking.ticket_code})."))
    queue_ticket_email(db, booking, "booked")
    from app import notifications  # avoid an import cycle

    notifications.admin_new_travel_booking(db, booking, dep, current_user)
    db.commit()
    return {"booking": booking_view(db, booking, dep), "payment": _payment_options()}


PINNED_ONLY = "Pinned on the map"


def _clean_place(address: str | None, lat: float | None, lng: float | None, what: str) -> tuple:
    # The pin is what the driver navigates to; a written address or landmark is optional (the
    # passenger and driver can also chat and call in the app).
    clean = clean_pickup_address(address) or PINNED_ONLY
    if lat is None or lng is None:
        raise HTTPException(status_code=422, detail=f"Pin your {what} on the map, so we can work out the price "
                                                    "and the driver gets directions.")
    return clean, lat, lng


def door_to_door(dep: TravelDeparture, payload) -> dict:
    """Validate and price a private trip's home pickup and home drop-off."""
    out = {"pickup": None, "dropoff": None, "pickup_fee": Decimal("0.00"), "dropoff_fee": Decimal("0.00"),
           "pickup_extra_km": 0.0, "dropoff_extra_km": 0.0}
    if payload.pickup_mode == "home":
        if dep.home_pickup_fee is None:
            raise HTTPException(status_code=409, detail="Home pickup isn't offered on this departure. "
                                                        f"Meet the car at {dep.pickup_spot}.")
        out["pickup"] = _clean_place(payload.pickup_address, payload.pickup_latitude, payload.pickup_longitude,
                                     "pickup")
        out["pickup_fee"], out["pickup_extra_km"] = home_pickup_price(dep, out["pickup"][1], out["pickup"][2])
    if payload.dropoff_mode == "home":
        if not dropoff_offered(dep):
            raise HTTPException(status_code=409, detail="Home drop-off isn't offered on this departure. "
                                                        f"The car stops at {dep.drop_off or dep.destination}.")
        out["dropoff"] = _clean_place(payload.dropoff_address, payload.dropoff_latitude, payload.dropoff_longitude,
                                      "drop-off")
        out["dropoff_fee"], out["dropoff_extra_km"] = home_dropoff_price(dep, out["dropoff"][1], out["dropoff"][2])
    return out


class QuoteIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    departure_id: int | None = None
    # Or a private car hire: the route and the chosen time.
    route_id: int | None = None
    departs_at: datetime | None = None
    seats: int = Field(default=1, ge=1, le=MAX_SEATS_PER_BOOKING)
    trip_type: Literal["shared", "private"] = "private"
    pickup_mode: Literal["spot", "home"] = "spot"
    pickup_address: str | None = Field(default=None, max_length=200)
    pickup_latitude: float | None = Field(default=None, ge=-90, le=90)
    pickup_longitude: float | None = Field(default=None, ge=-180, le=180)
    dropoff_mode: Literal["spot", "home"] = "spot"
    dropoff_address: str | None = Field(default=None, max_length=200)
    dropoff_latitude: float | None = Field(default=None, ge=-90, le=90)
    dropoff_longitude: float | None = Field(default=None, ge=-180, le=180)


@router.post("/travel/quote")
def quote_trip(payload: QuoteIn, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """The price of a trip with home pickup or drop-off, before booking."""
    if payload.route_id is not None:
        from app.private_hire import _route, _when, template  # avoid an import cycle
        dep = template(_route(db, payload.route_id), _when(payload.departs_at or _now()))
    else:
        dep = db.get(TravelDeparture, payload.departure_id) if payload.departure_id else None
    if dep is None:
        raise HTTPException(status_code=404, detail="Departure not found.")
    if payload.trip_type == "private":
        if dep.private_price is None:
            raise HTTPException(status_code=409, detail="This trip can only be booked by the seat.")
        base, base_deposit = _money(dep.private_price), private_deposit(dep)
    else:
        if payload.pickup_mode == "home" or payload.dropoff_mode == "home":
            raise HTTPException(status_code=409, detail="Home pickup and drop-off are only for private cars.")
        base = _money(Decimal(dep.price_per_seat) * payload.seats)
        base_deposit = _money(deposit_per_seat(dep) * payload.seats)
    # A pin is enough for a price; the address itself is checked when booking.
    for end in ("pickup", "dropoff"):
        if getattr(payload, f"{end}_mode") == "home" and not clean_pickup_address(getattr(payload, f"{end}_address")):
            setattr(payload, f"{end}_address", "Address to follow")
    door = door_to_door(dep, payload)
    extras = door["pickup_fee"] + door["dropoff_fee"]
    return {
        "base": str(base), "pickup_fee": str(door["pickup_fee"]), "dropoff_fee": str(door["dropoff_fee"]),
        "pickup_extra_km": door["pickup_extra_km"], "dropoff_extra_km": door["dropoff_extra_km"],
        "total": str(_money(base + extras)),
        "deposit": str(_money(base_deposit + extras * dep.deposit_percent / 100)),
    }


@router.get("/travel/places")
def search_places(q: str = Query(min_length=3, max_length=120), departure_id: int | None = None,
                  route_id: int | None = None,
                  end: Literal["pickup", "dropoff", "anywhere"] = "pickup",
                  current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """Find an address: around Ado-Ekiti for a pickup, around the drop-off point for a drop-off,
    or anywhere in Nigeria (staff pinning a drop-off point)."""
    from app import geocode
    from app.rate_limit import enforce as enforce_rate_limit
    enforce_rate_limit("travel-places", f"user:{current_user.id}", 40, 600,
                       "Too many searches. Drop a pin on the map instead.")
    if not settings.geocoding_enabled:
        return {"results": []}
    center, radius = geocode.ADO_EKITI_CENTER, 45
    if end == "dropoff":
        if route_id is not None:
            from app.models import PrivateRoute
            dep = db.get(PrivateRoute, route_id)
        else:
            dep = db.get(TravelDeparture, departure_id) if departure_id else None
        if dep is None or dep.drop_off_latitude is None:
            raise HTTPException(status_code=404, detail="Departure not found.")
        center, radius = (dep.drop_off_latitude, dep.drop_off_longitude), dep.home_dropoff_max_km + 10
    elif end == "anywhere":
        radius = None
    return {"results": geocode.search(q, center, radius)}



class PickupChangeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pickup_address: str | None = Field(default=None, max_length=200)
    pickup_latitude: float | None = Field(default=None, ge=-90, le=90)
    pickup_longitude: float | None = Field(default=None, ge=-180, le=180)


@router.put("/travel/bookings/{booking_id}/pickup")
def change_pickup(booking_id: int, payload: PickupChangeIn, current_user: User = Depends(get_current_user),
                  db: Session = Depends(get_db)) -> dict:
    booking = db.get(TravelBooking, booking_id)
    if booking is None or booking.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Booking not found.")
    dep = db.get(TravelDeparture, booking.departure_id)
    if booking.pickup_mode != "home":
        raise HTTPException(status_code=409, detail="This ticket is for the pickup point, not home pickup.")
    if not can_change_pickup(dep, booking):
        raise HTTPException(status_code=409, detail="The pickup address can't change now. Call your driver "
                                                    "or EkiMove support.")
    address, lat, lng = _clean_place(payload.pickup_address, payload.pickup_latitude, payload.pickup_longitude,
                                     "pickup")
    new_fee, _extra = home_pickup_price(dep, lat, lng)
    if new_fee != _money(booking.pickup_fee):
        raise HTTPException(status_code=409, detail="That address changes the pickup price. Call EkiMove support "
                                                    "to move your pickup.")
    booking.pickup_address, booking.pickup_latitude, booking.pickup_longitude = address, lat, lng
    _audit(db, current_user.id, "travel.pickup_changed", "travel_booking", booking.id, "Home pickup address changed.")
    if dep.driver_id is not None and booking.status in CONFIRMED:
        driver = db.get(Driver, dep.driver_id)
        if driver is not None:
            _notify(db, driver.user_id, "Pickup address changed",
                    f"{(booking.traveller_names or ['A passenger'])[0]} changed their home pickup to: {address}",
                    url="/driver/travel")
    db.commit()
    return booking_view(db, booking, dep)


@router.get("/travel/bookings")
def my_bookings(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    expire_holds(db)
    rows = db.scalars(select(TravelBooking).where(TravelBooking.user_id == current_user.id)
                      .order_by(TravelBooking.id.desc()).limit(30)).all()
    return {"bookings": [booking_view(db, b) for b in rows], "payment": _payment_options()}


@router.post("/travel/bookings/{booking_id}/cancel")
def cancel_booking(booking_id: int, current_user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> dict:
    booking = db.get(TravelBooking, booking_id)
    if booking is None or booking.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Booking not found.")
    view = booking_view(db, booking)
    if not view["can_cancel"]:
        raise HTTPException(status_code=409, detail="This booking can't be cancelled.")
    refund = Decimal(view["refund_if_cancelled"])
    booking.status = "cancelled"
    booking.cancelled_at = _now()
    if refund > 0:
        booking.refund_amount, booking.refund_status = refund, "due"
    elif _money(booking.amount_paid) > 0:
        booking.refund_amount = Decimal("0.00")
    _audit(db, current_user.id, "travel.cancelled", "travel_booking", booking.id,
           f"Cancelled by the student; refund due {_naira(refund)}.")
    db.commit()
    return {"booking": booking_view(db, booking)}


def _my_booking(db: Session, booking_id: int, user: User) -> TravelBooking:
    booking = db.get(TravelBooking, booking_id)
    if booking is None or booking.user_id != user.id:
        raise HTTPException(status_code=404, detail="Booking not found.")
    return booking


@router.post("/travel/bookings/{booking_id}/share")
def share_trip(booking_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """A link family can open to follow the bus, without signing in."""
    booking = _my_booking(db, booking_id, current_user)
    dep = db.get(TravelDeparture, booking.departure_id)
    if booking.status not in CONFIRMED or dep.status in ("completed", "cancelled"):
        raise HTTPException(status_code=409, detail="You can share a trip once your seat is paid for.")
    if not booking.share_token:
        booking.share_token = secrets.token_urlsafe(24)
        _audit(db, current_user.id, "travel.share_started", "travel_booking", booking.id, "Trip link created.")
        db.commit()
    return {"path": f"/bus/{booking.share_token}"}


@router.delete("/travel/bookings/{booking_id}/share")
def stop_sharing(booking_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    booking = _my_booking(db, booking_id, current_user)
    booking.share_token = None
    db.commit()
    return {"ok": True}


@router.get("/travel/share/{token}")
def shared_bus(token: str, db: Session = Depends(get_db)) -> dict:
    """Public view for a student's family: the bus, its status and where it is."""
    booking = (db.scalar(select(TravelBooking).where(TravelBooking.share_token == token))
               if 16 <= len(token) <= 64 else None)
    if booking is None:
        raise HTTPException(status_code=404, detail="This trip link isn't valid.")
    dep = db.get(TravelDeparture, booking.departure_id)
    ended = _aware(dep.completed_at)
    if dep.status == "cancelled" or booking.status not in CONFIRMED or (ended and _now() - ended > SHARE_GRACE):
        raise HTTPException(status_code=410, detail="This trip has ended, so the link no longer works.")
    from app.trips import short_name  # avoid an import cycle

    bus = _bus_details(db, dep)
    return {
        "travellers": [short_name(n) for n in booking.traveller_names or []],
        "origin": dep.origin, "pickup_spot": dep.pickup_spot, "destination": dep.destination,
        "drop_off": dep.drop_off, "departs_at": _iso(dep.departs_at), "status": dep.status,
        "departed_at": _iso(dep.departed_at), "completed_at": _iso(dep.completed_at),
        "boarded": booking.checked_in_at is not None,
        "driver_name": short_name(bus["driver_name"]), "plate_number": bus["plate_number"],
        "vehicle_name": bus["vehicle_name"],
        "bus_location": bus_location(db, dep),
        "support_phone": settings.support_phone,
    }


class SOSIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    description: str = Field(default="I need help on my trip.", min_length=5, max_length=1000)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)


@router.post("/travel/bookings/{booking_id}/sos", status_code=201)
def travel_sos(booking_id: int, payload: SOSIn, current_user: User = Depends(get_current_user),
               db: Session = Depends(get_db)) -> dict:
    """Alert the EkiMove safety team from a bus trip."""
    booking = _my_booking(db, booking_id, current_user)
    dep = db.get(TravelDeparture, booking.departure_id)
    if not sos_open(dep, booking):
        raise HTTPException(status_code=409, detail="SOS opens on your ticket from 2 hours before departure.")
    bus = _bus_details(db, dep)
    where = bus_location(db, dep)
    lines = [
        f"SOS from a traveller on the trip {dep.origin} to {dep.destination} "
        f"({_aware(dep.departs_at).astimezone(LAGOS):%a %d %b, %H:%M}).",
        f"Traveller: {current_user.full_name} ({current_user.phone or 'no phone'}), ticket {booking.ticket_code}, "
        f"travellers: {', '.join(booking.traveller_names or [])}.",
        f"Vehicle: {bus['driver_name'] or 'driver not set'}, {bus['plate_number'] or 'plate not set'}; "
        f"status {dep.status}.",
    ]
    if booking.kin_phone:
        lines.append(f"Parent or guardian: {booking.kin_phone}.")
    if payload.latitude is not None and payload.longitude is not None:
        lines.append(f"Traveller's phone location: https://maps.google.com/?q={payload.latitude:.5f},{payload.longitude:.5f}")
    if where:
        lines.append(f"Vehicle last seen: https://maps.google.com/?q={where['latitude']:.5f},{where['longitude']:.5f}")
    lines.append(f"What's happening: {' '.join(payload.description.split())}")
    incident = Incident(travel_booking_id=booking.id, reporter_user_id=current_user.id, severity="critical",
                        status="open", description="\n".join(lines))
    db.add(incident)
    db.flush()
    from app.push import notify_admins  # avoid an import cycle

    notify_admins(db, "SOS on a travel trip", f"{dep.origin} to {dep.destination}: {current_user.full_name}. Act now.",
                  url="/admin/incidents", tag=f"travel-sos-{booking.id}", urgent=True,
                  permission=("dispatch", "support", "travel"))
    _audit(db, current_user.id, "travel.sos_reported", "incident", incident.id,
           f"SOS from ticket {booking.ticket_code} ({dep.origin} to {dep.destination}).")
    db.commit()
    return {"incident_id": incident.id,
            "message": "SOS sent. The EkiMove safety team has been alerted and will contact you now."}


# ---------------------------------------------------------------- staff

class DepartureIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    origin: str = Field(min_length=2, max_length=80)
    pickup_spot: str = Field(min_length=3, max_length=160)
    destination: str = Field(min_length=2, max_length=80)
    drop_off: str | None = Field(default=None, max_length=160)
    departs_at: datetime
    seats_total: int = Field(ge=1, le=80)
    price_per_seat: Decimal = Field(ge=0, le=1_000_000)
    # Cars only: the price for the whole car. Leave empty to sell seats only.
    private_price: Decimal | None = Field(default=None, ge=0, le=5_000_000)
    # Cars only: False sells the car as a private trip only.
    sell_seats: bool = True
    # Private trips only: extra fee to collect the group at home in Ado-Ekiti. Leave empty for no home pickup.
    home_pickup_fee: Decimal | None = Field(default=None, ge=0, le=100_000)
    home_pickup_per_km: Decimal | None = Field(default=None, ge=0, le=5_000)
    home_pickup_max_km: int = Field(default=40, ge=15, le=150)
    drop_off_latitude: float | None = Field(default=None, ge=-90, le=90)
    drop_off_longitude: float | None = Field(default=None, ge=-180, le=180)
    home_dropoff_fee: Decimal | None = Field(default=None, ge=0, le=200_000)
    home_dropoff_per_km: Decimal | None = Field(default=None, ge=0, le=5_000)
    home_dropoff_max_km: int = Field(default=30, ge=5, le=150)
    allow_deposit: bool = True
    deposit_percent: int = Field(default=50, ge=10, le=100)
    balance_due_hours: int = Field(default=24, ge=0, le=168)
    refund_cutoff_hours: int = Field(default=48, ge=0, le=336)
    operator_name: str | None = Field(default=None, max_length=160)
    driver_id: int | None = None
    vehicle_id: int | None = None
    notes: str | None = Field(default=None, max_length=1000)


def _clean_departure(db: Session, payload: DepartureIn, dep: TravelDeparture | None) -> dict:
    data = payload.model_dump()
    when = data["departs_at"]
    data["departs_at"] = (when.replace(tzinfo=LAGOS) if when.tzinfo is None else when).astimezone(timezone.utc)
    if dep is None and data["departs_at"] <= _now():
        raise HTTPException(status_code=422, detail="The departure time must be in the future.")
    for key in ("origin", "pickup_spot", "destination", "drop_off", "operator_name", "notes"):
        if isinstance(data[key], str):
            data[key] = " ".join(data[key].split()) or None
    if data["vehicle_id"] is not None and data["driver_id"] is None:
        raise HTTPException(status_code=422, detail="Choose the driver for this vehicle first.")
    if data["driver_id"] is not None:
        driver = db.get(Driver, data["driver_id"])
        if driver is None or driver.verification_status != "approved":
            raise HTTPException(status_code=422, detail="Choose an approved driver.")
    if data["vehicle_id"] is not None:
        vehicle = db.get(Vehicle, data["vehicle_id"])
        if vehicle is None or vehicle.driver_id != data["driver_id"] or not vehicle.is_approved:
            raise HTTPException(status_code=422, detail="That vehicle isn't an approved vehicle of this driver.")
        if data["seats_total"] > vehicle.capacity:
            raise HTTPException(status_code=422, detail=f"This vehicle has {vehicle.capacity} seats. "
                                                        "Lower the number of seats.")
        if vehicle.vehicle_type == "bus" and data["private_price"] is not None:
            raise HTTPException(status_code=422, detail="Buses are booked by the seat. Remove the whole-car price.")
        if vehicle.vehicle_type == "bus" and not data["sell_seats"]:
            raise HTTPException(status_code=422, detail="Buses are booked by the seat. Turn on seat sales.")
    if not data["sell_seats"] and data["private_price"] is None:
        raise HTTPException(status_code=422, detail="Set a whole-car price, or turn on shared seats.")
    if (data["drop_off_latitude"] is None) != (data["drop_off_longitude"] is None):
        raise HTTPException(status_code=422, detail="Pin the drop-off point again.")
    if data["home_dropoff_fee"] is not None and data["private_price"] is None:
        raise HTTPException(status_code=422, detail="Home drop-off is for private trips. Set a whole-car price, "
                                                    "or remove the home drop-off fee.")
    if data["home_dropoff_fee"] is not None and data["drop_off_latitude"] is None:
        raise HTTPException(status_code=422, detail="Pin the drop-off point on the map, so home drop-offs can be "
                                                    "priced by distance from it.")
    if data["home_pickup_per_km"] is not None and data["home_pickup_fee"] is None:
        data["home_pickup_per_km"] = None
    if data["home_dropoff_fee"] is None:
        data["home_dropoff_per_km"] = None
    if data["home_pickup_fee"] is not None and data["private_price"] is None:
        raise HTTPException(status_code=422, detail="Home pickup is for private trips. Set a whole-car price, "
                                                    "or remove the home pickup fee.")
    if dep is not None:
        taken = seats_taken(db, dep.id)
        if data["seats_total"] < taken:
            raise HTTPException(status_code=422, detail=f"{taken} seats are already booked. "
                                                        "The vehicle can't have fewer seats than that.")
    return data


def _admin_departure(db: Session, dep: TravelDeparture) -> dict:
    view = departure_view(db, dep)
    bookings = db.scalars(select(TravelBooking).where(TravelBooking.departure_id == dep.id)).all()
    live = [b for b in bookings if b.status in ACTIVE]
    confirmed = [b for b in live if b.status in CONFIRMED]
    driver_name = plate = None
    if dep.driver_id:
        driver = db.get(Driver, dep.driver_id)
        user = db.get(User, driver.user_id) if driver else None
        driver_name = user.full_name if user else None
    if dep.vehicle_id:
        vehicle = db.get(Vehicle, dep.vehicle_id)
        plate = vehicle.plate_number if vehicle else None
    view.update({
        "allow_deposit": dep.allow_deposit, "balance_due_hours": dep.balance_due_hours,
        "refund_cutoff_hours": dep.refund_cutoff_hours, "driver_id": dep.driver_id, "vehicle_id": dep.vehicle_id,
        "driver_name": driver_name, "plate_number": plate,
        # The same car offered on other routes around this time; the first booking takes the car.
        "linked": [{"id": o.id, "destination": o.destination, "departs_at": _iso(o.departs_at),
                    "booked": o.status == "departed" or _has_booking(db, o.id)} for o in linked_departures(db, dep)],
        "seats_confirmed": sum(b.seats for b in confirmed),
        "seats_held": sum(b.seats for b in live if b.status == "awaiting_payment"),
        "seats_fully_paid": sum(b.seats for b in live if b.status == "paid"),
        "seats_checked_in": sum(b.seats for b in live if b.checked_in_at),
        "money_collected": str(sum((_money(b.amount_paid) for b in bookings), Decimal("0.00"))),
        "balance_outstanding": str(sum((balance(b) for b in confirmed), Decimal("0.00"))),
        "refunds_due": str(sum((_money(b.refund_amount) for b in bookings if b.refund_status == "due"),
                               Decimal("0.00"))),
        "departed_at": _iso(dep.departed_at), "completed_at": _iso(dep.completed_at),
        "bus_location": bus_location(db, dep),
        "open_sos": int(db.scalar(select(func.count(Incident.id)).where(
            Incident.travel_booking_id.in_([b.id for b in bookings] or [0]), Incident.status != "resolved")) or 0),
    })
    return view


@router.get("/admin/travel/departures")
def admin_departures(include_past: bool = False, db: Session = Depends(get_db),
                     _staff: User = Depends(require_staff("travel"))) -> list[dict]:
    expire_holds(db)
    query = select(TravelDeparture).order_by(TravelDeparture.departs_at)
    if not include_past:
        query = query.where(TravelDeparture.departs_at > _now() - timedelta(days=3))
    return [_admin_departure(db, d) for d in db.scalars(query).all()]


class TravelOptionsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    shared: bool
    private: bool
    bus: bool


@router.get("/admin/travel/options")
def admin_travel_options(db: Session = Depends(get_db), _staff: User = Depends(require_staff("travel"))) -> dict:
    return travel_options(db)


@router.put("/admin/travel/options")
def set_travel_options(payload: TravelOptionsIn, db: Session = Depends(get_db),
                       staff: User = Depends(require_staff("travel"))) -> dict:
    value = payload.model_dump()
    row = db.get(AppSetting, TRAVEL_OPTIONS_KEY)
    if row is None:
        db.add(AppSetting(key=TRAVEL_OPTIONS_KEY, value=json.dumps(value), updated_by_user_id=staff.id))
    else:
        row.value, row.updated_by_user_id = json.dumps(value), staff.id
    names = {"shared": "Shared car", "private": "Private car", "bus": "Bus"}
    _audit(db, staff.id, "travel.options_changed", "app_setting", TRAVEL_OPTIONS_KEY,
           "; ".join(f"{names[k]} {'on' if v else 'off'}" for k, v in value.items()))
    db.commit()
    return travel_options(db)


@router.get("/admin/travel/drivers")
def admin_bus_drivers(db: Session = Depends(get_db), _staff: User = Depends(require_staff("travel"))) -> list[dict]:
    """Approved drivers with an approved bus or car, to put on a departure."""
    rows = db.execute(select(Driver, User, Vehicle).join(User, Driver.user_id == User.id)
                      .join(Vehicle, Vehicle.driver_id == Driver.id)
                      .where(Driver.verification_status == "approved", User.is_active.is_(True),
                             Vehicle.vehicle_type.in_(TRAVEL_VEHICLE_TYPES), Vehicle.is_approved.is_(True))
                      .order_by(User.full_name)).all()
    out: dict[int, dict] = {}
    for driver, user, vehicle in rows:
        entry = out.setdefault(driver.id, {"driver_id": driver.id, "name": user.full_name, "phone": user.phone,
                                           "buses": []})
        entry["buses"].append({"vehicle_id": vehicle.id, "plate_number": vehicle.plate_number,
                               "seats": vehicle.capacity,
                               "kind": "bus" if vehicle.vehicle_type == "bus" else "car",
                               "name": vehicle_name(vehicle)})
    return list(out.values())


@router.post("/admin/travel/departures", status_code=201)
def admin_create_departure(payload: DepartureIn, db: Session = Depends(get_db),
                           staff: User = Depends(require_staff("travel"))) -> dict:
    dep = TravelDeparture(**_clean_departure(db, payload, None), status="open", created_by_user_id=staff.id)
    db.add(dep)
    db.flush()
    _audit(db, staff.id, "travel.departure_created", "travel_departure", dep.id,
           f"{dep.origin} to {dep.destination}, {dep.seats_total} seats at {_naira(dep.price_per_seat)}.")
    db.commit()
    return _admin_departure(db, dep)


def _departure(db: Session, departure_id: int) -> TravelDeparture:
    dep = db.get(TravelDeparture, departure_id)
    if dep is None:
        raise HTTPException(status_code=404, detail="Departure not found.")
    return dep


@router.put("/admin/travel/departures/{departure_id}")
def admin_update_departure(departure_id: int, payload: DepartureIn, db: Session = Depends(get_db),
                           staff: User = Depends(require_staff("travel"))) -> dict:
    dep = _departure(db, departure_id)
    if dep.status not in ("open", "closed"):
        raise HTTPException(status_code=409, detail="This departure can't be changed any more.")
    data = _clean_departure(db, payload, dep)
    moved = _aware(dep.departs_at) != data["departs_at"]
    if dep.price_per_seat != data["price_per_seat"] and seats_taken(db, dep.id):
        raise HTTPException(status_code=409, detail="Seats are already booked at the current price. "
                                                    "Create a new departure for a different price.")
    old_private = None if dep.private_price is None else _money(dep.private_price)
    new_private = None if data["private_price"] is None else _money(data["private_price"])
    if old_private != new_private and seats_taken(db, dep.id):
        raise HTTPException(status_code=409, detail="This car already has a booking. "
                                                    "The whole-car price can't change now.")
    if dep.sell_seats and not data["sell_seats"] and db.scalar(select(TravelBooking.id).where(
            TravelBooking.departure_id == dep.id, TravelBooking.status.in_(ACTIVE),
            TravelBooking.trip_type == "shared").limit(1)) is not None:
        raise HTTPException(status_code=409, detail="Seats are already booked on this car. "
                                                    "It can't become private-only now.")
    def _fees(src) -> tuple:
        get = (lambda k: getattr(src, k)) if isinstance(src, TravelDeparture) else src.get
        return tuple(None if get(k) is None else _money(get(k)) for k in (
            "home_pickup_fee", "home_pickup_per_km", "home_dropoff_fee", "home_dropoff_per_km")) + (
            get("home_pickup_max_km"), get("home_dropoff_max_km"), get("drop_off_latitude"), get("drop_off_longitude"))
    if _fees(dep) != _fees(data) and seats_taken(db, dep.id):
        raise HTTPException(status_code=409, detail="This car already has a booking. "
                                                    "Home pickup and drop-off prices can't change now.")
    for key, value in data.items():
        setattr(dep, key, value)
    _audit(db, staff.id, "travel.departure_updated", "travel_departure", dep.id, "Departure details changed.")
    if moved:
        users = db.scalars(select(TravelBooking.user_id).where(TravelBooking.departure_id == dep.id,
                                                               TravelBooking.status.in_(ACTIVE))).all()
        _notify(db, set(users), "Departure time changed",
                f"Your trip to {dep.destination} now leaves {data['departs_at'].astimezone(LAGOS):%a %d %b, %I:%M %p}.")
    db.commit()
    return _admin_departure(db, dep)


def credit_driver(db: Session, dep: TravelDeparture) -> EarningEntry | None:
    """Pay the bus driver what was collected, minus EkiMove's commission."""
    from app.earnings import commission_rate, split_fare  # avoid an import cycle

    if dep.driver_id is None:
        return None
    existing = db.scalar(select(EarningEntry).where(EarningEntry.travel_departure_id == dep.id,
                                                    EarningEntry.kind == "travel"))
    if existing is not None:
        return existing
    bookings = db.scalars(select(TravelBooking).where(TravelBooking.departure_id == dep.id)).all()
    kept = sum((_money(b.amount_paid) - _money(b.refund_amount if b.refund_status else 0) for b in bookings),
               Decimal("0.00"))
    # Home pickup fees pay for the driver's fuel in town, so EkiMove takes no commission on them.
    fees = sum((_money(b.pickup_fee) + _money(b.dropoff_fee) for b in bookings
                if not b.refund_status and _money(b.amount_paid) >= _money(b.amount_total)),
               Decimal("0.00"))
    fees = min(fees, kept)
    gross, commission, net = split_fare(kept - fees)
    gross, net = _money(gross + fees), _money(net + fees)
    if gross <= 0:
        return None
    entry = EarningEntry(driver_id=dep.driver_id, kind="travel", travel_departure_id=dep.id, gross=gross,
                         commission=commission, commission_percent=commission_rate(), amount=net,
                         note=f"Holiday travel: {dep.origin} to {dep.destination}, "
                              f"{_aware(dep.departs_at).astimezone(LAGOS):%d %b %Y}")
    db.add(entry)
    return entry


def _set_status(db: Session, dep: TravelDeparture, status: str, actor_id: int | None) -> None:
    allowed = {"open": ("closed",), "closed": ("open",), "departed": ("open", "closed"),
               "completed": ("departed",), "cancelled": ("open", "closed")}
    if dep.status not in allowed.get(status, ()):
        raise HTTPException(status_code=409, detail=f"A {dep.status} departure can't be marked {status}.")
    now = _now()
    dep.status = status
    bookings = db.scalars(select(TravelBooking).where(TravelBooking.departure_id == dep.id)).all()
    if status == "departed":
        dep.departed_at = now
    elif status == "completed":
        dep.completed_at = now
        credit_driver(db, dep)
    elif status == "cancelled":
        dep.cancelled_at = now
        for booking in bookings:
            if booking.status not in ACTIVE:
                continue
            booking.status, booking.cancelled_at = "cancelled", now
            if _money(booking.amount_paid) > 0:
                booking.refund_amount, booking.refund_status = _money(booking.amount_paid), "due"
        _notify(db, {b.user_id for b in bookings if b.status == "cancelled" and b.cancelled_at == now},
                "Departure cancelled",
                f"Sorry, the trip to {dep.destination} was cancelled. Any money you paid will be refunded.")
    _audit(db, actor_id, f"travel.departure_{status}", "travel_departure", dep.id, f"Marked {status}.")


class StatusIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["open", "closed", "departed", "completed", "cancelled"]


@router.post("/admin/travel/departures/{departure_id}/status")
def admin_departure_status(departure_id: int, payload: StatusIn, db: Session = Depends(get_db),
                           staff: User = Depends(require_staff("travel"))) -> dict:
    dep = _departure(db, departure_id)
    _set_status(db, dep, payload.status, staff.id)
    db.commit()
    return _admin_departure(db, dep)


def admin_buses_on_road(db: Session) -> list[dict]:
    """Student buses currently travelling, for the live map."""
    out = []
    for dep in db.scalars(select(TravelDeparture).where(TravelDeparture.status == "departed")).all():
        bus = _bus_details(db, dep)
        out.append({"departure_id": dep.id, "route": f"{dep.origin} to {dep.destination}",
                    "driver_name": bus["driver_name"], "plate_number": bus["plate_number"],
                    "seats_booked": sum(b.seats for b in db.scalars(select(TravelBooking).where(
                        TravelBooking.departure_id == dep.id, TravelBooking.status.in_(CONFIRMED))).all()),
                    "departed_at": _iso(dep.departed_at), "location": bus_location(db, dep)})
    return out


def _manifest_row(db: Session, booking: TravelBooking, private: bool) -> dict:
    user = db.get(User, booking.user_id)
    row = {
        "booking_id": booking.id, "ticket_code": booking.ticket_code, "status": booking.status,
        "seats": booking.seats, "traveller_names": booking.traveller_names or [],
        "trip_type": booking.trip_type,
        "booked_by": user.full_name if user else None,
        "fully_paid": booking.status == "paid", "balance": str(balance(booking)),
        "checked_in": booking.checked_in_at is not None,
        **pickup_view(booking),
    }
    if booking.pickup_mode == "home" or booking.dropoff_mode == "home":
        # The driver needs the number to find a home-pickup passenger.
        row["phone"] = user.phone if user else None
    if private:
        row.update({"phone": user.phone if user else None, "matric_number": booking.matric_number,
                    "kin_phone": booking.kin_phone, "amount_paid": str(_money(booking.amount_paid)),
                    "amount_total": str(_money(booking.amount_total)), "payment_option": booking.payment_option,
                    "share_with_school": booking.share_with_school,
                    "refund_amount": str(_money(booking.refund_amount)) if booking.refund_amount is not None else None,
                    "refund_status": booking.refund_status, "created_at": _iso(booking.created_at)})
    return row


@router.get("/admin/travel/departures/{departure_id}/manifest")
def admin_manifest(departure_id: int, db: Session = Depends(get_db),
                   _staff: User = Depends(require_staff("travel"))) -> dict:
    dep = _departure(db, departure_id)
    rows = db.scalars(select(TravelBooking).where(TravelBooking.departure_id == dep.id,
                                                  TravelBooking.status != "expired").order_by(TravelBooking.id)).all()
    return {"departure": _admin_departure(db, dep), "bookings": [_manifest_row(db, b, True) for b in rows]}


class PaymentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    amount: Decimal = Field(gt=0, le=10_000_000)
    method: Literal["cash", "bank_transfer"]
    reference: str | None = Field(default=None, max_length=120)


def _booking(db: Session, booking_id: int) -> TravelBooking:
    booking = db.get(TravelBooking, booking_id)
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    return booking


@router.post("/admin/travel/bookings/{booking_id}/payments")
def admin_record_payment(booking_id: int, payload: PaymentIn, db: Session = Depends(get_db),
                         staff: User = Depends(require_staff("travel", "finance"))) -> dict:
    booking = _booking(db, booking_id)
    if booking.status not in ("awaiting_payment", "reserved", "expired"):
        raise HTTPException(status_code=409, detail="This booking isn't waiting for payment.")
    if booking.status == "expired":
        dep = db.get(TravelDeparture, booking.departure_id)
        if dep.seats_total - seats_taken(db, dep.id) < seats_needed(dep, booking) or (
                seats_taken(db, dep.id) == 0 and car_taken_by(db, dep) is not None):
            raise HTTPException(status_code=409, detail="This hold expired and there are no free seats now.")
        booking.status = "awaiting_payment"
    amount = _money(payload.amount)
    if amount > balance(booking):
        raise HTTPException(status_code=422, detail=f"That's more than the balance of {_naira(balance(booking))}.")
    reference = (payload.reference or "").strip() or None
    if reference and db.scalar(select(TravelPayment.id).where(TravelPayment.reference == reference)):
        raise HTTPException(status_code=409, detail="A payment with this reference is already recorded.")
    apply_payment(db, booking, amount, payload.method, reference, staff.id)
    db.commit()
    return _manifest_row(db, booking, True)


class RefundPaidIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference: str = Field(min_length=3, max_length=120)


@router.post("/admin/travel/bookings/{booking_id}/refund-paid")
def admin_refund_paid(booking_id: int, payload: RefundPaidIn, db: Session = Depends(get_db),
                      staff: User = Depends(require_staff("travel", "finance"))) -> dict:
    booking = _booking(db, booking_id)
    if booking.refund_status != "due":
        raise HTTPException(status_code=409, detail="No refund is due on this booking.")
    booking.refund_status, booking.refund_reference = "paid", payload.reference.strip()
    _audit(db, staff.id, "travel.refund_paid", "travel_booking", booking.id,
           f"Refund of {_naira(booking.refund_amount)} paid ({booking.refund_reference}).")
    _notify(db, booking.user_id, "Refund sent", f"Your refund of {_naira(booking.refund_amount)} has been sent.")
    db.commit()
    return _manifest_row(db, booking, True)


def _check_in(db: Session, dep: TravelDeparture, code: str, actor_id: int) -> TravelBooking:
    code = "".join(code.split()).upper()
    booking = db.scalar(select(TravelBooking).where(TravelBooking.ticket_code == code))
    if booking is None or booking.departure_id != dep.id:
        raise HTTPException(status_code=404, detail="No ticket with that code on this trip.")
    if dep.status in ("completed", "cancelled"):
        raise HTTPException(status_code=409, detail=f"This departure is {dep.status}.")
    if booking.status != "paid":
        if booking.status == "reserved":
            raise HTTPException(status_code=409, detail=f"Balance of {_naira(balance(booking))} isn't paid yet. "
                                                        "They can pay it in the app now.")
        raise HTTPException(status_code=409, detail="This ticket isn't valid (not paid or cancelled).")
    if booking.checked_in_at is None:
        booking.checked_in_at = _now()
        _audit(db, actor_id, "travel.checked_in", "travel_booking", booking.id, f"Boarded ({booking.ticket_code}).")
    return booking


class CheckInIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(min_length=4, max_length=20)


@router.post("/admin/travel/departures/{departure_id}/check-in")
def admin_check_in(departure_id: int, payload: CheckInIn, db: Session = Depends(get_db),
                   staff: User = Depends(require_staff("travel"))) -> dict:
    booking = _check_in(db, _departure(db, departure_id), payload.code, staff.id)
    db.commit()
    return _manifest_row(db, booking, True)


class MessageIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(min_length=3, max_length=300)


@router.post("/admin/travel/departures/{departure_id}/message")
def admin_message_travellers(departure_id: int, payload: MessageIn, db: Session = Depends(get_db),
                             staff: User = Depends(require_staff("travel"))) -> dict:
    dep = _departure(db, departure_id)
    users = set(db.scalars(select(TravelBooking.user_id).where(TravelBooking.departure_id == dep.id,
                                                               TravelBooking.status.in_(CONFIRMED))).all())
    _notify(db, users, f"Your trip to {dep.destination}", " ".join(payload.message.split()))
    _audit(db, staff.id, "travel.message", "travel_departure", dep.id, f"Message to {len(users)} traveller(s).")
    db.commit()
    return {"sent_to": len(users)}


def _report_rows(db: Session, origin: str | None, date_from: date | None, date_to: date | None):
    query = (select(TravelBooking, TravelDeparture).join(TravelDeparture, TravelBooking.departure_id == TravelDeparture.id)
             .where(TravelBooking.status.in_(CONFIRMED), TravelDeparture.status != "cancelled"))
    if origin:
        query = query.where(func.lower(TravelDeparture.origin) == origin.lower())
    if date_from:
        query = query.where(TravelDeparture.departs_at >= datetime.combine(date_from, time.min, LAGOS))
    if date_to:
        query = query.where(TravelDeparture.departs_at < datetime.combine(date_to + timedelta(days=1), time.min, LAGOS))
    return db.execute(query.order_by(TravelDeparture.departs_at, TravelBooking.id)).all()


@router.get("/admin/travel/report")
def admin_travel_report(origin: str | None = Query(default=None, max_length=80), date_from: date | None = None,
                        date_to: date | None = None, db: Session = Depends(get_db),
                        _staff: User = Depends(require_staff("travel"))) -> dict:
    rows = _report_rows(db, origin, date_from, date_to)
    by_destination: dict[str, dict] = {}
    by_day: dict[str, int] = {}
    departures = set()
    for booking, dep in rows:
        entry = by_destination.setdefault(dep.destination, {"destination": dep.destination, "travellers": 0,
                                                            "departures": set()})
        entry["travellers"] += booking.seats
        entry["departures"].add(dep.id)
        day = _aware(dep.departs_at).astimezone(LAGOS).date().isoformat()
        by_day[day] = by_day.get(day, 0) + booking.seats
        departures.add(dep.id)
    return {
        "origin": origin, "date_from": date_from.isoformat() if date_from else None,
        "date_to": date_to.isoformat() if date_to else None,
        "travellers": sum(b.seats for b, _ in rows), "departures": len(departures),
        "boarded": sum(b.seats for b, _ in rows if b.checked_in_at),
        "by_destination": sorted(({**e, "departures": len(e["departures"])} for e in by_destination.values()),
                                 key=lambda e: -e["travellers"]),
        "by_day": [{"date": d, "travellers": n} for d, n in sorted(by_day.items())],
        "named_travellers": sum(b.seats for b, _ in rows if b.share_with_school),
    }


@router.get("/admin/travel/report.csv")
def admin_travel_report_csv(origin: str | None = Query(default=None, max_length=80), date_from: date | None = None,
                            date_to: date | None = None, db: Session = Depends(get_db),
                            staff: User = Depends(require_staff("travel"))) -> Response:
    """Travellers for the school. Names only for students who agreed to share them."""
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["Date", "Time", "From", "To", "Traveller", "Matric number", "Ticket", "Boarded"])
    hidden = 0
    for booking, dep in _report_rows(db, origin, date_from, date_to):
        when = _aware(dep.departs_at).astimezone(LAGOS)
        if not booking.share_with_school:
            hidden += booking.seats
            continue
        for name in booking.traveller_names or []:
            writer.writerow([f"{when:%Y-%m-%d}", f"{when:%H:%M}", dep.origin, dep.destination, name,
                             booking.matric_number or "", booking.ticket_code,
                             "Yes" if booking.checked_in_at else "No"])
    if hidden:
        writer.writerow([])
        writer.writerow([f"{hidden} more traveller(s) did not agree to share their names and are only counted."])
    _audit(db, staff.id, "travel.report_exported", "travel_report", origin or "all", "School travel list exported.")
    db.commit()
    name = f"ekimove-travel-{(origin or 'all').lower().replace(' ', '-')}.csv"
    return Response(out.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ---------------------------------------------------------------- bus drivers

def _my_driver(db: Session, user: User) -> Driver:
    driver = db.scalar(select(Driver).where(Driver.user_id == user.id))
    if driver is None:
        raise HTTPException(status_code=403, detail="Only drivers can do this.")
    return driver


@router.get("/driver/travel")
def driver_departures(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    driver = _my_driver(db, current_user)
    deps = db.scalars(select(TravelDeparture).where(
        TravelDeparture.driver_id == driver.id, TravelDeparture.status != "cancelled",
        TravelDeparture.departs_at > _now() - timedelta(days=2)).order_by(TravelDeparture.departs_at)).all()
    out = []
    for dep in deps:
        rows = db.scalars(select(TravelBooking).where(TravelBooking.departure_id == dep.id,
                                                      TravelBooking.status.in_(CONFIRMED))
                          .order_by(TravelBooking.id)).all()
        view = departure_view(db, dep)
        view["passengers"] = [_manifest_row(db, b, False) for b in rows]
        view["seats_booked"] = sum(b.seats for b in rows)
        view["seats_checked_in"] = sum(b.seats for b in rows if b.checked_in_at)
        out.append(view)
    return out


def _drivers_departure(db: Session, user: User, departure_id: int) -> TravelDeparture:
    driver = _my_driver(db, user)
    dep = db.get(TravelDeparture, departure_id)
    if dep is None or dep.driver_id != driver.id:
        raise HTTPException(status_code=404, detail="Departure not found.")
    return dep


@router.post("/driver/travel/{departure_id}/check-in")
def driver_check_in(departure_id: int, payload: CheckInIn, current_user: User = Depends(get_current_user),
                    db: Session = Depends(get_db)) -> dict:
    booking = _check_in(db, _drivers_departure(db, current_user, departure_id), payload.code, current_user.id)
    db.commit()
    return _manifest_row(db, booking, False)


@router.post("/driver/travel/bookings/{booking_id}/on-my-way")
def driver_on_my_way(booking_id: int, current_user: User = Depends(get_current_user),
                     db: Session = Depends(get_db)) -> dict:
    booking = db.get(TravelBooking, booking_id)
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found.")
    dep = _drivers_departure(db, current_user, booking.departure_id)
    if booking.pickup_mode != "home" or booking.status not in CONFIRMED:
        raise HTTPException(status_code=409, detail="This passenger meets you at the pickup point.")
    if dep.status not in ("open", "closed"):
        raise HTTPException(status_code=409, detail="This trip has already left.")
    if booking.driver_on_way_at is None:
        booking.driver_on_way_at = _now()
        _audit(db, current_user.id, "travel.driver_on_way", "travel_booking", booking.id, "Driver on the way to pickup.")
        _notify(db, booking.user_id, "Your driver is on the way",
                f"Your EkiMove driver is coming to {'your pinned location' if booking.pickup_address in (None, PINNED_ONLY) else booking.pickup_address}. "
                "Follow the car on your ticket, and "
                "have your trip code ready.")
    db.commit()
    return _manifest_row(db, booking, False)


class DriverStatusIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["departed", "completed"]


@router.post("/driver/travel/{departure_id}/status")
def driver_departure_status(departure_id: int, payload: DriverStatusIn,
                            current_user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    dep = _drivers_departure(db, current_user, departure_id)
    _set_status(db, dep, payload.status, current_user.id)
    db.commit()
    return departure_view(db, dep)
