"""Private car hire, and shared seats, at the passenger's own day.

Admin sets the routes (one whole-car price each) and a pool of cars. A passenger picks a route, a date and a
time at least six hours ahead; the app gives the trip to a car in the pool that is free then. Behind the scenes
each hire becomes a one-car departure with a private booking, so tickets, payments, the driver's trip page,
check-in and payouts all work as they do for scheduled trips.

Shared seats work the same way on any day: each route has a seat price and a usual departure time. The first
passenger to pick a day starts that day's shared trip (no car yet); later passengers for that day join it until
it's full, then a second trip starts. EkiMove assigns the car and can move the time (passengers are told).
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import travel
from app.auth import get_current_user, require_staff
from app.database import get_db
from app.driver_applications import vehicle_name
from app.models import Driver, PrivateCar, PrivateRoute, TravelBooking, TravelDeparture, User, Vehicle

router = APIRouter(prefix="/api/v1", tags=["private hire"])

MIN_NOTICE = timedelta(hours=6)    # a private car is booked at least this far ahead
MAX_AHEAD = timedelta(days=60)
HIRE_SEATS = 4                     # a private car takes up to four passengers


def _when(value: datetime) -> datetime:
    return (value.replace(tzinfo=travel.LAGOS) if value.tzinfo is None else value).astimezone(timezone.utc)


def route_view(route: PrivateRoute) -> dict:
    m = travel._money
    return {
        "id": route.id, "origin": route.origin, "pickup_spot": route.pickup_spot,
        "destination": route.destination, "drop_off": route.drop_off,
        "drop_off_latitude": route.drop_off_latitude, "drop_off_longitude": route.drop_off_longitude,
        "price": str(m(route.price)), "deposit_percent": route.deposit_percent,
        "seat_price": None if route.seat_price is None else str(m(route.seat_price)),
        "shared_time": route.shared_time or "07:00",
        "balance_due_hours": route.balance_due_hours, "refund_cutoff_hours": route.refund_cutoff_hours,
        "home_pickup_fee": None if route.home_pickup_fee is None else str(m(route.home_pickup_fee)),
        "home_pickup_per_km": None if route.home_pickup_per_km is None else str(m(route.home_pickup_per_km)),
        "home_pickup_max_km": route.home_pickup_max_km,
        "home_dropoff_fee": None if route.home_dropoff_fee is None else str(m(route.home_dropoff_fee)),
        "home_dropoff_per_km": None if route.home_dropoff_per_km is None else str(m(route.home_dropoff_per_km)),
        "home_dropoff_max_km": route.home_dropoff_max_km,
        "notes": route.notes, "is_active": route.is_active,
    }


def template(route: PrivateRoute, departs_at: datetime) -> TravelDeparture:
    """A departure for this route at this time, not saved: used to price and check a hire."""
    return TravelDeparture(
        origin=route.origin, pickup_spot=route.pickup_spot, destination=route.destination, drop_off=route.drop_off,
        departs_at=departs_at, seats_total=HIRE_SEATS, price_per_seat=route.price, private_price=route.price,
        sell_seats=False, allow_deposit=True, deposit_percent=route.deposit_percent,
        balance_due_hours=route.balance_due_hours, refund_cutoff_hours=route.refund_cutoff_hours,
        home_pickup_fee=route.home_pickup_fee, home_pickup_per_km=route.home_pickup_per_km,
        home_pickup_max_km=route.home_pickup_max_km, drop_off_latitude=route.drop_off_latitude,
        drop_off_longitude=route.drop_off_longitude, home_dropoff_fee=route.home_dropoff_fee,
        home_dropoff_per_km=route.home_dropoff_per_km, home_dropoff_max_km=route.home_dropoff_max_km,
        notes=route.notes, status="open", private_route_id=route.id,
    )


def shared_when(route: PrivateRoute, day: date) -> datetime:
    """The route's usual departure time on this day, Nigerian time."""
    hour, minute = (int(x) for x in (route.shared_time or "07:00").split(":"))
    return datetime.combine(day, time(hour, minute), tzinfo=travel.LAGOS).astimezone(timezone.utc)


