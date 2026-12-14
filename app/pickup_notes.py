"""Pickup notes: one short line telling the driver where to find the passenger.

Addresses in Ado-Ekiti are often vague, so a line like "beside the blue gate,
opposite the filling station" saves calls and wrong turns. The passenger can
add it when booking and change it until pickup; the driver sees it on the offer
and on the trip card, and is notified when it changes.
"""

from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import get_db
from app.models import Driver, Ride, RideRequest, User
from app.push import notify

router = APIRouter(prefix="/api/v1", tags=["pickup notes"])

MAX_LENGTH = 200
CLOSED_REQUEST = ("cancelled", "completed", "expired")
AFTER_PICKUP = ("in_progress", "completed", "cancelled", "incident_review")


def clean_pickup_note(text: str | None) -> str | None:
    """One tidy line, or None when empty."""
    if not text:
        return None
    text = re.sub(r"[\x00-\x1f\x7f]+", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:MAX_LENGTH] or None


class PickupNote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str | None = Field(default=None, max_length=MAX_LENGTH)


@router.put("/ride-requests/{request_id}/pickup-note")
def set_pickup_note(request_id: int, payload: PickupNote, current_user: User = Depends(get_current_user),
                    db: Session = Depends(get_db)) -> dict:
    request = db.get(RideRequest, request_id)
    if request is None or request.passenger_user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Ride not found.")
    ride = db.scalar(select(Ride).where(Ride.request_id == request.id))
    if request.status in CLOSED_REQUEST or (ride is not None and ride.status in AFTER_PICKUP):
        raise HTTPException(status_code=409, detail="The pickup has already happened.")
    note = clean_pickup_note(payload.note)
    changed = note != request.pickup_note
    request.pickup_note = note
    if changed and note and ride is not None:
        driver = db.get(Driver, ride.driver_id)
        if driver is not None:
            notify(db, driver.user_id, "Pickup note updated", note, url="/driver/trips",
                   tag=f"pickup-note-{ride.id}", urgent=True, ttl=600)
    db.commit()
    return {"pickup_note": note}
