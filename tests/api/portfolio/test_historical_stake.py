from datetime import datetime, timedelta, timezone

import pytest

from api.routers.portfolio.historical_stake import is_hour_bucket_completed
from tests.conftest import FakeQueryResult


@pytest.mark.parametrize(
    ("timestamp", "now", "expected"),
    [
        # Current open hour is incomplete
        (
            datetime(2026, 8, 11, 5, 0, 0, tzinfo=timezone.utc),
            datetime(2026, 8, 11, 5, 30, 0, tzinfo=timezone.utc),
            False,
        ),
        # Exactly at the next hour boundary becomes completed
        (
            datetime(2026, 8, 11, 4, 0, 0, tzinfo=timezone.utc),
            datetime(2026, 8, 11, 5, 0, 0, tzinfo=timezone.utc),
            True,
        ),
        # Prior hours are completed
        (
            datetime(2026, 8, 11, 3, 0, 0, tzinfo=timezone.utc),
            datetime(2026, 8, 11, 5, 15, 0, tzinfo=timezone.utc),
            True,
        ),
        # Naive timestamps are treated as UTC
        (
            datetime(2026, 8, 11, 4, 0, 0),
            datetime(2026, 8, 11, 5, 0, 0, tzinfo=timezone.utc),
            True,
        ),
    ],
)
def test_is_hour_bucket_completed(timestamp, now, expected):
    assert is_hour_bucket_completed(timestamp, now=now) is expected


@pytest.mark.asyncio
async def test_historical_stake_includes_completed_flag(test_app_factory):
    now = datetime.now(timezone.utc)
    current_hour = now.replace(minute=0, second=0, microsecond=0)
    completed_ts = current_hour - timedelta(hours=1)
    incomplete_ts = current_hour

    coldkey = "5" + ("A" * 47)
    fake_rows = FakeQueryResult(
        named_results=[
            {
                "timestamp": completed_ts.replace(tzinfo=None),
                "netuid": -1,
                "coldkey": coldkey,
                "stake": 1.0,
                "value_tao": 1.0,
                "value_usd": 300.0,
            },
            {
                "timestamp": incomplete_ts.replace(tzinfo=None),
                "netuid": -1,
                "coldkey": coldkey,
                "stake": 2.0,
                "value_tao": 2.0,
                "value_usd": 600.0,
            },
        ]
    )
    test_app = test_app_factory([fake_rows])

    response = test_app.get(
        "/api/beta/portfolio/historical-stake",
        params={
            "coldkey": coldkey,
            "start": (current_hour - timedelta(hours=2))
            .isoformat()
            .replace("+00:00", "Z"),
            "end": (current_hour + timedelta(hours=1))
            .isoformat()
            .replace("+00:00", "Z"),
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert len(payload) == 2

    by_value = {row["value_tao"]: row["completed"] for row in payload}
    assert by_value[1.0] is True
    assert by_value[2.0] is False