def shared_template(route: PrivateRoute, departs_at: datetime) -> TravelDeparture:
    """A shared trip on this route on a day a passenger picked: sold by the seat, car assigned later."""
    return TravelDeparture(
        origin=route.origin, pickup_spot=route.pickup_spot, destination=route.destination, drop_off=route.drop_off,
        departs_at=departs_at, seats_total=HIRE_SEATS, price_per_seat=route.seat_price, private_price=None,
        sell_seats=True, allow_deposit=route.deposit_percent > 0, deposit_percent=max(10, route.deposit_percent),
        balance_due_hours=route.balance_due_hours, refund_cutoff_hours=route.refund_cutoff_hours,
        drop_off_latitude=route.drop_off_latitude, drop_off_longitude=route.drop_off_longitude,
        notes=route.notes, status="open", shared_route_id=route.id,
    )


def shared_trip_on(db: Session, route: PrivateRoute, day: date, seats: int) -> TravelDeparture | None:
    """That day's shared trip on this route with room for these seats, if one has started."""
    start = datetime.combine(day, time(0, 0), tzinfo=travel.LAGOS).astimezone(timezone.utc)
    trips = db.scalars(select(TravelDeparture).where(
        TravelDeparture.shared_route_id == route.id, TravelDeparture.status == "open",
        TravelDeparture.departs_at >= start, TravelDeparture.departs_at < start + timedelta(days=1))
        .order_by(TravelDeparture.departs_at, TravelDeparture.id)).all()
    for dep in trips:
        if dep.seats_total - travel.seats_taken(db, dep.id) >= seats:
            return dep
    return None


def _check_time(departs_at: datetime) -> None:
    now = travel._now()
    if departs_at < now + MIN_NOTICE:
        raise HTTPException(status_code=422, detail="Book a private car at least 6 hours ahead. "
                                                    "Choose a later time.")
    if departs_at > now + MAX_AHEAD:
        raise HTTPException(status_code=422, detail="Private cars can be booked up to 60 days ahead.")


def _vehicle_busy(db: Session, vehicle_id: int, departs_at: datetime, driver_id: int | None = None) -> bool:
    """The car, or its driver in any vehicle, is booked (or on the road) within 12 hours of this time."""
    who = TravelDeparture.vehicle_id == vehicle_id
    if driver_id is not None:
        who = who | (TravelDeparture.driver_id == driver_id)
    near = db.scalars(select(TravelDeparture).where(
        who,
        TravelDeparture.status.in_(("open", "closed", "departed")),
        TravelDeparture.departs_at > departs_at - travel.CAR_LINK_WINDOW,
        TravelDeparture.departs_at < departs_at + travel.CAR_LINK_WINDOW)).all()
    return any(d.status == "departed" or travel._has_booking(db, d.id) for d in near)


def pool(db: Session, seats: int = 1) -> list[tuple[PrivateCar, Vehicle, Driver]]:
    rows = db.execute(select(PrivateCar, Vehicle, Driver).join(Vehicle, Vehicle.id == PrivateCar.vehicle_id)
                      .join(Driver, Driver.id == PrivateCar.driver_id).join(User, User.id == Driver.user_id)
                      .where(PrivateCar.is_active.is_(True), Vehicle.is_approved.is_(True),
                             Vehicle.driver_id == Driver.id, Vehicle.capacity >= seats,
                             Driver.verification_status == "approved", User.is_active.is_(True))).all()
    return [tuple(r) for r in rows]


