"""Unauthenticated routes: health, readiness, app version."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from notifications.api.deps import get_pool
from notifications.api.errors import ApiError
from notifications.api.models import AppVersionResponse, Platform

router = APIRouter()


@router.get("/health", include_in_schema=False)
async def health() -> dict[str, str]:
    return {"status": "healthy"}


@router.get("/ready", include_in_schema=False)
async def ready(request: Request) -> dict[str, str]:
    try:
        async with get_pool(request).acquire() as conn:
            await conn.fetchval("SELECT 1")
    except Exception:
        raise ApiError(503, "not_ready", "database unavailable") from None
    return {"status": "ready"}


@router.get("/api/mobile/app-version", response_model=AppVersionResponse)
async def app_version(
    request: Request, platform: Platform = Query(...)
) -> AppVersionResponse:
    async with get_pool(request).acquire() as conn:
        row = await conn.fetchrow(
            "SELECT latest, minimum FROM app_versions WHERE platform = $1", platform
        )
    return AppVersionResponse(
        platform=platform,
        latest=row["latest"] if row else None,
        minimum=row["minimum"] if row else None,
    )


__all__ = ["router", "Depends"]
