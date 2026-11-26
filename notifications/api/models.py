"""Request and response models for /api/mobile (RFC §14)."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

TAO_DECIMALS = 9
SLIPPAGE_DECIMALS = 6
# 21,000,000 is the supply cap of TAO and of each subnet's alpha.
MAX_AMOUNT = Decimal("21000000")
HEX_HASH = r"^(0x)?[0-9a-fA-F]{64}$"
HEX_BYTES = r"^(0x)?([0-9a-fA-F]{2})+$"


def at_most_nine_decimals(value: Decimal | None) -> Decimal | None:
    """A TAO amount is an integer number of rao; more than nine decimals is not an amount."""
    if value is not None and value.as_tuple().exponent < -TAO_DECIMALS:
        raise ValueError(f"at most {TAO_DECIMALS} decimal places")
    return value


def no_nul(value: str | None) -> str | None:
    """Postgres text cannot hold U+0000; refuse it here, not as a 500 there."""
    if value is not None and "\x00" in value:
        raise ValueError("must not contain a NUL character")
    return value


def in_utc(value: datetime) -> datetime:
    """A time near the end of the calendar with a negative offset has no UTC
    form; refuse it instead of failing when it is stored."""
    try:
        return value.astimezone(timezone.utc)
    except OverflowError:
        raise ValueError("out of range") from None


def at_most_six_decimals(value: Decimal) -> Decimal:
    if value.as_tuple().exponent < -SLIPPAGE_DECIMALS:
        raise ValueError(f"at most {SLIPPAGE_DECIMALS} decimal places")
    return value


Platform = Literal["ios", "android"]
Condition = Literal["above", "below"]
AddressKind = Literal[
    "transfer",
    "stake_transfer",
    "multisig",
    "proxy",
    "pure",
    "proxy_announce",
    "coldkey_swap",
    "hotkey_swap",
]
TradeSide = Literal["buy", "sell"]


class ChallengeResponse(BaseModel):
    challenge: str
    expires_at: datetime


class Attestation(BaseModel):
    """What ``@expo/app-integrity`` returned for the challenge. iOS sends
    ``key_id`` (from generateKeyAsync) and ``attestation`` (from
    attestKeyAsync); Android sends ``token`` (from
    requestIntegrityCheckAsync)."""

    model_config = ConfigDict(extra="forbid")
    challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")
    key_id: str | None = Field(default=None, max_length=128)
    attestation: str | None = Field(default=None, max_length=14_000)
    token: str | None = Field(default=None, max_length=14_000)


class RegisterDeviceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    platform: Platform
    app_version: str = Field(min_length=1, max_length=32)
    push_token: str | None = Field(default=None, max_length=256)
    attestation: Attestation | None = None
    network_id: str | None = Field(default=None, max_length=66)

    _text = field_validator("app_version", "push_token")(no_nul)


class RegisterDeviceResponse(BaseModel):
    installation_id: uuid.UUID
    secret: str
    network_id: str


class VerifyTokenRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(min_length=1, max_length=64)


class PatchDeviceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    push_token: str | None = Field(default=None, max_length=256)
    push_enabled: bool | None = None
    hide_amounts: bool | None = None
    critical_enabled: bool | None = None
    critical_allowed: bool | None = None
    news_enabled: bool | None = None
    app_version: str | None = Field(default=None, min_length=1, max_length=32)

    _text = field_validator("app_version", "push_token")(no_nul)


class DeviceResponse(BaseModel):
    installation_id: uuid.UUID
    platform: Platform
    push_token_set: bool
    push_token_verified: bool
    push_enabled: bool
    hide_amounts: bool
    critical_enabled: bool
    critical_allowed: bool
    news_enabled: bool
    app_version: str


class CreateAlertRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    netuid: int = Field(ge=0, le=65535)
    condition: Condition
    target: Decimal = Field(gt=0, le=Decimal("1000000"))
    margin: Decimal | None = Field(default=None, ge=0, le=1)
    repeat: bool = False
    network_id: str | None = Field(default=None, max_length=66)

    _target_scale = field_validator("target")(at_most_nine_decimals)


class PatchAlertRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    condition: Condition | None = None
    target: Decimal | None = Field(default=None, gt=0, le=Decimal("1000000"))
    margin: Decimal | None = Field(default=None, ge=0, le=1)
    repeat: bool | None = None
    is_enabled: bool | None = None

    _target_scale = field_validator("target")(at_most_nine_decimals)


class TradePlanRequest(BaseModel):
    """The prepared trade of one price watch (RFC §7). ``amount`` is what is
    spent, with nine decimals: TAO for a buy, alpha for a sell."""

    model_config = ConfigDict(extra="forbid")
    side: TradeSide
    amount: Decimal = Field(gt=0, le=MAX_AMOUNT)
    max_slippage: Decimal = Field(ge=0, le=1)
    hotkey: str | None = Field(default=None, max_length=64)
    valid_until: AwareDatetime
    confirm_seconds: int = Field(default=300, ge=30, le=3600)
    is_enabled: bool = True

    _amount_scale = field_validator("amount")(at_most_nine_decimals)
    _slippage_scale = field_validator("max_slippage")(at_most_six_decimals)
    _valid_until_utc = field_validator("valid_until")(in_utc)


class TradePlanResponse(BaseModel):
    side: TradeSide
    amount: str
    amount_rao: str
    max_slippage: str
    hotkey: str | None
    valid_until: datetime
    confirm_seconds: int
    is_enabled: bool
    created_at: datetime
    updated_at: datetime


class AlertResponse(BaseModel):
    id: uuid.UUID
    netuid: int
    condition: Condition
    target: str
    target_rao: str
    margin: str
    repeat: bool
    is_enabled: bool
    revision: int
    state: str
    last_fired_at: datetime | None
    created_at: datetime
    updated_at: datetime
    trade: TradePlanResponse | None = None
    already_crossed: bool | None = None


class AlertsResponse(BaseModel):
    alerts: list[AlertResponse]


class NotificationResponse(BaseModel):
    id: uuid.UUID
    type: str
    values: dict[str, Any]
    push_status: str
    created_at: datetime


class NotificationsResponse(BaseModel):
    notifications: list[NotificationResponse]
    next_before: uuid.UUID | None


class AppVersionResponse(BaseModel):
    platform: Platform
    latest: str | None
    minimum: str | None


class AddressWatchInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    address: str = Field(min_length=1, max_length=64)
    kind: AddressKind
    signatory: str | None = Field(default=None, max_length=64)
    is_enabled: bool = True


class PutAddressWatchesRequest(BaseModel):
    """The installation's whole set (RFC §14). ``drop_copied`` names
    addresses whose server-made copies (``copied_from`` set) are deleted."""

    model_config = ConfigDict(extra="forbid")
    watches: list[AddressWatchInput] = Field(max_length=1000)
    drop_copied: list[str] = Field(default_factory=list, max_length=1000)
    network_id: str | None = Field(default=None, max_length=66)


class AddressWatchResponse(BaseModel):
    id: uuid.UUID
    address: str
    kind: AddressKind
    signatory: str | None
    is_enabled: bool
    copied_from: str | None
    created_at: datetime
    updated_at: datetime


class AddressWatchesResponse(BaseModel):
    watches: list[AddressWatchResponse]


class SubmissionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    extrinsic_hash: str = Field(pattern=HEX_HASH)


class ProxyAnnouncementRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    call_hash: str = Field(pattern=HEX_HASH)
    call_body: str = Field(pattern=HEX_BYTES, max_length=16_000)
    network_id: str | None = Field(default=None, max_length=66)


class ClaimTradeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    extrinsic_hash: str = Field(pattern=HEX_HASH)


class DeclineTradeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: Literal["declined", "missed"]


class TradeRequestResponse(BaseModel):
    id: uuid.UUID
    alert_id: uuid.UUID
    status: str
    deadline: datetime
    extrinsic_hash: str | None
    submitted_at: datetime | None
    resolved_at: datetime | None
