import pytest

from tests.conftest import FakeQueryResult


def _max_age(response) -> int:
    return int(response.headers["Cache-Control"].removeprefix("max-age="))


# An empty single-block read means "not indexed yet", so it has to expire
# before the frontend's 12 s retry; wider reads keep the longer TTL.
EMPTY = FakeQueryResult(named_results=[], result_rows=[])
NO_MATCHES = FakeQueryResult(named_results=[{"total": 0}], result_rows=[(0,)])


@pytest.mark.parametrize(
    "url,response_rows,expected",
    [
        ("/api/beta/block/6000000/events/15", EMPTY, 5),
        ("/api/beta/block/6000000/1/events", EMPTY, 5),
        ("/api/beta/block/6000000/events", NO_MATCHES, 60),
    ],
)
def test_event_cache_ttl(test_app_factory, url, response_rows, expected):
    client = test_app_factory([response_rows])
    response = client.get(url)
    assert response.status_code == 200, response.text
    assert response.headers["X-FastAPI-Cache"] == "MISS"
    assert _max_age(response) == expected
