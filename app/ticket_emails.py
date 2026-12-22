"""Travel tickets by email.

Every booking emails the passenger a ticket with its ticket code (the code
they show the driver at boarding), and a second email when a payment is
confirmed. Emails are built while the database session is open and sent
only after the booking or payment is committed, on a background thread, so
a slow email service never delays or undoes a booking. Nothing is sent when
no email service is set up (see app.messaging).
"""

from __future__ import annotations

import html
import logging
import re
import threading
from datetime import datetime, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import PassengerVirtualAccount, TravelBooking, TravelDeparture, User

logger = logging.getLogger(__name__)

LAGOS = ZoneInfo("Africa/Lagos")
EMAIL_PATTERN = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[A-Za-z]{2,}$")
PENDING_KEY = "ticket_emails"
SEND_IN_BACKGROUND = True  # tests switch this off to send at once


def clean_email(value: str | None) -> str | None:
    value = (value or "").strip()
    return value.lower() if value and EMAIL_PATTERN.match(value) and len(value) <= 254 else None


def _naira(amount) -> str:
    return f"₦{Decimal(amount or 0):,.0f}"


def _when(value: datetime) -> str:
    value = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return value.astimezone(LAGOS).strftime("%A %d %B %Y, %I:%M %p")


def _send(to: str, subject: str, text: str, body_html: str, attachments=None) -> None:
    from app.messaging import MessagingError, email_configured, send_email  # avoid an import cycle

    if not email_configured():
        logger.info("Ticket email not sent: no email service is set up.")
        return
    try:
        send_email(to, subject, text, body_html, attachments)
    except MessagingError:
        logger.warning("Ticket email to a passenger could not be sent.")


def _flush_pending(session: Session) -> None:
    pending = session.info.pop(PENDING_KEY, [])
    for message in pending:
        if SEND_IN_BACKGROUND:
            threading.Thread(target=_send, args=message, daemon=True).start()
        else:
            _send(*message)


def _drop_pending(session: Session) -> None:
    session.info.pop(PENDING_KEY, None)


event.listen(Session, "after_commit", _flush_pending)
event.listen(Session, "after_soft_rollback", lambda session, previous: _drop_pending(session))


def _lines_and_rows(db: Session, booking: TravelBooking, dep: TravelDeparture, kind: str) -> tuple[list, list]:
    """The ticket as plain-text lines and as (label, value) rows."""
    from app.travel import _bus_details, balance, balance_deadline, due_now, refund_cutoff  # avoid a cycle

    rows = [
        ("Ticket code", booking.ticket_code),
        (("From", f"{dep.origin}. Home pickup at {booking.pickup_address}")
         if booking.pickup_mode == "home" else ("From", f"{dep.origin} (pickup: {dep.pickup_spot})")),
        (("To", f"{dep.destination}. Home drop-off at {booking.dropoff_address}")
         if booking.dropoff_mode == "home" else
         ("To", dep.destination + (f" (drop-off: {dep.drop_off})" if dep.drop_off else ""))),
        ("Departure", _when(dep.departs_at)),
        ("Travellers", ", ".join(booking.traveller_names or [])),
        (("Trip", f"Private car (whole car booked for {booking.seats})")
         if booking.trip_type == "private" else ("Seats", str(booking.seats))),
        ("Total", _naira(booking.amount_total)),
        ("Paid so far", _naira(booking.amount_paid)),
    ]
    if balance(booking) > 0:
        rows.append(("Still to pay", _naira(balance(booking))))
    if booking.status in ("reserved", "paid"):
        bus = _bus_details(db, dep)
        if bus["driver_name"]:
            rows.append(("Driver", bus["driver_name"]))
        if bus["vehicle_name"] or bus["plate_number"]:
            rows.append(("Vehicle", " · ".join(v for v in (bus["vehicle_name"], bus["plate_number"]) if v)))

    notes: list[str] = []
    owed = due_now(booking)
    from app.instant_payments import paystack_configured  # avoid an import cycle
    if dep.hire_hours and booking.status == "awaiting_payment":
        if dep.hire_status == "accepted":
            notes.append(f"Your driver has accepted. Pay {_naira(owed)} with Paystack from your hire in the EkiMove "
                         "app to confirm it.")
        else:
            notes.append("We're finding your driver now. You'll pay with Paystack once a driver accepts. Nothing is "
                         "charged until then.")
    elif booking.status == "awaiting_payment" and owed > 0 and paystack_configured():
        notes.append(f"Your seat is held for 1 hour. Pay {_naira(owed)} with Paystack (card, transfer or USSD) "
                     "from your ticket in the EkiMove app. It is confirmed automatically.")
    elif booking.status == "awaiting_payment" and owed > 0:
        account = db.scalar(select(PassengerVirtualAccount).where(
            PassengerVirtualAccount.user_id == booking.user_id, PassengerVirtualAccount.is_active.is_(True)))
        where = (f"to your EkiMove account {account.account_number} ({account.bank_name}, {account.account_name})"
                 if account else "using the payment options on your ticket in the EkiMove app")
        notes.append(f"Your seat is held for 1 hour. Pay {_naira(owed)} {where}. It is confirmed automatically.")
    elif booking.status == "reserved":
        notes.append(f"Your deposit is confirmed. Pay the remaining {_naira(balance(booking))} by "
                     f"{_when(balance_deadline(dep))}. You can only board once your seat is fully paid.")
    elif booking.status == "paid":
        notes.append("Your seat is fully paid. Show your ticket code to the driver when you board.")
    if booking.pickup_mode == "home":
        notes.append(f"Your driver collects you at your address at {_when(dep.departs_at)}. Be ready a few "
                     "minutes early. You'll get a message when the driver is on the way.")
    notes.append("Keep your ticket code private. Only show it to your driver at boarding.")
    notes.append("EkiMove holds your payment. The driver is paid only after the trip is completed.")
    notes.append(f"Free cancellation with a full refund until {_when(refund_cutoff(dep))}. "
                 "If EkiMove cancels the trip, you get a full refund.")
    return rows, notes


