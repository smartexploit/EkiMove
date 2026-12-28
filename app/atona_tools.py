"""More Atọ́nà tools: live facts, every kind of booking, payment checks,
driver arrival times, cancellation terms, a hand-off to the support team,
ready-made buttons, and help for drivers.

Every tool reads live EkiMove data for the signed-in person only. Nothing
here books, cancels or pays: the person does that in the app, usually from
a button Atọ́nà adds under its reply. The one thing a tool does on its own is
open a support conversation when the person needs the team.
"""

import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import select

from app.models import BankDeposit, Driver, Payment, Ride, RideRequest, TravelBooking, User, Vehicle

LAGOS = ZoneInfo("Africa/Lagos")
VEHICLE_WORDS = {"car": "car", "motorcycle": "motorcycle", "big_car": "big car", "van": "van or bus",
                 "dyna": "dyna truck", "truck": "big truck", "bus": "travel bus"}


def _naira(value) -> str:
    try:
        amount = Decimal(str(value))
    except Exception:
        return str(value)
    return f"₦{amount:,.0f}"


def _local(value) -> str | None:
    """'Fri 26 Dec, 10:00' in Nigerian time."""
    if not value:
        return None
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return value
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(LAGOS).strftime("%a %d %b, %H:%M")


def add_action(ctx, label: str, to: str) -> None:
    """A button under Atọ́nà's reply. Only paths inside the app."""
    if not to.startswith("/") or to.startswith("//"):
        return
    actions = ctx.actions
    if all(a["to"] != to for a in actions) and len(actions) < 3:
        actions.append({"label": label[:40], "to": to[:300]})


# --------------------------------------------------------------------------
# 1. Live facts for the system prompt
# --------------------------------------------------------------------------
_FACTS_CACHE: dict = {"at": 0.0, "text": ""}
FACTS_SECONDS = 120


def live_facts(db) -> str:
    """What EkiMove offers right now, from the admin settings (cached briefly)."""
    if time.monotonic() - _FACTS_CACHE["at"] < FACTS_SECONDS and _FACTS_CACHE["text"]:
        return _FACTS_CACHE["text"]
    text = _build_facts(db)
    _FACTS_CACHE.update(at=time.monotonic(), text=text)
    return text


def clear_facts_cache() -> None:
    _FACTS_CACHE.update(at=0.0, text="")


