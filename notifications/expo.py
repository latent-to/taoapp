"""Expo push HTTP client and message construction (RFC §10, §11)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import httpx

from notifications import metrics
from notifications.config import Settings
from notifications.log import redact
from notifications.text import render, screen_for

MAX_MESSAGES_PER_REQUEST = 100
MAX_RECEIPTS_PER_REQUEST = 1000
MAX_PAYLOAD_BYTES = 4096

# notification_type -> (expo priority, ttl seconds). trade_confirm uses the
# request's remaining time (step 5).
PRIORITY_TTL: dict[str, tuple[str, int]] = {
    "price_crossed": ("high", 900),
    "subnet_removed": ("high", 86_400),
    "news": ("normal", 86_400),
    "digest": ("normal", 86_400),
    "still_watching": ("normal", 86_400),
}
DEFAULT_PRIORITY_TTL = ("high", 86_400)

CHANNELS: dict[str, str] = {
    "price_crossed": "price",
    "subnet_removed": "price",
    "critical": "critical",
    "news": "news",
    "digest": "price",
    "transfer": "money",
    "stake_transfer": "money",
    "multisig": "multisig",
    "proxy": "proxy",
    "pure": "proxy",
    "proxy_announce": "proxy",
    "coldkey_swap": "keys",
    "hotkey_swap": "keys",
}
DEFAULT_CHANNEL = "default"


def channel_for(notice_type: str, values: dict[str, Any]) -> str:
    """The Android channel. A digest goes to the channel of what it stands
    for: an address kind's, or price."""
    if notice_type == "digest":
        return CHANNELS.get(str(values.get("kind")), CHANNELS["digest"])
    return CHANNELS.get(notice_type, DEFAULT_CHANNEL)


RETRYABLE_TICKET_ERRORS = frozenset({"MessageRateExceeded"})
# Request-level error codes that will not pass on retry.
PERMANENT_REQUEST_ERRORS = frozenset(
    {
        "VALIDATION_ERROR",
        "PUSH_TOO_MANY_EXPERIENCE_IDS",
        "PUSH_TOO_MANY_NOTIFICATIONS",
        "PUSH_TOO_MANY_RECEIPTS",
        "UNAUTHORIZED",
    }
)
DEVICE_GONE = "DeviceNotRegistered"


class ExpoTransientError(RuntimeError):
    """A failure that may pass on retry. ``outcome_known`` says whether Expo
    provably did not accept the batch (429, 5xx, a connection that was never
    opened, a request-level rejection): the caller may resend. When False
    (a timeout or dropped connection after the request was written, a
    malformed 200) the batch may already be on the phones, and a notice
    claimed for it must not be resent (RFC §17.3: nothing doubled)."""

    def __init__(self, message: str, *, outcome_known: bool = True) -> None:
        super().__init__(message)
        self.outcome_known = outcome_known


class ExpoRequestError(RuntimeError):
    """A 4xx we must not retry (bad payload, credentials)."""


@dataclass(frozen=True)
class Ticket:
    ok: bool
    id: str | None
    error: str | None
    message: str | None


def build_message(
    *,
    token: str,
    platform: str,
    notice_id: str,
    notice_type: str,
    values: dict[str, Any],
    hide_amounts: bool,
    android_data_only: bool,
    collapse_id: str | None = None,
    ttl_override: int | None = None,
) -> dict[str, Any]:
    priority, ttl = PRIORITY_TTL.get(notice_type, DEFAULT_PRIORITY_TTL)
    if ttl_override is not None:
        ttl = ttl_override
    title, body = render(notice_type, values, hide_amounts)
    data: dict[str, Any] = {
        "v": 1,
        "type": notice_type,
        "notice_id": notice_id,
        "screen": screen_for(notice_type),
    }
    for key, value in values.items():
        if key not in data and value is not None:
            data[key] = value
    message: dict[str, Any] = {
        "to": token,
        "data": data,
        "priority": priority,
        "ttl": ttl,
        "channelId": channel_for(notice_type, values),
    }
    if platform == "ios" or not android_data_only:
        message["title"] = title
        message["body"] = body
        message["sound"] = "default"
    if platform == "ios":
        message["mutableContent"] = True
    if collapse_id:
        message["collapseId"] = collapse_id
        if platform == "android":
            message["tag"] = collapse_id
    _trim_to_limit(message)
    return message


