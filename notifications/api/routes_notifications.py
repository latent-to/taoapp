"""In-app history (RFC §14): newest first, keyed by the time-ordered v7 id."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request

from notifications.api.deps import Installation, get_pool, installation_auth
from notifications.api.models import NotificationResponse, NotificationsResponse

router = APIRouter(prefix="/api/mobile")
MAX_LIMIT = 100


@router.get("/notifications", response_model=NotificationsResponse)
async def list_notifications(
    request: Request,
    installation: Installation = Depends(installation_auth),
    before: uuid.UUID | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=MAX_LIMIT),
) -> NotificationsResponse:
    async with get_pool(request).acquire() as conn:
        rows = await conn.fetch(
            "SELECT id, notification_type, payload, push_status, created_at FROM notices "
            "WHERE installation_id = $1 AND ($2::uuid IS NULL OR id < $2) "
            "ORDER BY id DESC LIMIT $3",
            installation.id,
            before,
            limit,
        )
    items = [
        NotificationResponse(
            id=r["id"],
            type=r["notification_type"],
            values=r["payload"] or {},
            push_status=r["push_status"],
            created_at=r["created_at"],
        )
        for r in rows
    ]
    next_before = items[-1].id if len(items) == limit else None
    return NotificationsResponse(notifications=items, next_before=next_before)