def _build_facts(db) -> str:
    from app import fare_calculator, hourly_hire, travel
    from app.app_settings import booking_rules
    from app.instant_payments import instant_transfers_enabled, paystack_configured

    lines = []
    formula = fare_calculator.formula(db)
    on = [v["vehicle_type"] for v in formula["vehicles"] if v.get("enabled", True)]
    off = [v["vehicle_type"] for v in formula["vehicles"] if not v.get("enabled", True)]
    rules = booking_rules(db)
    town = ", ".join(VEHICLE_WORDS.get(v, v) for v in on) or "none right now"
    lines.append(f"- Town rides (book a ride): {town}. A car carries up to "
                 f"{rules.get('max_passengers', {}).get('car', 4)} passengers.")
    if off:
        lines.append("- Not offered right now (never suggest them): "
                     + ", ".join(VEHICLE_WORDS.get(v, v) for v in off) + ".")
    if "motorcycle" in on:
        lines.append("- A motorcycle carries 1 passenger"
                     + (", a second at an extra charge." if rules.get("motorcycle_second_passenger_enabled") else "."))
    if formula.get("allow_custom_points", True):
        lines.append("- Rides can be booked from any street or a pin on the map, not only listed places. "
                     "Fares are shown before booking. Listed places have set prices.")
    else:
        lines.append("- Rides are booked between EkiMove's listed places.")

    hire = hourly_hire.hire_options(db=db)
    if hire.get("enabled"):
        lines.append(
            f"- Car by the hour (/hire): a car with a verified driver for {', '.join(map(str, hire['durations']))} "
            f"hours, {_naira(hire['hourly_rate'])} an hour; a full day is {hire['full_day_hours']} hours for the "
            f"price of {hire['full_day_charged_hours']}. Anywhere in Ekiti: the driver stays with you for the time "
            f"booked. Book at least {hire['min_notice_hours']} hour(s) ahead. A small pickup charge applies "
            "outside Ado-Ekiti. Pay once a driver accepts. Cancel more than "
            f"{hire['refund_cutoff_hours']} hours before the start for a refund.")
    else:
        lines.append("- Car by the hour is not taking bookings right now.")

    try:
        trips = travel.list_departures(origin=None, destination=None, db=db)["departures"]
    except Exception:
        trips = []
    bookable = [t for t in trips if t.get("bookable")]
    if bookable:
        shown = "; ".join(
            f"{t['origin']} to {t['destination']} on {_local(t['departs_at'])}, {_naira(t['price_per_seat'])} a seat, "
            f"{t['seats_left']} left" for t in bookable[:8])
        lines.append(f"- Holiday and intercity travel (/travel), book a seat or the whole car: {shown}.")
    else:
        lines.append("- No intercity trips are open for booking right now (/travel).")

    lines.append("- Moving a load (/move-a-load): big car, van, dyna truck or big truck, within Ekiti or from "
                 "Ekiti to any state. Priced by a quote agreed with support in chat. You can't quote loads.")
    lines.append("- Send a package (/send-package): small, medium or large, priced before booking. The recipient "
                 "gets a tracking link and a 4-digit code by text.")

    pay = ["Cash is not accepted. Passengers pay in the app after a driver is assigned"]
    if instant_transfers_enabled():
        pay.append("by bank transfer to their own EkiMove account number (shown on the Payments page), "
                   "confirmed automatically in seconds")
    if paystack_configured():
        pay.append("or with Paystack (card, bank transfer or USSD)")
    lines.append("- Payment: " + ", ".join(pay) + ". A screenshot does not confirm a payment.")
    lines.append("- Sign-in and password codes are sent by email.")
    return "\n".join(lines)


# --------------------------------------------------------------------------
# 2. Every booking, and payment checks
# --------------------------------------------------------------------------
def _ride_summary(ride: dict) -> dict:
    kind = ride.get("service_type") or "ride"
    assigned = ride.get("assigned_ride_id") is not None
    return {
        "booking": f"R{ride['id']}",
        "kind": {"ride": "ride", "delivery": "package", "haulage": "load move"}.get(kind, kind),
        "route": f"{ride['origin_text']} to {ride['destination_text']}",
        "vehicle": VEHICLE_WORDS.get(ride["vehicle_type"], ride["vehicle_type"]),
        "status": ride.get("ride_status") or ride["status"],
        "scheduled_for": _local(ride.get("scheduled_for")),
        "amount_to_pay": _naira(ride["amount_to_pay"]) if ride.get("quoted_fare") is not None else None,
        "payment": ride.get("payment_status") or ("not started" if assigned else "pay after a driver is assigned"),
        "refund": (f"{_naira(ride['refund_amount'])} {ride.get('refund_status')}" if ride.get("refund_amount") else None),
        "driver": ride.get("driver_name"),
        "plate": ride.get("vehicle_plate"),
        "car": ride.get("vehicle_name"),
        "quote_terms": ride.get("quote_terms"),
        "booked": _local(ride.get("created_at")),
    }


