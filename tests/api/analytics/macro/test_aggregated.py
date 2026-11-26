import logging

import pytest

from api.utils import ALERT_LOG_MESSAGE
from tests.conftest import FakeQueryResult


@pytest.mark.asyncio
async def test_get_macro_analytics_aggregated(test_app_factory, caplog):
    """Test the macro analytics aggregated endpoint."""
    # Preps
    route = "/api/beta/analytics/macro/aggregated"
    response_result_rows = FakeQueryResult(result_rows=[(177,)])

    correct_named_result = {
        "timestamp": "2025-06-02T22:41:44.406Z",
        "sum_price": 0,
        "average_price": 0,
        "median_price": 0,
        "cumsum_tao_emission": 0,
        "sum_tao_in": 0,
        "pct_relative": 0,
        "total_trading_volume_tao": 0,
        "root_tao": 0,
        "sum_tao_in_pct": 0,
        "root_tao_pct": 0,
        "other_pct": 0,
    }
    wrong_named_result = {
        "timestamp": "2025-06-02T22:41:44.406Z",
        "sum_price": 0,
        "average_price": 0,
        "median_price": 0,
        "cumsum_tao_emission": 0,
        "sum_tao_in": 0,
        # wrong type of data
        "pct_relative": "0",
        "total_trading_volume_tao": 0,
        "root_tao": "null",
        "sum_tao_in_pct": 0,
        "root_tao_pct": 0,
        "other_pct": 0,
    }
    response_named_result = FakeQueryResult(
        named_results=[correct_named_result, wrong_named_result]
    )

    median_result = FakeQueryResult(
        named_results=[
            {
                "timestamp": "2025-06-02T22:41:44.406Z",
                "median_price": 0,
            }
        ]
    )
    test_app = test_app_factory(
        [response_result_rows, response_named_result, median_result]
    )

    logger = logging.getLogger("taoapp-api")
    logger.propagate = True
    # Call
    with caplog.at_level("ERROR", logger="taoapp-api"):
        response = test_app.get(route)

    # asserts
    assert response.status_code == 200
    assert response.json() == {
        "data": [
            {
                "timestamp": "2025-06-02T22:41:44.406000Z",
                "sum_price": 0.0,
                "average_price": 0.0,
                "median_price": 0.0,
                "cumsum_tao_emission": 0.0,
                "sum_tao_in": 0.0,
                "pct_relative": 0.0,
                "total_trading_volume_tao": 0.0,
                "root_tao": 0.0,
                "sum_tao_in_pct": 0.0,
                "root_tao_pct": 0.0,
                "other_pct": 0.0,
            }
        ],
        "total": 177,
        "page": 1,
        "page_size": 100,
        "next_page": 2,
    }

    assert ALERT_LOG_MESSAGE in caplog.text
    assert route in caplog.text
    assert str(wrong_named_result) in caplog.text


class _RaisingClient:
    def __init__(self, exc: Exception):
        self.exc = exc

    async def query(self, sql, parameters=None):
        raise self.exc


@pytest.mark.asyncio
async def test_median_prices_missing_table_returns_empty(caplog):
    from clickhouse_connect.driver.exceptions import DatabaseError

    from api.routers.analytics.macro.aggregated import _median_prices

    exc = DatabaseError(
        "Code: 60. DB::Exception: Unknown table serving.alpha_price_median. (UNKNOWN_TABLE)",
        code=60,
        name="UNKNOWN_TABLE",
    )
    with caplog.at_level(logging.WARNING):
        result = await _median_prices(_RaisingClient(exc), "INTERVAL 5 MINUTE", [], {})

    assert result == {}
    assert "serving.alpha_price_median missing" in caplog.text
    assert "Median alpha price unavailable" not in caplog.text


@pytest.mark.asyncio
async def test_median_prices_other_database_error_raises():
    from clickhouse_connect.driver.exceptions import DatabaseError

    from api.routers.analytics.macro.aggregated import _median_prices

    exc = DatabaseError("Timeout exceeded", code=159, name="TIMEOUT_EXCEEDED")
    with pytest.raises(DatabaseError):
        await _median_prices(_RaisingClient(exc), "INTERVAL 5 MINUTE", [], {})