def free_car(db: Session, departs_at: datetime, seats: int = 1):
    """A pool car free at this time; the one that has waited longest since its last hire goes first."""
    candidates = []
    for car, vehicle, driver in pool(db, seats):
        if _vehicle_busy(db, vehicle.id, departs_at, driver.id):
            continue
        last = db.scalar(select(func.max(TravelDeparture.departs_at)).where(
            TravelDeparture.vehicle_id == vehicle.id, TravelDeparture.private_route_id.is_not(None)))
        candidates.append((travel._aware(last) if last else datetime.min.replace(tzinfo=timezone.utc), car.id,
                           car, vehicle, driver))
    candidates.sort(key=lambda c: (c[0], c[1]))
    return candidates[0][2:] if candidates else None


def _route(db: Session, route_id: int, active_only: bool = True) -> PrivateRoute:
    route = db.get(PrivateRoute, route_id)
    if route is None or (active_only and not route.is_active):
        raise HTTPException(status_code=404, detail="That route isn't available.")
    return route


# Passengers -----------------------------------------------------------------------------------------------

@router.get("/travel/private-routes")
def private_routes(db: Session = Depends(get_db)) -> dict:
    options = travel.travel_options(db)
    routes = db.scalars(select(PrivateRoute).where(PrivateRoute.is_active.is_(True))
                        .order_by(PrivateRoute.destination)).all()
    return {"enabled": bool(options["private"] and routes and pool(db)),
            "shared_enabled": bool(options["shared"] and any(r.seat_price is not None for r in routes)),
            "routes": [route_view(r) for r in routes], "min_notice_hours": int(MIN_NOTICE.total_seconds() // 3600)}


def _shared_route(db: Session, route_id: int) -> PrivateRoute:
    route = _route(db, route_id)
    if route.seat_price is None:
        raise HTTPException(status_code=404, detail="Shared seats aren't sold on this route. Book a private car.")
    return route


def _shared_day(route: PrivateRoute, day: date) -> datetime:
    when = shared_when(route, day)
    now = travel._now()
    if when < now + MIN_NOTICE:
        raise HTTPException(status_code=422, detail="That day's trip leaves too soon to book here. Choose a later "
                                                    "day, or pick a trip from the list below.")
    if when > now + MAX_AHEAD:
        raise HTTPException(status_code=422, detail="Shared seats can be booked up to 60 days ahead.")
    return when


@router.get("/travel/shared-routes/{route_id}/check")
def check_shared(route_id: int, day: date = Query(alias="date"), seats: int = Query(default=1, ge=1, le=HIRE_SEATS),
                 db: Session = Depends(get_db)) -> dict:
    """The shared trip for this route on this day, as the booking form shows it."""
    route = _shared_route(db, route_id)
    when = _shared_day(route, day)
    dep = shared_trip_on(db, route, day, seats)
    view = travel.departure_view(db, dep) if dep else travel.departure_view(db, shared_template(route, when))
    if dep is None:
        view.update(id=f"share-{route.id}-{day.isoformat()}")
    view["shared_route_id"] = route.id
    available = bool(travel.travel_options(db)["shared"] and view["shared_available"])
    return {"available": available, "joining": dep is not None, "departure": view}


class SharedBookingIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    route_id: int
    day: date = Field(alias="date")
    seats: int = Field(ge=1, le=HIRE_SEATS)
    traveller_names: list[str] = Field(min_length=1, max_length=HIRE_SEATS)
    payment_option: str = "full"
    matric_number: str | None = Field(default=None, max_length=40)
    kin_phone: str | None = Field(default=None, max_length=20)
    share_with_school: bool = False
    email: str | None = Field(default=None, max_length=254)


@router.post("/travel/shared-bookings", status_code=201)
def book_shared(payload: SharedBookingIn, current_user: User = Depends(get_current_user),
                db: Session = Depends(get_db)) -> dict:
    route = _shared_route(db, payload.route_id)
    when = _shared_day(route, payload.day)
    if not travel.travel_options(db)["shared"]:
        raise HTTPException(status_code=409, detail="Shared seats aren't available right now.")
    # One booking at a time per route, so two passengers don't each start a trip for the same day.
    db.execute(select(PrivateRoute.id).where(PrivateRoute.id == route.id).with_for_update())
    dep = shared_trip_on(db, route, payload.day, payload.seats)
    if dep is None:
        dep = shared_template(route, when)
        dep.created_by_user_id = current_user.id
        db.add(dep)
        db.flush()
    data = payload.model_dump(exclude={"route_id", "day"})
    return travel.book_seats(travel.BookingIn(departure_id=dep.id, trip_type="shared", **data), current_user, db)


@router.get("/travel/private-routes/{route_id}/check")
def check_private(route_id: int, departs_at: datetime, seats: int = Query(default=1, ge=1, le=HIRE_SEATS),
                  db: Session = Depends(get_db)) -> dict:
    """Is a car free then? Returns the trip as the booking form shows it."""
    route = _route(db, route_id)
    when = _when(departs_at)
    _check_time(when)
    dep = template(route, when)
    view = travel.departure_view(db, dep)
    view.update(id=f"hire-{route.id}", private_route_id=route.id)
    available = travel.travel_options(db)["private"] and free_car(db, when, seats) is not None
    view["private_available"] = bool(available)
    view["bookable"] = bool(available)
    return {"available": bool(available), "departure": view}


class PrivateBookingIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    route_id: int
    departs_at: datetime
    seats: int = Field(ge=1, le=HIRE_SEATS)
    traveller_names: list[str] = Field(min_length=1, max_length=HIRE_SEATS)
    payment_option: str = "full"
    matric_number: str | None = Field(default=None, max_length=40)
    kin_phone: str | None = Field(default=None, max_length=20)
    share_with_school: bool = False
    email: str | None = Field(default=None, max_length=254)
    pickup_mode: str = "spot"
    pickup_address: str | None = Field(default=None, max_length=200)
    pickup_latitude: float | None = Field(default=None, ge=-90, le=90)
    pickup_longitude: float | None = Field(default=None, ge=-180, le=180)
    dropoff_mode: str = "spot"
    dropoff_address: str | None = Field(default=None, max_length=200)
    dropoff_latitude: float | None = Field(default=None, ge=-90, le=90)
    dropoff_longitude: float | None = Field(default=None, ge=-180, le=180)


@router.post("/travel/private-bookings", status_code=201)
def book_private(payload: PrivateBookingIn, current_user: User = Depends(get_current_user),
                 db: Session = Depends(get_db)) -> dict:
    route = _route(db, payload.route_id)
    when = _when(payload.departs_at)
    _check_time(when)
    if not travel.travel_options(db)["private"]:
        raise HTTPException(status_code=409, detail="Private cars aren't available right now.")
    # One hire at a time, so two passengers can't be given the same car.
    db.execute(select(PrivateCar.id).where(PrivateCar.is_active.is_(True)).with_for_update())
    found = free_car(db, when, payload.seats)
    if found is None:
        raise HTTPException(status_code=409, detail="No private car is free at that time. Try another time, "
                                                    "or call EkiMove.")
    _car, vehicle, driver = found
    dep = template(route, when)
    dep.driver_id, dep.vehicle_id = driver.id, vehicle.id
    dep.seats_total = max(1, min(vehicle.capacity, HIRE_SEATS))
    dep.created_by_user_id = current_user.id
    db.add(dep)
    db.flush()
    data = payload.model_dump(exclude={"route_id", "departs_at"})
    result = travel.book_seats(travel.BookingIn(departure_id=dep.id, trip_type="private", **data), current_user, db)
    user = db.get(User, driver.user_id)
    if user is not None:
        travel._notify(db, user.id, "New private trip",
                       f"{route.origin} to {route.destination}, {travel._iso(when)[:16].replace('T', ' ')}. "
                       "Open Travel trips for the passenger's details.", url="/driver/travel")
        db.commit()
    return result


def cancel_empty_hires(db: Session) -> bool:
    """A hire whose booking expired or was cancelled frees its car: close the empty trip."""
    changed = False
    empty = db.scalars(select(TravelDeparture).where(
        TravelDeparture.private_route_id.is_not(None) | TravelDeparture.private_request_id.is_not(None)
        | TravelDeparture.shared_route_id.is_not(None) | TravelDeparture.hire_hours.is_not(None),
                                                     TravelDeparture.status.in_(("open", "closed")))).all()
    for dep in empty:
        # A trip being created right now has no booking yet: only close ones whose bookings all ended.
        ever = db.scalar(select(TravelBooking.id).where(TravelBooking.departure_id == dep.id).limit(1))
        stale = ever is None and dep.created_at is not None \
            and travel._aware(dep.created_at) < travel._now() - timedelta(minutes=30)
        if (ever is not None and not travel._has_booking(db, dep.id)) or stale:
            dep.status = "cancelled"
            changed = True
    return changed


# Admin ------------------------------------------------------------------------------------------------------

class PrivateRouteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    origin: str = Field(default="Ado-Ekiti", min_length=2, max_length=80)
    pickup_spot: str = Field(min_length=2, max_length=160)
    destination: str = Field(min_length=2, max_length=80)
    drop_off: str | None = Field(default=None, max_length=160)
    drop_off_latitude: float | None = Field(default=None, ge=-90, le=90)
    drop_off_longitude: float | None = Field(default=None, ge=-180, le=180)
    price: Decimal = Field(ge=0, le=5_000_000)
    # Shared seats on any day: the price of one seat (empty = private cars only) and the usual time.
    seat_price: Decimal | None = Field(default=None, ge=0, le=1_000_000)
    shared_time: str = Field(default="07:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    deposit_percent: int = Field(default=30, ge=0, le=100)
    balance_due_hours: int = Field(default=0, ge=0, le=168)
    refund_cutoff_hours: int = Field(default=24, ge=0, le=336)
    home_pickup_fee: Decimal | None = Field(default=None, ge=0, le=100_000)
    home_pickup_per_km: Decimal | None = Field(default=None, ge=0, le=5_000)
    home_pickup_max_km: int = Field(default=40, ge=15, le=150)
    home_dropoff_fee: Decimal | None = Field(default=None, ge=0, le=200_000)
    home_dropoff_per_km: Decimal | None = Field(default=None, ge=0, le=5_000)
    home_dropoff_max_km: int = Field(default=30, ge=5, le=150)
    notes: str | None = Field(default=None, max_length=500)
    is_active: bool = True


def _clean_route(payload: PrivateRouteIn) -> dict:
    data = payload.model_dump()
    for key in ("origin", "pickup_spot", "destination", "drop_off", "notes"):
        if isinstance(data[key], str):
            data[key] = " ".join(data[key].split()) or None
    if (data["drop_off_latitude"] is None) != (data["drop_off_longitude"] is None):
        raise HTTPException(status_code=422, detail="Pin the drop-off point again.")
    if data["home_dropoff_fee"] is not None and data["drop_off_latitude"] is None:
        raise HTTPException(status_code=422, detail="Pin the drop-off point on the map, so home drop-offs can be "
                                                    "priced by distance from it.")
    if data["home_pickup_fee"] is None:
        data["home_pickup_per_km"] = None
    if data["home_dropoff_fee"] is None:
        data["home_dropoff_per_km"] = None
    return data


@router.get("/admin/travel/private-routes")
def admin_routes(db: Session = Depends(get_db), _staff: User = Depends(require_staff("travel"))) -> list[dict]:
    return [route_view(r) for r in db.scalars(select(PrivateRoute).order_by(PrivateRoute.destination)).all()]


@router.post("/admin/travel/private-routes", status_code=201)
def create_route(payload: PrivateRouteIn, db: Session = Depends(get_db),
                 staff: User = Depends(require_staff("travel"))) -> dict:
    route = PrivateRoute(**_clean_route(payload))
    db.add(route)
    db.flush()
    travel._audit(db, staff.id, "travel.private_route_created", "private_route", route.id,
                  f"{route.origin} to {route.destination}, {route.price}.")
    db.commit()
    return route_view(route)


@router.put("/admin/travel/private-routes/{route_id}")
def update_route(route_id: int, payload: PrivateRouteIn, db: Session = Depends(get_db),
                 staff: User = Depends(require_staff("travel"))) -> dict:
    route = _route(db, route_id, active_only=False)
    for key, value in _clean_route(payload).items():
        setattr(route, key, value)
    travel._audit(db, staff.id, "travel.private_route_changed", "private_route", route.id,
                  f"{route.origin} to {route.destination}, {route.price}, {'on' if route.is_active else 'off'}.")
    db.commit()
    return route_view(route)


def _car_view(db: Session, car: PrivateCar) -> dict:
    vehicle = db.get(Vehicle, car.vehicle_id)
    driver = db.get(Driver, car.driver_id)
    user = db.get(User, driver.user_id) if driver else None
    upcoming = db.scalars(select(TravelDeparture).where(
        TravelDeparture.vehicle_id == car.vehicle_id, TravelDeparture.private_route_id.is_not(None),
        TravelDeparture.status.in_(("open", "closed", "departed")),
        TravelDeparture.departs_at > travel._now() - timedelta(hours=12)).order_by(TravelDeparture.departs_at)).all()
    return {
        "id": car.id, "vehicle_id": car.vehicle_id, "driver_id": car.driver_id, "is_active": car.is_active,
        "driver_name": user.full_name if user else None, "driver_phone": user.phone if user else None,
        "plate_number": vehicle.plate_number if vehicle else None,
        "vehicle": vehicle_name(vehicle) if vehicle else None, "seats": vehicle.capacity if vehicle else None,
        "hires": [{"departure_id": d.id, "destination": d.destination, "departs_at": travel._iso(d.departs_at)}
                  for d in upcoming if travel._has_booking(db, d.id) or d.status == "departed"],
    }


@router.get("/admin/travel/private-cars")
def admin_cars(db: Session = Depends(get_db), _staff: User = Depends(require_staff("travel"))) -> list[dict]:
    return [_car_view(db, c) for c in db.scalars(select(PrivateCar).order_by(PrivateCar.id)).all()]


class PrivateCarIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    vehicle_id: int


@router.post("/admin/travel/private-cars", status_code=201)
def add_car(payload: PrivateCarIn, db: Session = Depends(get_db),
            staff: User = Depends(require_staff("travel"))) -> dict:
    vehicle = db.get(Vehicle, payload.vehicle_id)
    driver = db.get(Driver, vehicle.driver_id) if vehicle else None
    if vehicle is None or driver is None or not vehicle.is_approved or vehicle.vehicle_type not in ("car", "standard") \
            or driver.verification_status != "approved":
        raise HTTPException(status_code=422, detail="Choose an approved car of an approved driver.")
    car = db.scalar(select(PrivateCar).where(PrivateCar.vehicle_id == vehicle.id))
    if car is None:
        car = PrivateCar(vehicle_id=vehicle.id, driver_id=driver.id)
        db.add(car)
    car.is_active = True
    db.flush()
    travel._audit(db, staff.id, "travel.private_car_added", "private_car", car.id, f"{vehicle.plate_number} added.")
    db.commit()
    return _car_view(db, car)


class PrivateCarStatusIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    is_active: bool


@router.put("/admin/travel/private-cars/{car_id}")
def set_car(car_id: int, payload: PrivateCarStatusIn, db: Session = Depends(get_db),
            staff: User = Depends(require_staff("travel"))) -> dict:
    car = db.get(PrivateCar, car_id)
    if car is None:
        raise HTTPException(status_code=404, detail="Car not found.")
    car.is_active = payload.is_active
    travel._audit(db, staff.id, "travel.private_car_changed", "private_car", car.id,
                  "Available for private hire." if car.is_active else "Taken out of private hire.")
    db.commit()
    return _car_view(db, car)
