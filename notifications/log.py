"""Named logger for the service, with a request-id field for the API."""

from __future__ import annotations

import contextvars
import logging
import re

logger = logging.getLogger("taoapp-notifications")
logger.propagate = False

request_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "notifications_request_id", default=None
)

_EXPO_TOKEN = re.compile(r"ExponentPushToken\[[^\]]*\]|ExpoPushToken\[[^\]]*\]")


class RequestIDFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = request_id_var.get() or "-"
        return True


def configure_logging(level: str = "INFO") -> None:
    logger.setLevel(level)
    if not logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(
            logging.Formatter(
                "%(asctime)s - %(name)s - %(levelname)s - %(module)s - "
                "%(request_id)s - %(message)s"
            )
        )
        handler.addFilter(RequestIDFilter())
        logger.addHandler(handler)


def redact(text: str) -> str:
    """Mask push tokens before they reach a log line (RFC §15.5)."""
    return _EXPO_TOKEN.sub("ExponentPushToken[…]", text)
