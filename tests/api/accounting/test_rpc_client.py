from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.database import get_clickhouse_client
from api.routers.accounting.accounting import _substrate_for_block, router

COLDKEY = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"


class TrackingSubstrate:
    def __init__(self, label: str):
        self.label = label
        self.calls: list[str] = []

    async def get_block_hash(self, block):
        self.calls.append(f"get_block_hash:{block}")
        return "0xhash"

    async def get_chain_head(self):
        self.calls.append("get_chain_head")
        return "0xhead"

    async def get_block_number(self, block_hash):
        self.calls.append("get_block_number")
        return 99

    async def query(self, *args, **kwargs):
        self.calls.append("query")
        return {
            "nonce": 0,
            "consumers": 0,
            "providers": 1,
            "sufficients": 0,
            "data": {"free": 1, "reserved": 2, "frozen": 3, "flags": 0},
        }

    async def runtime_call(self, api, method, *args, **kwargs):
        self.calls.append(f"runtime_call:{method}")
        if method == "current_alpha_price":
            return 1_000_000_000
        return []


def test_substrate_for_block_selects_lite_when_block_omitted():
    lite, archive = object(), object()
    request = SimpleNamespace(
        state=SimpleNamespace(
            lite_substrate_client=lite,
            archive_substrate_client=archive,
        )
    )
    assert _substrate_for_block(request, None) is lite


def test_substrate_for_block_selects_archive_when_block_set():
    lite, archive = object(), object()
    request = SimpleNamespace(
        state=SimpleNamespace(
            lite_substrate_client=lite,
            archive_substrate_client=archive,
        )
    )
    assert _substrate_for_block(request, 1_000_000) is archive


def _make_accounting_client(lite, archive) -> TestClient:
    app = FastAPI()
    app.include_router(router, prefix="/api/beta")

    @app.middleware("http")
    async def set_state(request, call_next):
        request.state.lite_substrate_client = lite
        request.state.archive_substrate_client = archive
        return await call_next(request)

    async def override_clickhouse():
        return SimpleNamespace()

    app.dependency_overrides[get_clickhouse_client] = override_clickhouse
    return TestClient(app)


def test_spot_balance_uses_archive_when_block_set():
    lite = TrackingSubstrate("lite")
    archive = TrackingSubstrate("archive")
    client = _make_accounting_client(lite, archive)

    response = client.get(
        "/api/beta/accounting/spot-balance",
        params={"coldkey": COLDKEY, "block": 5_000_000},
    )

    assert response.status_code == 200
    assert "get_block_hash:5000000" in archive.calls
    assert lite.calls == []


def test_spot_balance_uses_lite_when_block_omitted():
    lite = TrackingSubstrate("lite")
    archive = TrackingSubstrate("archive")
    client = _make_accounting_client(lite, archive)

    response = client.get(
        "/api/beta/accounting/spot-balance",
        params={"coldkey": COLDKEY},
    )

    assert response.status_code == 200
    assert "get_chain_head" in lite.calls
    assert archive.calls == []


def test_price_at_block_uses_archive_when_block_set():
    lite = TrackingSubstrate("lite")
    archive = TrackingSubstrate("archive")
    client = _make_accounting_client(lite, archive)

    response = client.get(
        "/api/beta/accounting/price-at-block",
        params={"netuid": 1, "block": 5_000_000},
    )

    assert response.status_code == 200
    assert "get_block_hash:5000000" in archive.calls
    assert lite.calls == []