def queue_ticket_email(db: Session, booking: TravelBooking, kind: str) -> None:
    """Build the ticket email now and send it once the change is committed.

    kind is "booked" (a new booking) or "payment" (a payment was confirmed).
    """
    to = clean_email(booking.ticket_email)
    if not to:
        return
    dep = db.get(TravelDeparture, booking.departure_id)
    user = db.get(User, booking.user_id)
    rows, notes = _lines_and_rows(db, booking, dep, kind)
    first = (user.full_name or "there").split()[0] if user else "there"
    what = f"car hire ({dep.hire_hours} hour{'' if dep.hire_hours == 1 else 's'})" if dep.hire_hours else f"ticket: {dep.origin} to {dep.destination}"
    if kind == "booked":
        subject = f"Your EkiMove {what} · {booking.ticket_code}"
        intro = ("Thank you for booking a car with EkiMove. Here are your hire details." if dep.hire_hours
                 else "Thank you for booking with EkiMove. Here is your ticket.")
    elif booking.status == "paid":
        subject = f"Payment confirmed: ticket {booking.ticket_code} is fully paid"
        intro = "We've received your payment. Your seat is fully paid."
    else:
        subject = f"Deposit confirmed: ticket {booking.ticket_code}"
        intro = "We've received your deposit. Your seat is reserved."
    link = f"{settings.frontend_url.rstrip('/')}{'/hire' if dep.hire_hours else '/travel'}"
    support = settings.support_phone or settings.support_email or "hello@ekimove.com.ng"
    company = f"{settings.company_legal_name} (RC {settings.company_rc_number})"

    text = "\n".join(
        [f"Hi {first},", "", intro, ""]
        + [f"{label}: {value}" for label, value in rows]
        + [""] + [f"- {note}" for note in notes]
        + ["", f"See your ticket and follow the trip: {link}", f"Help: {support}", "", f"EkiMove · {company}"]
    )
    esc = html.escape
    table = "".join(
        f"<tr><td style='padding:6px 12px 6px 0;color:#5b6472;white-space:nowrap;vertical-align:top'>{esc(label)}</td>"
        f"<td style='padding:6px 0;font-weight:{700 if label == 'Ticket code' else 400};"
        f"font-size:{20 if label == 'Ticket code' else 15}px;letter-spacing:{2 if label == 'Ticket code' else 0}px'>"
        f"{esc(str(value))}</td></tr>"
        for label, value in rows
    )
    items = "".join(f"<li style='margin:0 0 6px'>{esc(note)}</li>" for note in notes)
    body_html = (
        "<div style='font-family:Arial,Helvetica,sans-serif;color:#14202b;max-width:560px;margin:0 auto'>"
        "<div style='background:#0f5132;color:#ffffff;padding:18px 20px;border-radius:12px 12px 0 0'>"
        "<div style='font-size:20px;font-weight:700'>EkiMove</div>"
        f"<div style='font-size:14px;opacity:.9'>Travel ticket {esc(booking.ticket_code)}</div></div>"
        "<div style='border:1px solid #dfe5ea;border-top:0;padding:20px;border-radius:0 0 12px 12px'>"
        f"<p style='margin:0 0 6px'>Hi {esc(first)},</p><p style='margin:0 0 16px'>{esc(intro)}</p>"
        f"<table style='border-collapse:collapse;font-size:15px;margin:0 0 16px'>{table}</table>"
        f"<ul style='padding-left:18px;margin:0 0 16px;font-size:14px'>{items}</ul>"
        f"<a href='{esc(link)}' style='display:inline-block;background:#0f5132;color:#ffffff;text-decoration:none;"
        "padding:10px 16px;border-radius:8px;font-weight:700'>Open my ticket</a>"
        f"<p style='font-size:13px;color:#5b6472;margin:16px 0 0'>Help: {esc(support)}<br>EkiMove · {esc(company)}</p>"
        "</div></div>"
    )
    attachments = None
    try:
        from app.ticket_pdf import ticket_pdf  # avoid an import cycle

        title = f"Car by the hour · {dep.hire_hours} hour{'' if dep.hire_hours == 1 else 's'}" if dep.hire_hours else f"Travel ticket · {dep.origin} to {dep.destination}"
        pdf = ticket_pdf(title, booking.ticket_code, rows, notes, f"Help: {support} · EkiMove · {company}")
        attachments = [(f"EkiMove-ticket-{booking.ticket_code}.pdf", pdf, "application/pdf")]
    except Exception:  # noqa: BLE001 - the email still goes without the PDF
        logger.exception("Could not build the PDF ticket.")
    body_html = body_html.replace("Open my ticket</a>", "Open my ticket</a><p style='font-size:13px;color:#5b6472;"
                                  "margin:12px 0 0'>Your ticket is attached as a PDF to download or print.</p>", 1) \
        if attachments else body_html
    db.info.setdefault(PENDING_KEY, []).append((to, subject, text, body_html, attachments))