def _ticket_summary(view: dict, hire: dict | None = None) -> dict:
    dep = view.get("departure") or {}
    out = {
        "booking": f"T{view['id']}",
        "kind": "car by the hour" if hire else "travel ticket",
        "status": (hire or {}).get("status") or view["status"],
        "ticket_status": view["status"],
        "when": _local(dep.get("departs_at")),
        "total": _naira(view["amount_total"]),
        "paid": _naira(view["amount_paid"]),
        "due_now": _naira(view["due_now"]),
        "refund": (f"{_naira(view['refund_amount'])} {view.get('refund_status')}" if view.get("refund_amount") else None),
        "can_cancel": view.get("can_cancel"),
        "refund_if_cancelled": _naira(view.get("refund_if_cancelled") or 0),
    }
    if hire:
        out["hours"] = hire.get("hours")
        out["driver"] = (hire.get("driver") or {}).get("name") if isinstance(hire.get("driver"), dict) else None
    else:
        out["route"] = f"{dep.get('origin')} to {dep.get('destination')}"
        out["seats"] = view.get("seats")
        out["ticket_code"] = view.get("ticket_code")
    return out


def tool_get_my_bookings(ctx) -> dict:
    if ctx.user is None:
        return ctx.sign_in_required("their bookings")
    if ctx.user.role != "passenger":
        return {"status": "not_available", "detail": "This is for passenger accounts. Drivers: use get_my_rides."}
    from app import hourly_hire, travel
    from app.main import list_my_ride_requests

    rides = list_my_ride_requests(limit=6, current_user=ctx.user, db=ctx.db)
    hires = hourly_hire.my_hires(current_user=ctx.user, db=ctx.db)[:4]
    hire_ids = {h["id"] for h in hires}
    tickets = [b for b in travel.my_bookings(current_user=ctx.user, db=ctx.db)["bookings"]
               if b["id"] not in hire_ids][:4]
    out = {
        "status": "ok",
        "rides_packages_and_loads": [_ride_summary(r) for r in rides],
        "car_hires": [_ticket_summary(h, h.get("hire")) for h in hires],
        "travel_tickets": [_ticket_summary(t) for t in tickets],
        "detail": ("Newest first. Booking codes: R = ride, package or load; T = ticket or car hire. "
                   "Ride status 'requested' means EkiMove is still finding a driver."),
    }
    if any(r["status"] not in ("cancelled", "completed") for r in rides):
        add_action(ctx, "Open My rides", "/my-rides")
    return out


def _find_request(ctx, booking: str | None) -> RideRequest | None:
    """The person's ride request by 'R12' / '12', else their newest open one."""
    query = select(RideRequest).where(RideRequest.passenger_user_id == ctx.user.id)
    code = str(booking or "").strip().upper().lstrip("R#")
    if code.isdigit():
        return ctx.db.scalar(query.where(RideRequest.id == int(code)))
    return ctx.db.scalar(query.where(RideRequest.status.notin_(("cancelled", "completed", "expired")))
                         .order_by(RideRequest.id.desc()))


