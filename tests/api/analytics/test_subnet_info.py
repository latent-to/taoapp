from fastapi.testclient import TestClient

from api.main import app, get_clickhouse_client
from tests.conftest import DummyClickHouseClient, FakeQueryResult

BASE = "/api/beta/analytics/subnets/info"


class FailingClickHouseClient(DummyClickHouseClient):
    async def query(self, sql, parameters=None):
        raise RuntimeError("clickhouse unavailable")


def _get(client, path: str):
    app.dependency_overrides[get_clickhouse_client] = lambda: client
    try:
        return TestClient(app).get(f"{BASE}{path}")
    finally:
        app.dependency_overrides.clear()


def test_subnet_info_unexpected_error_is_a_500_with_detail():
    # Issue #1766: the handler raised Exception(status_code=...), a TypeError
    # that left the route as a bare 500 with no detail.
    response = _get(FailingClickHouseClient([]), "/15")

    assert response.status_code == 500
    assert response.json() == {"detail": "clickhouse unavailable"}


def test_subnet_info_validation_error_is_a_500_with_detail():
    # A row that fails AnalyticsSubnetsInfo(**row) takes the same except branch.
    client = DummyClickHouseClient(
        [FakeQueryResult(named_results=[{"netuid": "not-an-int"}], result_rows=[(1,)])]
    )
    response = _get(client, "/15")

    assert response.status_code == 500
    assert "validation error" in response.json()["detail"]


def test_subnet_info_missing_netuid_is_a_404():
    client = DummyClickHouseClient([FakeQueryResult(named_results=[], result_rows=[])])
    response = _get(client, "/999")

    assert response.status_code == 404
    # Re-raised as-is: the detail does not repeat the status code ("404: ...").
    assert response.json() == {"detail": "Subnet with netuid 999 not found"}
