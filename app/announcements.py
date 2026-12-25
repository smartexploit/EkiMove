"""Announcements: a phone notification from EkiMove to everyone, or to all
passengers or all drivers, for greetings and news.

It reaches people who turned on notifications in the app. The super-admin
sees how many that is before sending.
"""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import push
from app.auth import require_super_admin
from app.database import get_db
from app.models import AuditLog, PushSubscription, User
from app.rate_limit import RateLimitUnavailable, enforce

router = APIRouter(prefix="/api/v1/admin/announcements", tags=["announcements"])

AUDIENCES = {
    "everyone": ("passenger", "driver"),
    "passengers": ("passenger",),
    "drivers": ("driver",),
}
PER_DAY = 10


def _people(db: Session, audience: str):
    return select(User.id).where(User.role.in_(AUDIENCES[audience]), User.is_active.is_(True))


@router.get("/reach")
def reach(db: Session = Depends(get_db), _: User = Depends(require_super_admin)) -> dict:
    """For each audience: active accounts, and how many have notifications on."""
    out = {}
    for audience in AUDIENCES:
        people = _people(db, audience).subquery()
        out[audience] = {
            "accounts": db.scalar(select(func.count()).select_from(people)) or 0,
            "with_notifications": db.scalar(
                select(func.count(func.distinct(PushSubscription.user_id)))
                .where(PushSubscription.user_id.in_(select(people.c.id)))) or 0,
        }
    return {"audiences": out, "push_enabled": push.settings.push_enabled}


class AnnouncementIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    audience: str = Field(pattern="^(everyone|passengers|drivers)$")
    title: str = Field(min_length=3, max_length=60)
    body: str = Field(min_length=5, max_length=240)
    url: str = Field(default="/", max_length=120, pattern=r"^(/|/[A-Za-z0-9_\-][A-Za-z0-9/_\-?=&.]*)$")


@router.post("")
def send(payload: AnnouncementIn, db: Session = Depends(get_db),
         admin: User = Depends(require_super_admin)) -> dict:
    """Send the announcement now. Up to 10 a day, so nobody gets spammed."""
    if not push.settings.push_enabled:
        raise HTTPException(status_code=409, detail="Phone notifications are switched off on the server.")
    try:
        enforce("announcements", f"user:{admin.id}", PER_DAY, 86400,
                "That's 10 announcements today. Try again tomorrow.")
    except RateLimitUnavailable:
        raise HTTPException(status_code=503, detail="Please try again in a minute.") from None
    ids = list(db.scalars(_people(db, payload.audience)).all())
    reached = db.scalar(select(func.count(func.distinct(PushSubscription.user_id)))
                        .where(PushSubscription.user_id.in_(ids))) if ids else 0
    phones = db.scalar(select(func.count()).select_from(PushSubscription)
                       .where(PushSubscription.user_id.in_(ids))) if ids else 0
    push.notify(db, ids, payload.title, payload.body, url=payload.url, tag="announcement", ttl=86400)
    db.add(AuditLog(actor_user_id=admin.id, action="announcement_sent", entity_type="announcement",
                    entity_id=payload.audience, details=f"{payload.title}: {payload.body}"[:500]))
    db.commit()
    return {"audience": payload.audience, "people": reached or 0, "phones": phones or 0}