def tool_check_my_payment(ctx, booking: str = "") -> dict:
    """Check a payment, ask Paystack about an unfinished one, and find money that
    arrived but wasn't matched to a booking."""
    if ctx.user is None:
        return ctx.sign_in_required("their payments")
    from app import travel

    out: dict = {"status": "ok"}
    code = str(booking or "").strip().upper()
    if code.startswith("T"):
        from app.travel_card import verify_card_payment

        try:
            result = verify_card_payment(int(code[1:]), db=ctx.db, user=ctx.user)
        except (HTTPException, ValueError):
            return {"status": "not_found", "detail": "No ticket or hire with that code on this account."}
        view = result["booking"]
        out["booking"] = _ticket_summary(view, None)
        out["just_received"] = _naira(result["credited"]) if Decimal(result["credited"]) > 0 else None
    else:
        request = _find_request(ctx, booking)
        if request is None:
            out["booking"] = None
        else:
            ride = ctx.db.scalar(select(Ride).where(Ride.request_id == request.id))
            payment = ctx.db.scalar(select(Payment).where(Payment.ride_id == ride.id)) if ride else None
            if payment and payment.status != "confirmed" and payment.method == "paystack" and payment.provider_transaction_ref:
                from app.ride_paystack import settle_reference

                settle_reference(ctx.db, payment.provider_transaction_ref, ctx.user.id, "assistant check")
                ctx.db.refresh(payment)
            out["booking"] = {
                "booking": f"R{request.id}",
                "route": f"{request.origin_text} to {request.destination_text}",
                "driver_assigned": ride is not None,
                "amount": _naira(Decimal(request.quoted_fare or 0) - Decimal(request.discount_amount or 0)),
                "payment_status": (payment.status if payment else
                                   "not started" if ride else "can't pay yet: no driver assigned"),
                "method": payment.method if payment else None,
                "confirmed_at": _local(payment.confirmed_at) if payment and payment.confirmed_at else None,
            }
    since = datetime.now(timezone.utc) - timedelta(days=14)
    loose = ctx.db.scalars(select(BankDeposit).where(
        BankDeposit.user_id == ctx.user.id, BankDeposit.status == "unmatched",
        BankDeposit.created_at >= since).order_by(BankDeposit.id.desc()).limit(5)).all()
    out["money_received_not_yet_matched"] = [
        {"amount": _naira(d.amount), "received": _local(d.created_at)} for d in loose]
    out["detail"] = (
        "payment_status 'confirmed' means paid. For a ride paid with Paystack, this check just asked Paystack "
        "again. money_received_not_yet_matched is money that reached the person's EkiMove account number but "
        "isn't linked to a booking (for example the amount was different): the team matches it by hand, so "
        "offer to open a support chat with contact_support. Never promise a refund or a time.")
    add_action(ctx, "Open Payments", "/payments")
    _ = travel  # imported for its side effects on the travel models
    return out


# --------------------------------------------------------------------------
# 4. Real problems: where's my driver, cancelling, talking to the team
# --------------------------------------------------------------------------
def tool_get_driver_eta(ctx, booking: str = "") -> dict:
    if ctx.user is None:
        return ctx.sign_in_required("their trip")
    from app.trips import tracking_view

    request = _find_request(ctx, booking)
    ride = ctx.db.scalar(select(Ride).where(Ride.request_id == request.id)) if request else None
    if ride is None:
        return {"status": "no_driver_yet",
                "detail": "No driver is assigned to an open booking yet. EkiMove keeps offering it to nearby "
                          "drivers; the person gets a notification when one accepts."}
    view = tracking_view(ctx.db, ride, include_pin=False, public=False)
    add_action(ctx, "Watch on the map", "/my-rides")
    return {
        "status": "ok",
        "booking": f"R{request.id}",
        "trip_status": view["status"],
        "driver": view["driver"]["name"],
        "car": view["driver"]["vehicle_name"],
        "plate": view["driver"]["plate_number"],
        "heading_to": view["heading_to"],
        "minutes_away": view["eta_minutes"],
        "distance_km": round(view["distance_m"] / 1000, 1) if view["distance_m"] else None,
        "location_known": view["driver_location"] is not None,
        "detail": ("minutes_away is a straight-line estimate, so say 'about'. If the location isn't known, say the "
                   "driver's phone hasn't shared a location in the last few minutes, and that they can call or "
                   "chat with the driver from My rides. Never give the pickup PIN here."),
    }


def tool_cancellation_terms(ctx, booking: str = "") -> dict:
    if ctx.user is None:
        return ctx.sign_in_required("their booking")
    code = str(booking or "").strip().upper()
    if code.startswith("T"):
        from app import travel

        try:
            view = travel.booking_view(ctx.db, travel._my_booking(ctx.db, int(code[1:]), ctx.user))
        except (HTTPException, ValueError):
            return {"status": "not_found", "detail": "No ticket or hire with that code on this account."}
        add_action(ctx, "Open the booking", "/hire" if (view.get("departure") or {}).get("hire_hours") else "/travel")
        return {"status": "ok", "booking": code, "can_cancel": view["can_cancel"],
                "refund_if_cancelled": _naira(view["refund_if_cancelled"]),
                "detail": "The person cancels in the app from the booking. You can't cancel for them."}
    from app.cancellations import cancellation_terms

    request = _find_request(ctx, booking)
    if request is None:
        return {"status": "not_found", "detail": "No open booking found on this account."}
    ride = ctx.db.scalar(select(Ride).where(Ride.request_id == request.id))
    payment = ctx.db.scalar(select(Payment).where(Payment.ride_id == ride.id)) if ride else None
    terms = cancellation_terms(request, ride, payment, datetime.now(timezone.utc))
    add_action(ctx, "Open My rides", "/my-rides")
    return {"status": "ok", "booking": f"R{request.id}", **{k: terms[k] for k in terms if k in (
        "can_cancel", "paid", "fee", "refund", "message")},
        "detail": "Amounts in Naira. The person cancels from My rides. You can't cancel for them."}