def _trim_to_limit(message: dict[str, Any]) -> None:
    """Drop extra data keys, the largest first, until the payload fits
    Expo's 4 KB limit. The ids a screen opens with are small, so what goes
    is the bulk (the text of a call) and they stay."""
    keep = {"v", "type", "notice_id", "screen"}
    while len(json.dumps(message, separators=(",", ":")).encode()) > MAX_PAYLOAD_BYTES:
        extras = [k for k in message["data"] if k not in keep]
        if not extras:
            message["body"] = message.get("body", "")[:200]
            break
        largest = max(
            extras,
            key=lambda k: len(json.dumps(message["data"][k], separators=(",", ":"))),
        )
        del message["data"][largest]


def build_verify_message(token: str, code: str) -> dict[str, Any]:
    return {
        "to": token,
        "data": {"v": 1, "type": "verify_token", "code": code},
        "priority": "high",
        "ttl": 600,
        "_contentAvailable": True,
    }


class ExpoClient:
    def __init__(
        self, settings: Settings, client: httpx.AsyncClient | None = None
    ) -> None:
        self.settings = settings
        # keepalive_expiry below Expo's idle timeout: a request never goes
        # out on a connection the server may have closed, so a dropped
        # response (outcome_known=False) is a genuine unknown, not a stale
        # keep-alive.
        self.client = client or httpx.AsyncClient(
            timeout=10.0, limits=httpx.Limits(keepalive_expiry=5.0)
        )

    @property
    def configured(self) -> bool:
        return bool(self.settings.expo_access_token)

    def _headers(self) -> dict[str, str]:
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "Accept-Encoding": "gzip, deflate",
        }
        if self.settings.expo_access_token:
            headers["Authorization"] = f"Bearer {self.settings.expo_access_token}"
        return headers

    async def _post(self, url: str, payload: Any) -> dict[str, Any]:
        try:
            response = await self.client.post(
                url, json=payload, headers=self._headers()
            )
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as exc:
            # The request never left: safe to resend.
            metrics.expo_requests.labels(status="network_error").inc()
            raise ExpoTransientError(f"expo request failed: {exc}") from exc
        except httpx.HTTPError as exc:
            # Written but not answered (read timeout, reset): Expo may have it.
            metrics.expo_requests.labels(status="network_error").inc()
            raise ExpoTransientError(
                f"expo request failed: {exc}", outcome_known=False
            ) from exc
        metrics.expo_requests.labels(status=str(response.status_code)).inc()
        if response.status_code == 429 or response.status_code >= 500:
            raise ExpoTransientError(f"expo returned {response.status_code}")
        if response.status_code >= 400:
            raise ExpoRequestError(
                f"expo returned {response.status_code}: {redact(response.text[:200])}"
            )
        try:
            return response.json()
        except ValueError as exc:
            raise ExpoTransientError(
                "expo returned non-JSON body", outcome_known=False
            ) from exc

    async def send(self, messages: list[dict[str, Any]]) -> list[Ticket]:
        if len(messages) > MAX_MESSAGES_PER_REQUEST:
            raise ValueError("too many messages for one Expo request")
        body = await self._post(self.settings.expo_send_url, messages)
        if body.get("errors"):
            codes = {e.get("code") for e in body["errors"] if isinstance(e, dict)}
            text = f"expo request-level errors: {redact(str(body['errors']))}"
            if codes & PERMANENT_REQUEST_ERRORS:
                raise ExpoRequestError(text)
            raise ExpoTransientError(text)
        tickets = body.get("data")
        if (
            not isinstance(tickets, list)
            or len(tickets) != len(messages)
            or not all(isinstance(t, dict) for t in tickets)
        ):
            # Accepted or not, we cannot tell: the caller fails the claim.
            raise ExpoTransientError(
                "expo ticket body is malformed", outcome_known=False
            )
        return [_parse_ticket(t) for t in tickets]

    async def get_receipts(self, ticket_ids: list[str]) -> dict[str, Ticket]:
        if len(ticket_ids) > MAX_RECEIPTS_PER_REQUEST:
            raise ValueError("too many receipt ids for one Expo request")
        body = await self._post(self.settings.expo_receipts_url, {"ids": ticket_ids})
        data = body.get("data") or {}
        if not isinstance(data, dict) or not all(
            isinstance(r, dict) for r in data.values()
        ):
            # Permanent for this page: the caller skips it and keeps paging.
            raise ExpoRequestError("expo receipts body is malformed")
        return {tid: _parse_ticket(receipt, tid) for tid, receipt in data.items()}

    async def aclose(self) -> None:
        await self.client.aclose()


def _parse_ticket(raw: dict[str, Any], ticket_id: str | None = None) -> Ticket:
    status = raw.get("status")
    if status == "ok":
        return Ticket(True, raw.get("id", ticket_id), None, None)
    details = raw.get("details") or {}
    return Ticket(
        False,
        raw.get("id", ticket_id),
        details.get("error") or "unknown",
        raw.get("message"),
    )
