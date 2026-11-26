"""Global exception handlers for the FastAPI application."""

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from clickhouse_connect.driver.exceptions import DatabaseError, OperationalError

from api import logger
from api.request_id import get_request_id


def _error_headers() -> dict[str, str]:
    rid = get_request_id()
    if rid:
        return {"X-Request-ID": rid}
    return {}


def register_error_handlers(app: FastAPI) -> None:
    """Register global exception handlers for the FastAPI application."""

    @app.exception_handler(OperationalError)
    async def handle_clickhouse_operational_error(_: Request, exc: OperationalError):
        logger.error("ClickHouse connection error: %s", exc)
        return JSONResponse(
            status_code=503,
            content={
                "detail": "Database connection unavailable. Please try again later."
            },
            headers=_error_headers(),
        )

    @app.exception_handler(DatabaseError)
    async def handle_clickhouse_database_error(_: Request, exc: DatabaseError):
        error_msg = str(exc).lower()
        if (
            ("database" in error_msg and "doesn't exist" in error_msg)
            or ("table" in error_msg and "doesn't exist" in error_msg)
            or "unknown database" in error_msg
        ):
            logger.error("ClickHouse database/table error: %s", exc)
            return JSONResponse(
                status_code=503,
                content={
                    "detail": "Database or table not found. Service configuration error."
                },
                headers=_error_headers(),
            )

        logger.error("ClickHouse database error: %s", exc)
        return JSONResponse(
            status_code=500,
            content={"detail": "Database error occurred."},
            headers=_error_headers(),
        )