def tool_contact_support(ctx, summary: str = "", booking: str = "") -> dict:
    """Open a support chat with the problem already written in, so the person
    doesn't have to explain twice. The team gets an alert."""
    if ctx.user is None:
        return ctx.sign_in_required("the support chat")
    if ctx.user.role in ("super_admin", "staff"):
        return {"status": "not_available", "detail": "Staff accounts handle support from the admin console."}
    summary = " ".join(str(summary or "").split())[:900]
    if len(summary) < 10:
        return {"status": "invalid", "detail": "Write a one or two sentence summary of the problem first."}
    from app.models import SupportThread
    from app.rate_limit import RateLimitUnavailable, enforce
    from app.support import open_thread

    try:
        enforce("support-threads", f"user:{ctx.user.id}", 10, 3600, "Too many conversations.")
    except (HTTPException, RateLimitUnavailable):
        return {"status": "too_many", "detail": "They've opened many conversations recently: point them to Support."}
    recent = ctx.db.scalar(select(SupportThread).where(
        SupportThread.user_id == ctx.user.id, SupportThread.status == "open",
        SupportThread.created_at >= datetime.now(timezone.utc) - timedelta(minutes=10),
        SupportThread.subject.like("From Atọ́nà:%")).order_by(SupportThread.id.desc()))
    if recent is not None:
        add_action(ctx, "Open the support chat", f"/support?thread={recent.id}")
        return {"status": "already_open", "thread_id": recent.id,
                "detail": "A support chat from Atọ́nà was opened minutes ago. Point them to it."}
    request = _find_request(ctx, booking) if str(booking or "").strip().upper().lstrip("R#").isdigit() else None
    subject = "From Atọ́nà: " + summary[:120]
    body = f"{summary}\n\n(Sent from the Atọ́nà chat" + (f", about booking R{request.id}" if request else "") + ".)"
    thread = open_thread(ctx.db, ctx.user, subject, body, request.id if request else None)
    ctx.db.commit()
    add_action(ctx, "Open the support chat", f"/support?thread={thread.id}")
    return {"status": "ok", "thread_id": thread.id,
            "detail": ("A support chat is open with the summary, and the EkiMove team has been alerted. They usually "
                       "reply within working hours; the person gets a notification. Don't promise a time or outcome.")}


# --------------------------------------------------------------------------
# 3. Ready-made buttons
# --------------------------------------------------------------------------
PAGES = {
    "book_ride": ("Book a ride", "/book-ride"),
    "car_by_the_hour": ("Book a car by the hour", "/hire"),
    "travel": ("See trips and seats", "/travel"),
    "move_a_load": ("Move a load", "/move-a-load"),
    "send_package": ("Send a package", "/send-package"),
    "my_rides": ("Open My rides", "/my-rides"),
    "payments": ("Open Payments", "/payments"),
    "support": ("Chat with support", "/support"),
    "policies": ("Read the policies", "/policies"),
    "drive_with_ekimove": ("Apply to drive", "/driver/apply"),
    "driver_status": ("Open My status", "/driver/status"),
    "driver_earnings": ("Open Earnings", "/driver/earnings"),
}


