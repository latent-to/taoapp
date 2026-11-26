"""The macro stats routes take start/end as strings; ISO 8601 must reach ClickHouse
in a form it can compare with a DateTime column."""

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from api.main import app, get_clickhouse_client
from api.routers.analytics.macro.root_claim_stats import normalize_datetime_string
from tests.conftest import DummyClickHouseClient, FakeQueryResult


class RecordingClickHouseClient(DummyClickHouseClient):
    def __init__(self):
        super().__init__([FakeQueryResult(named_results=[], result_rows=[])])
        self.parameters: list[dict | None] = []

    async def query(self, sql, parameters=None):
        self.parameters.append(parameters)
        return await super().query(sql, parameters)


def _get(path: str, params: dict):
    client = RecordingClickHouseClient()
    app.dependency_overrides[get_clickhouse_client] = lambda: client
    try:
        response = TestClient(app).get(path, params=params)
    finally:
        app.dependency_overrides.clear()
    return response, client


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("2026-10-28T04:36:44Z", "2026-10-28 04:36:44"),
        ("2026-10-28T04:36:44+00:00", "2026-10-28 04:36:44"),
        ("2026-10-28T06:36:44+02:00", "2026-10-28 04:36:44"),
        ("2026-10-27T23:36:44-05:00", "2026-10-28 04:36:44"),
        ("2026-10-28T04:36:44.987Z", "2026-10-28 04:36:44"),
        ("2026-10-28T04:36:44", "2026-10-28 04:36:44"),  # no offset: read as UTC
        ("2026-10-28", "2026-10-28 00:00:00"),
        ("0099-05-04", "0099-05-04 00:00:00"),  # the year stays four digits
        ("2026-10-28 04:36", "2026-10-28 04:36:00"),
        ("2026-10-28 04:36:44", "2026-10-28 04:36:44"),
    ],
)
def test_normalize_datetime_string(raw, expected):
    assert normalize_datetime_string(raw) == expected


@pytest.mark.parametrize("path", ["basket_stats", "root_claim_stats"])
def test_iso_start_and_end_are_sent_to_clickhouse_as_datetimes(path):
    response, client = _get(
        f"/api/beta/analytics/macro/{path}",
        {"start": "2026-10-28T04:36:44Z", "end": "2026-10-29T00:00:00Z"},
    )

    assert response.status_code == 200
    assert client.parameters == [
        {"start": "2026-10-28 04:36:44", "end": "2026-10-29 00:00:00"}
    ]


BAD_DATES = [
    "garbage",
    "2026/10/28",
    "2026-10-28 25:00",
    "2026-13-01",
    "2026-10-28Tnot-a-time",
    "0001-01-01T00:00:00+05:00",  # converting to UTC leaves the supported years
    "9999-12-31T23:59:59-05:00",
]


@pytest.mark.parametrize("raw", BAD_DATES)
def test_normalize_datetime_string_rejects_what_clickhouse_would_500_on(raw):
    with pytest.raises(HTTPException) as caught:
        normalize_datetime_string(raw)
    assert caught.value.status_code == 400


@pytest.mark.parametrize("path", ["basket_stats", "root_claim_stats"])
@pytest.mark.parametrize("raw", BAD_DATES)
def test_an_unparseable_date_is_a_400_and_never_reaches_clickhouse(path, raw):
    response, client = _get(f"/api/beta/analytics/macro/{path}", {"start": raw})

    assert response.status_code == 400
    assert "Invalid datetime" in response.json()["detail"]
    assert client.parameters == []
