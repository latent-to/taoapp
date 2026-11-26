"""Service configuration, read once from the environment at startup.

Every entrypoint calls ``load_settings()`` first. A bad value stops the
process with a message instead of surfacing later as a confusing failure.
Follows the repo convention of plain ``os.getenv`` (see ``api/constants.py``).
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

DEFAULT_LITE_RPC_ENDPOINT = "wss://lite.sub.latent.to:443"
DEFAULT_ARCHIVE_RPC_ENDPOINT = "wss://archive.sub.latent.to:443"
DEFAULT_FALLBACK_RPC_ENDPOINT = "wss://entrypoint-finney.opentensor.ai:443"
EXPO_SEND_URL = "https://exp.host/--/api/v2/push/send"
EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts"

RAO_PER_TAO = 10**9


class ConfigError(SystemExit):
    def __init__(self, message: str) -> None:
        super().__init__(f"config: {message}")


def _str(name: str, default: str | None = None) -> str:
    value = os.getenv(name)
    if value is None or value == "":
        if default is None:
            raise ConfigError(f"{name} is required")
        return default
    return value


def _opt(name: str) -> str | None:
    value = os.getenv(name)
    return value if value else None


def _int(name: str, default: int, *, minimum: int = 0) -> int:
    raw = os.getenv(name)
    if raw is None or raw == "":
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ConfigError(f"{name} must be an integer, got {raw!r}") from None
    if value < minimum:
        raise ConfigError(f"{name} must be >= {minimum}, got {value}")
    return value


def _float(name: str, default: float, *, minimum: float = 0.0) -> float:
    raw = os.getenv(name)
    if raw is None or raw == "":
        return default
    try:
        value = float(raw)
    except ValueError:
        raise ConfigError(f"{name} must be a number, got {raw!r}") from None
    if value < minimum:
        raise ConfigError(f"{name} must be >= {minimum}, got {value}")
    return value


def _decimal(name: str, default: str, *, minimum: str) -> Decimal:
    raw = os.getenv(name) or default
    try:
        value = Decimal(raw)
    except InvalidOperation:
        raise ConfigError(f"{name} must be a decimal, got {raw!r}") from None
    if value < Decimal(minimum):
        raise ConfigError(f"{name} must be >= {minimum}, got {value}")
    return value


def _bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or raw == "":
        return default
    lowered = raw.strip().lower()
    if lowered in ("1", "true", "yes", "on"):
        return True
    if lowered in ("0", "false", "no", "off"):
        return False
    raise ConfigError(f"{name} must be true or false, got {raw!r}")


def _list(name: str) -> tuple[str, ...]:
    raw = os.getenv(name) or ""
    return tuple(part.strip() for part in raw.split(",") if part.strip())


def _app_ids(name: str) -> tuple[str, ...]:
    """Apple App IDs: ``<team id>.<bundle id>``, comma separated."""
    values = _list(name)
    for value in values:
        prefix, _, bundle = value.partition(".")
        if not prefix or not bundle:
            raise ConfigError(
                f"{name}: {value!r} is not <team id>.<bundle id>, e.g. ABCDE12345.app.tao"
            )
    return values


def _service_account(name: str) -> str | None:
    """A Google service account key (the JSON text). Only its shape is
    checked here; the value is a secret and is never echoed."""
    raw = _opt(name)
    if raw is None:
        return None
    try:
        info = json.loads(raw)
    except ValueError:
        raise ConfigError(f"{name} must be the service account JSON") from None
    if not isinstance(info, dict) or not all(
        info.get(key) for key in ("client_email", "private_key", "token_uri")
    ):
        raise ConfigError(f"{name} must hold client_email, private_key and token_uri")
    return raw


@dataclass(frozen=True)
class Settings:
    # Database
    database_url: str
    database_direct_url: str
    api_pool_size: int
    worker_pool_size: int
    statement_timeout_ms: int
    idle_in_transaction_timeout_ms: int

    # Chain
    lite_rpc_endpoint: str
    archive_rpc_endpoint: str
    fallback_rpc_endpoint: str
    lite_window_blocks: int
    head_poll_seconds: float
    recovery_gap_blocks: int

    # Ports
    api_port: int
    operator_port: int | None
    worker_port: int

    # Expo
    expo_access_token: str | None
    expo_send_url: str
    expo_receipts_url: str
    deliver_jobs_per_second: float
    deliver_concurrency: int
    deliver_max_attempts: int
    android_data_only: bool

    # Rules
    token_verification_required: bool
    attestation_required: bool
    price_watch_limit: int
    address_watch_limit: int
    address_digest_threshold: int
    price_push_cap_per_hour: int
    news_cap_per_day: int
    margin_floor: Decimal
    price_notice_max_age_seconds: int
    verify_code_ttl_seconds: int

    # Abuse (RFC §15)
    register_rate_per_minute: int
    installation_rate_per_minute: int
    rate_limit_proxy_hops: int
    attestation_challenge_ttl_seconds: int
    attestation_failure_limit_per_hour: int
    app_attest_app_ids: tuple[str, ...]
    app_attest_allow_development: bool
    play_integrity_package_name: str | None
    play_integrity_service_account_json: str | None

    # Retention
    notice_retention_days: int
    fact_retention_days: int
    submission_retention_hours: int
    installation_retention_days_no_token: int
    installation_retention_days_with_token: int
    still_watching_warning_days: int

    # Operator (step 6; parsed, unused in step 1)
    operator_google_client_id: str | None
    operator_create_group: str | None
    operator_approve_group: str | None
    discord_webhook_url: str | None

    log_level: str


def load_settings() -> Settings:
    database_url = _str("DATABASE_URL")
    operator_port_raw = _opt("OPERATOR_PORT")
    operator_port = int(operator_port_raw) if operator_port_raw else None
    if operator_port is not None and operator_port <= 0:
        raise ConfigError("OPERATOR_PORT must be a positive port number")
    return Settings(
        database_url=database_url,
        database_direct_url=_str("DATABASE_DIRECT_URL", database_url),
        api_pool_size=_int("API_POOL_SIZE", 8, minimum=1),
        worker_pool_size=_int("WORKER_POOL_SIZE", 4, minimum=1),
        statement_timeout_ms=_int("STATEMENT_TIMEOUT_MS", 10_000, minimum=1),
        idle_in_transaction_timeout_ms=_int(
            "IDLE_IN_TRANSACTION_TIMEOUT_MS", 30_000, minimum=1
        ),
        lite_rpc_endpoint=_str("LITE_RPC_ENDPOINT", DEFAULT_LITE_RPC_ENDPOINT),
        archive_rpc_endpoint=_str("ARCHIVE_RPC_ENDPOINT", DEFAULT_ARCHIVE_RPC_ENDPOINT),
        fallback_rpc_endpoint=_str(
            "FALLBACK_RPC_ENDPOINT", DEFAULT_FALLBACK_RPC_ENDPOINT
        ),
        lite_window_blocks=_int("LITE_WINDOW_BLOCKS", 250, minimum=1),
        head_poll_seconds=_float("HEAD_POLL_SECONDS", 6.0, minimum=0.5),
        recovery_gap_blocks=_int("RECOVERY_GAP_BLOCKS", 7200, minimum=1),
        api_port=_int("API_PORT", 8090, minimum=1),
        operator_port=operator_port,
        worker_port=_int("WORKER_PORT", 8092, minimum=1),
        expo_access_token=_opt("EXPO_ACCESS_TOKEN"),
        expo_send_url=_str("EXPO_SEND_URL", EXPO_SEND_URL),
        expo_receipts_url=_str("EXPO_RECEIPTS_URL", EXPO_RECEIPTS_URL),
        deliver_jobs_per_second=_float("DELIVER_JOBS_PER_SECOND", 5.0, minimum=0.1),
        deliver_concurrency=_int("DELIVER_CONCURRENCY", 4, minimum=1),
        deliver_max_attempts=_int("DELIVER_MAX_ATTEMPTS", 8, minimum=1),
        android_data_only=_bool("ANDROID_DATA_ONLY", False),
        token_verification_required=_bool("TOKEN_VERIFICATION_REQUIRED", True),
        attestation_required=_bool("ATTESTATION_REQUIRED", False),
        price_watch_limit=_int("PRICE_WATCH_LIMIT", 100, minimum=1),
        address_watch_limit=_int("ADDRESS_WATCH_LIMIT", 50, minimum=1),
        address_digest_threshold=_int("ADDRESS_DIGEST_THRESHOLD", 5, minimum=1),
        price_push_cap_per_hour=_int("PRICE_PUSH_CAP_PER_HOUR", 30, minimum=0),
        news_cap_per_day=_int("NEWS_CAP_PER_DAY", 1, minimum=1),
        margin_floor=_decimal("MARGIN_FLOOR", "0.005", minimum="0.005"),
        price_notice_max_age_seconds=_int(
            "PRICE_NOTICE_MAX_AGE_SECONDS", 900, minimum=1
        ),
        verify_code_ttl_seconds=_int("VERIFY_CODE_TTL_SECONDS", 600, minimum=30),
        register_rate_per_minute=_int("REGISTER_RATE_LIMIT_PER_MINUTE", 20),
        installation_rate_per_minute=_int("INSTALLATION_RATE_LIMIT_PER_MINUTE", 60),
        rate_limit_proxy_hops=_int("RATE_LIMIT_PROXY_HOPS", 1),
        attestation_challenge_ttl_seconds=_int(
            "ATTESTATION_CHALLENGE_TTL_SECONDS", 300, minimum=30
        ),
        attestation_failure_limit_per_hour=_int(
            "ATTESTATION_FAILURE_LIMIT_PER_HOUR", 5
        ),
        app_attest_app_ids=_app_ids("APP_ATTEST_APP_IDS"),
        app_attest_allow_development=_bool("APP_ATTEST_ALLOW_DEVELOPMENT", False),
        play_integrity_package_name=_opt("PLAY_INTEGRITY_PACKAGE_NAME"),
        play_integrity_service_account_json=_service_account(
            "PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON"
        ),
        notice_retention_days=_int("NOTICE_RETENTION_DAYS", 90, minimum=1),
        fact_retention_days=_int("FACT_RETENTION_DAYS", 7, minimum=1),
        submission_retention_hours=_int("SUBMISSION_RETENTION_HOURS", 24, minimum=1),
        installation_retention_days_no_token=_int(
            "INSTALLATION_RETENTION_DAYS_NO_TOKEN", 30, minimum=1
        ),
        installation_retention_days_with_token=_int(
            "INSTALLATION_RETENTION_DAYS_WITH_TOKEN", 180, minimum=1
        ),
        still_watching_warning_days=_int("STILL_WATCHING_WARNING_DAYS", 7, minimum=1),
        operator_google_client_id=_opt("OPERATOR_GOOGLE_CLIENT_ID"),
        operator_create_group=_opt("OPERATOR_CREATE_GROUP"),
        operator_approve_group=_opt("OPERATOR_APPROVE_GROUP"),
        discord_webhook_url=_opt("DISCORD_WEBHOOK_URL"),
        log_level=_str("LOG_LEVEL", "INFO").upper(),
    )