def tool_suggest_button(ctx, page: str = "", hours: int | None = None, start: str = "") -> dict:
    if page not in PAGES:
        return {"status": "invalid", "detail": "Unknown page.", "pages": list(PAGES)}
    label, to = PAGES[page]
    if page == "car_by_the_hour":
        from app.hourly_hire import DURATIONS

        params = []
        try:
            if hours is not None and int(hours) in DURATIONS:
                params.append(f"hours={int(hours)}")
                label = f"Book {int(hours)} hour{'s' if int(hours) != 1 else ''} with a driver"
        except (TypeError, ValueError):
            pass
        try:
            when = datetime.fromisoformat(str(start).strip()[:16]) if start else None
        except ValueError:
            when = None
        if when is not None:
            params.append("start=" + when.strftime("%Y-%m-%dT%H:%M"))
        if params:
            to = f"{to}?{'&'.join(params)}"
    add_action(ctx, label, to)
    return {"status": "ok", "button": label,
            "detail": "A button is shown under your reply. Nothing is booked until the person confirms in the app."}


# --------------------------------------------------------------------------
# 5. Drivers: why no offers, earnings and payouts
# --------------------------------------------------------------------------
def tool_driver_check(ctx) -> dict:
    if ctx.user is None:
        return ctx.sign_in_required("their driver account")
    driver = ctx.db.scalar(select(Driver).where(Driver.user_id == ctx.user.id))
    if driver is None:
        add_action(ctx, "Apply to drive", "/driver/apply")
        return {"status": "not_a_driver", "detail": "No driver account. They can apply from 'Drive with EkiMove'."}
    from app import fare_calculator

    vehicles = ctx.db.scalars(select(Vehicle).where(Vehicle.driver_id == driver.id)).all()
    approved = [v for v in vehicles if v.is_approved]
    off = fare_calculator.switched_off_vehicles(ctx.db)
    problems = []
    if driver.verification_status != "approved":
        problems.append(f"Driver account is '{driver.verification_status}', not approved yet.")
    if not approved:
        problems.append("No approved vehicle yet.")
    elif all(v.vehicle_type in off for v in approved):
        problems.append("Their vehicle type isn't offered for town rides right now, so ride offers won't come; "
                        "car-by-the-hour, travel or load jobs may still come.")
    if not driver.is_online:
        problems.append("They are offline. Go online on the My status page to get offers.")
    fresh = driver.location_updated_at
    if fresh is not None and fresh.tzinfo is None:
        fresh = fresh.replace(tzinfo=timezone.utc)
    if driver.is_online and (fresh is None or datetime.now(timezone.utc) - fresh > timedelta(minutes=5)):
        problems.append("Their phone hasn't sent a location in the last 5 minutes. Keep EkiMove open with "
                        "location allowed; offers go to drivers near the pickup.")
    add_action(ctx, "Open My status", "/driver/status")
    return {
        "status": "ok",
        "approval": driver.verification_status,
        "online": bool(driver.is_online),
        "approved_vehicles": [f"{VEHICLE_WORDS.get(v.vehicle_type, v.vehicle_type)} {v.plate_number}" for v in approved],
        "things_stopping_offers": problems,
        "detail": ("If things_stopping_offers is empty, everything is set: offers depend on bookings near them, "
                   "and go first to the nearest available drivers."),
    }


