"""A notice the expander is about to write."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any


@dataclass
class Notice:
    id: uuid.UUID
    notification_type: str
    event_id: str
    subscription_id: uuid.UUID
    installation_id: uuid.UUID
    payload: dict[str, Any]
    # ``queued`` is pushed. A notice written ``dropped`` or ``digested`` is
    # history only: it gets no deliver job.
    push_status: str = "queued"
    push_error: str | None = None
