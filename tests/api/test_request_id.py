import logging

from clickhouse_connect.driver.exceptions import OperationalError
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient

from api.error_handlers import register_error_handlers
from api.logger import logger as api_logger
from api.request_id import RequestIDMiddleware, resolve_request_id


def test_health_has_no_request_id(test_app_factory):
    response = test_app_factory({}).get("/health")
    assert response.status_code == 200
    assert "x-request-id" not in response.headers


def test_ready_has_no_request_id(test_app_factory):
    response = test_app_factory({"status": "ready"}).get("/ready")
    assert response.status_code == 200
    assert "x-request-id" not in response.headers


def test_root_echoes_request_id(test_app_factory):
    response = test_app_factory({}).get(
        "/",
        headers={"X-Request-ID": "from-gate-1"},
        follow_redirects=False,
    )
    assert response.headers.get("x-request-id") == "from-gate-1"


def test_root_generates_request_id_when_missing(test_app_factory):
    response = test_app_factory({}).get("/", follow_redirects=False)
    rid = response.headers.get("x-request-id")
    assert rid
    assert rid.startswith("api-")


def test_resolve_request_id_rejects_oversize():
    generated = resolve_request_id("x" * 200)
    assert generated != "x" * 200
    assert generated.startswith("api-")


def test_operational_error_log_includes_request_id(caplog, monkeypatch):
    monkeypatch.setattr(api_logger, "propagate", True)
    mini = FastAPI()
    register_error_handlers(mini)
    mini.add_middleware(RequestIDMiddleware)

    @mini.get("/boom")
    async def boom():
        raise OperationalError("down")

    with caplog.at_level(logging.ERROR, logger="taoapp-api"):
        response = TestClient(mini).get("/boom", headers={"X-Request-ID": "err-rid-9"})

    assert response.status_code == 503
    assert response.headers.get("x-request-id") == "err-rid-9"
    assert any(
        getattr(rec, "request_id", None) == "err-rid-9" for rec in caplog.records
    )


def test_streaming_body_log_includes_request_id(caplog, monkeypatch):
    monkeypatch.setattr(api_logger, "propagate", True)
    mini = FastAPI()
    mini.add_middleware(RequestIDMiddleware)

    @mini.get("/stream-log")
    async def stream_log():
        def gen():
            api_logger.info("during-body")
            yield b"ok"

        return StreamingResponse(gen())

    with caplog.at_level(logging.INFO, logger="taoapp-api"):
        response = TestClient(mini).get(
            "/stream-log", headers={"X-Request-ID": "stream-rid-1"}
        )

    assert response.status_code == 200
    assert response.content == b"ok"
    assert any(
        rec.getMessage() == "during-body"
        and getattr(rec, "request_id", None) == "stream-rid-1"
        for rec in caplog.records
    )
