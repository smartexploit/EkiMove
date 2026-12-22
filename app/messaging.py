"""Sending text messages and emails (sign-up codes, password resets).

Nothing is sent until a provider is configured in the environment:

* SMS: SMS_PROVIDER=bulksmsnigeria with BULKSMS_API_TOKEN (recommended,
  the lowest price per message), or SMS_PROVIDER=termii with
  TERMII_API_KEY. SMS_SENDER_ID must be a sender ID approved for the
  account (up to 11 letters, e.g. EkiMove).
* Email: EMAIL_PROVIDER=brevo with BREVO_API_KEY (an HTTPS API, so it
  works on hosts that block SMTP), or EMAIL_PROVIDER=smtp with SMTP_HOST,
  SMTP_USERNAME and SMTP_PASSWORD. EMAIL_FROM_ADDRESS is the sender.
"""

from __future__ import annotations

import base64
import logging
import smtplib
import ssl
from email.message import EmailMessage

import requests

from app.config import settings
from app.contacts import international_number

logger = logging.getLogger(__name__)
TIMEOUT_SECONDS = 15


class MessagingError(Exception):
    """The provider refused or couldn't be reached."""


def sms_provider() -> str | None:
    provider = (settings.sms_provider or "").strip().lower()
    if provider == "bulksmsnigeria" and settings.bulksms_api_token:
        return provider
    if provider == "termii" and settings.termii_api_key:
        return provider
    return None


def email_provider() -> str | None:
    provider = (settings.email_provider or "").strip().lower()
    if not settings.email_from_address:
        return None
    if provider == "brevo" and settings.brevo_api_key:
        return provider
    if provider == "smtp" and settings.smtp_host:
        return provider
    return None


def sms_configured() -> bool:
    return sms_provider() is not None


def email_configured() -> bool:
    return email_provider() is not None


def _json(response: requests.Response) -> dict:
    try:
        data = response.json()
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _send_bulksmsnigeria(to: str, body: str) -> bool:
    """Send through BulkSMSNigeria's OTP route. Returns False when BulkSMSNigeria accepted the
    text but sent it on its ordinary route instead (the sender ID isn't approved for this
    network's OTP route), because those texts don't reach numbers on Do-Not-Disturb."""
    url = settings.bulksms_api_url
    if url.rstrip("/").endswith("/v1/sms/create"):
        url = "https://www.bulksmsnigeria.com/api/v2/sms"  # the legacy API can't use the OTP route
    response = requests.post(
        url,
        json={"from": settings.sms_sender_id[:11], "to": to, "body": body, "gateway": settings.bulksms_gateway},
        headers={"Accept": "application/json", "Authorization": f"Bearer {settings.bulksms_api_token}"},
        timeout=TIMEOUT_SECONDS,
    )
    data = _json(response)
    error = data.get("error")
    if response.status_code >= 400 or error or str(data.get("status") or "").lower() in ("error", "failed"):
        message = (error or {}).get("message") if isinstance(error, dict) else error
        raise MessagingError(str(message or data.get("message") or f"HTTP {response.status_code}"))
    info = data.get("data") or {}
    used = str(info.get("gateway_used") or "").lower()
    skipped = info.get("skipped_recipients") or []
    on_route = (not used or used in ("otp", "corporate", "direct-corporate")) and not skipped \
        and not data.get("route_notice") and not info.get("route_notice")
    if on_route:
        logger.info("SMS accepted by BulkSMSNigeria on the %s route (message %s)", used or "requested",
                    info.get("message_id"))
    else:
        logger.warning("BulkSMSNigeria didn't use the OTP route for this text (used %s; %s). Codes may not reach "
                       "numbers on Do-Not-Disturb: check that the sender ID is approved for the OTP route.",
                       used or "unknown", data.get("route_notice") or info.get("route_notice") or "skipped")
    return on_route


def _send_termii(to: str, body: str) -> None:
    response = requests.post(
        f"{settings.termii_base_url.rstrip('/')}/api/sms/send",
        json={
            "api_key": settings.termii_api_key,
            "to": to,
            "from": settings.sms_sender_id[:11],
            "sms": body,
            "type": "plain",
            # The "dnd" route reaches numbers on Do-Not-Disturb.
            "channel": "dnd",
        },
        timeout=TIMEOUT_SECONDS,
    )
    data = _json(response)
    if response.status_code >= 400 or not (data.get("message_id") or data.get("code") == "ok"):
        raise MessagingError(str(data.get("message") or f"HTTP {response.status_code}"))