def tool_driver_earnings(ctx) -> dict:
    if ctx.user is None:
        return ctx.sign_in_required("their earnings")
    from app.earnings import driver_earnings

    try:
        data = driver_earnings(current_user=ctx.user, db=ctx.db)
    except HTTPException:
        return {"status": "not_a_driver", "detail": "This isn't a driver account."}
    payouts = [{"amount": _naira(p.get("amount")), "status": p.get("status"),
                "reason": p.get("failure_reason") or p.get("note"), "when": _local(p.get("created_at"))}
               for p in data["payouts"][:4]]
    add_action(ctx, "Open Earnings", "/driver/earnings")
    return {
        "status": "ok",
        "balance": _naira(data["balance"]),
        "on_hold": _naira(data["on_hold"]),
        "today": _naira(data["today"]),
        "this_week": _naira(data["this_week"]),
        "commission_percent": data["commission_percent"],
        "payout_minimum": _naira(data["payout_minimum"]),
        "payouts_automatic": data["payouts_automatic"],
        "bank_account_added": bool(data["payout_account"]),
        "recent_payouts": payouts,
        "detail": ("Balance is what EkiMove owes the driver. on_hold is money from a trip being checked. "
                   "Without a bank account added, payouts can't be sent: they add it on the Earnings page. "
                   "If a payout failed, the money stays in the balance; offer contact_support."),
    }


# --------------------------------------------------------------------------
# 6. Gaps: questions Atọ́nà couldn't answer
# --------------------------------------------------------------------------
def tool_report_missing_info(ctx, topic: str = "") -> dict:
    ctx.gap = " ".join(str(topic or "").split())[:200] or "unspecified"
    return {"status": "ok", "detail": "Noted for the EkiMove team. Tell the person you don't have that, and "
                                      "offer the support chat."}


TOOLS = {
    "get_my_bookings": tool_get_my_bookings,
    "check_my_payment": tool_check_my_payment,
    "get_driver_eta": tool_get_driver_eta,
    "cancellation_terms": tool_cancellation_terms,
    "contact_support": tool_contact_support,
    "suggest_button": tool_suggest_button,
    "driver_check": tool_driver_check,
    "driver_earnings": tool_driver_earnings,
    "report_missing_info": tool_report_missing_info,
}

_BOOKING = {"booking": {"type": "string", "description": "Booking code like R12 or T5. Leave empty for their newest open one."}}


def schemas(tool) -> list[dict]:
    return [
        tool("get_my_bookings", "All of the signed-in passenger's recent bookings: rides, packages, load moves, "
             "car hires and travel tickets, with status, payment, refund, driver and plate."),
        tool("check_my_payment", "Check whether a booking is paid, re-check an unfinished Paystack payment, and "
             "find money that arrived but isn't matched to a booking. Use for 'I paid but it says unpaid'.", _BOOKING),
        tool("get_driver_eta", "Where the driver is: minutes away, car and plate, for the passenger's live ride.", _BOOKING),
        tool("cancellation_terms", "Whether a booking can be cancelled now, and any fee or refund.", _BOOKING),
        tool("contact_support",
             "Open a support chat for the person with a summary of the problem, so the EkiMove team picks it up. "
             "Use when they ask for a person, or the problem needs staff: refunds, disputes, overcharging, lost "
             "items, a driver's behaviour, unmatched payments, account problems. Tell them it's open.",
             {"summary": {"type": "string", "description": "One or two sentences, in English, with the facts."},
              **_BOOKING}, ["summary"]),
        tool("suggest_button", "Show a button under your reply that opens a page in the app. For car_by_the_hour "
             "you can pre-fill hours and a start time.",
             {"page": {"type": "string", "enum": list(PAGES)},
              "hours": {"type": "integer", "description": "car_by_the_hour only: 1, 2, 3, 4, 6 or 10."},
              "start": {"type": "string", "description": "car_by_the_hour only: start time YYYY-MM-DDTHH:MM, Nigerian time."}},
             ["page"]),
        tool("driver_check", "For a signed-in driver: approval, vehicles, online and location, and anything "
             "stopping them from getting offers. Use for 'why am I not getting rides?'."),
        tool("driver_earnings", "For a signed-in driver: balance, money on hold, today and this week, payouts and "
             "whether a bank account is added. Use for earnings and 'when will I be paid?'."),
        tool("report_missing_info", "Call this when you can't answer an EkiMove question because no tool or fact "
             "covers it, so the team can add it.",
             {"topic": {"type": "string", "description": "A few words: what they asked about."}}, ["topic"]),
    ]
