import hashlib
import hmac
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt.exceptions import InvalidTokenError
from pwdlib import PasswordHash
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import User


password_hasher = PasswordHash.recommended()
bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(password: str) -> str:
    """Hash a password using the recommended password-hashing algorithm."""
    if not password:
        raise ValueError("Password must not be empty")
    return password_hasher.hash(password)


def verify_password(password: str, password_hash: str | None) -> bool:
    """Verify a password without accepting accounts lacking a stored hash."""
    if not password_hash:
        return False

    try:
        return password_hasher.verify(password, password_hash)
    except (ValueError, TypeError):
        return False


def _password_fingerprint(password_hash: str) -> str:
    """Create a non-secret fingerprint used to invalidate old access tokens."""
    return hashlib.sha256(password_hash.encode("utf-8")).hexdigest()


MEMBER_ROLES = ("passenger", "driver")


def token_minutes(user: User) -> int:
    """How long a sign-in lasts without activity: longer for passengers and drivers than staff."""
    if user.role in MEMBER_ROLES:
        return max(settings.member_token_expire_minutes, settings.access_token_expire_minutes)
    return settings.access_token_expire_minutes


def create_access_token(user: User) -> str:
    """Create a short-lived JWT bound to the account's current password hash."""
    if not settings.jwt_secret_key:
        raise RuntimeError("JWT_SECRET_KEY is not configured")

    if not user.password_hash:
        raise RuntimeError("Cannot issue a token without a password hash")

    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=token_minutes(user))

    return jwt.encode(
        {
            "sub": str(user.id),
            "iat": now,
            "exp": expires_at,
            "pwdv": _password_fingerprint(user.password_hash),
        },
        settings.jwt_secret_key,
        algorithm="HS256",
    )


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    """Resolve an active account and reject tokens issued before password changes."""
    if not settings.jwt_secret_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication is not configured",
        )

    unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or missing authentication credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )

    if credentials is None or credentials.scheme.lower() != "bearer":
        raise unauthorized

    try:
        claims = jwt.decode(
            credentials.credentials,
            settings.jwt_secret_key,
            algorithms=["HS256"],
            options={"require": ["sub", "iat", "exp", "pwdv"]},
        )
        subject = claims.get("sub")
        fingerprint = claims.get("pwdv")

        if (
            not isinstance(subject, str)
            or not subject.isdigit()
            or not isinstance(fingerprint, str)
        ):
            raise unauthorized

        user_id = int(subject)

    except (InvalidTokenError, ValueError, TypeError):
        raise unauthorized from None

    user = db.get(User, user_id)

    if user is None or not user.is_active or not user.password_hash:
        raise unauthorized

    expected_fingerprint = _password_fingerprint(user.password_hash)
    if not hmac.compare_digest(fingerprint, expected_fingerprint):
        raise unauthorized

    return user


def require_super_admin(
    current_user: User = Depends(get_current_user),
) -> User:
    """Allow only active users with the explicit super_admin role."""
    if current_user.role != "super_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Super administrator access required",
        )
    return current_user


# --------------------------------------------------------------------------
# Staff: team members with limited admin access.
# Super-admins can do everything. Staff accounts (role "staff") can only use
# the parts of the console their permissions allow.
# --------------------------------------------------------------------------

STAFF_PERMISSIONS = {
    "dispatch": "Dispatch: live requests, assigning drivers, driver list, live map and SOS",
    "drivers": "Driver reviews: applications, vehicles, identity checks, inspections",
    "support": "Support: support inbox, looking up people and trips, SOS",
    "finance": "Finance: payments, deposits, refunds, payouts and reports",
    "website": "Website and promotions: website text, launch status and promo codes",
    "pins": "Map pins: check place pins, set pins on site, add places and review riders' suggestions",
    "travel": "Student travel: bus departures, seat bookings, tickets, check-in and school reports",
}


def staff_permissions(user: User | None) -> list[str]:
    """What this person may use in the console ([] for passengers/drivers)."""
    if user is None:
        return []
    if user.role == "super_admin":
        return list(STAFF_PERMISSIONS)
    if user.role == "staff":
        return [p for p in (user.staff_permissions or []) if p in STAFF_PERMISSIONS]
    return []


def is_staff(user: User | None) -> bool:
    """Super-admins and staff: EkiMove's own team, not customers."""
    return user is not None and user.role in ("super_admin", "staff")


def has_permission(user: User | None, *permissions: str) -> bool:
    if user is None:
        return False
    if user.role == "super_admin":
        return True
    granted = set(staff_permissions(user))
    return bool(granted) and (not permissions or bool(granted.intersection(permissions)))


def require_staff(*permissions: str):
    """Dependency: a super-admin, or staff holding any of these permissions.

    With no permissions given, any staff member with at least one
    permission may use the route.
    """
    def dependency(current_user: User = Depends(get_current_user)) -> User:
        if not has_permission(current_user, *permissions):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN,
                                detail="Your EkiMove staff account doesn't have access to this.")
        return current_user

    dependency.__name__ = f"require_staff_{'_'.join(permissions) or 'any'}"
    return dependency