def _sms_backup() -> str | None:
    """The other SMS service, when its key is set too: used if the main one fails."""
    main = sms_provider()
    if main == "bulksmsnigeria" and settings.termii_api_key:
        return "termii"
    if main == "termii" and settings.bulksms_api_token:
        return "bulksmsnigeria"
    return None


def send_sms(phone: str, body: str) -> None:
    provider = sms_provider()
    if provider is None:
        raise MessagingError("Text messages are not set up.")
    to = international_number(phone)
    last_error: MessagingError | None = None
    for name in (provider, _sms_backup()):
        if name is None:
            continue
        try:
            if name == "bulksmsnigeria":
                if not _send_bulksmsnigeria(to, body) and _sms_backup() == "termii" and name == provider:
                    # Sent on BulkSMSNigeria's ordinary route, which DND numbers block: also send through Termii.
                    _send_termii(to, body)
                    logger.warning("SMS also sent through Termii because BulkSMSNigeria used its ordinary route")
            else:
                _send_termii(to, body)
            if name != provider:
                logger.warning("SMS sent through the backup service (%s) after %s failed", name, provider)
            return
        except requests.RequestException as exc:
            logger.warning("SMS service %s unreachable: %s", name, exc)
            last_error = MessagingError("The text message service couldn't be reached.")
        except MessagingError as exc:
            logger.warning("SMS service %s refused a message: %s", name, exc)
            last_error = exc
    raise last_error or MessagingError("The text message couldn't be sent.")


def _send_brevo(to: str, subject: str, text: str, html: str | None = None, attachments=None) -> None:
    body = {
        "sender": {"name": settings.email_from_name, "email": settings.email_from_address},
        "to": [{"email": to}],
        "subject": subject,
        "textContent": text,
    }
    if html:
        body["htmlContent"] = html
    if attachments:
        body["attachment"] = [{"name": name, "content": base64.b64encode(data).decode()} for name, data, _ in attachments]
    response = requests.post(
        "https://api.brevo.com/v3/smtp/email",
        json=body,
        headers={"api-key": settings.brevo_api_key, "Accept": "application/json"},
        timeout=TIMEOUT_SECONDS,
    )
    if response.status_code >= 400:
        raise MessagingError(str(_json(response).get("message") or f"HTTP {response.status_code}"))


def _send_smtp(to: str, subject: str, text: str, html: str | None = None, attachments=None) -> None:
    message = EmailMessage()
    message["From"] = f"{settings.email_from_name} <{settings.email_from_address}>"
    message["To"] = to
    message["Subject"] = subject
    message.set_content(text)
    if html:
        message.add_alternative(html, subtype="html")
    for name, data, mime in attachments or []:
        maintype, _, subtype = mime.partition("/")
        message.add_attachment(data, maintype=maintype, subtype=subtype, filename=name)
    context = ssl.create_default_context()
    if settings.smtp_use_ssl:
        server = smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=TIMEOUT_SECONDS, context=context)
    else:
        server = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=TIMEOUT_SECONDS)
    with server:
        if not settings.smtp_use_ssl:
            server.starttls(context=context)
        if settings.smtp_username:
            server.login(settings.smtp_username, settings.smtp_password or "")
        server.send_message(message)


def send_email(to: str, subject: str, text: str, html: str | None = None, attachments=None) -> None:
    """attachments: optional (file name, bytes, MIME type) tuples, e.g. a PDF ticket."""
    provider = email_provider()
    if provider is None:
        raise MessagingError("Email is not set up.")
    try:
        if provider == "brevo":
            _send_brevo(to, subject, text, html, attachments)
        else:
            _send_smtp(to, subject, text, html, attachments)
    except requests.RequestException as exc:
        logger.warning("Email provider unreachable: %s", exc)
        raise MessagingError("The email service couldn't be reached.") from None
    except (smtplib.SMTPException, OSError) as exc:
        logger.warning("SMTP send failed: %s", exc)
        raise MessagingError("The email service couldn't send the message.") from None
    except MessagingError as exc:
        logger.warning("Email provider refused a message: %s", exc)
        raise
