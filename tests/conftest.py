from collections import namedtuple
from typing import Optional, Generator, Union

import clickhouse_connect.driver.types
import pytest
from fastapi.testclient import TestClient
from api.cache import InMemoryCacheBackend, init_cache, reset_cache
from api.main import app, get_clickhouse_client

FakeQueryResult = namedtuple(
    "FakeQueryResult", ["named_results", "result_rows"], defaults=[None, None]
)


# use this fixture to initialize FastAPI Cache before tests to avoid exception
@pytest.fixture(scope="session", autouse=True)
def setup_cache():
    """Initialize FastAPI Cache before tests."""
    init_cache(InMemoryCacheBackend(), prefix="test-cache")


@pytest.fixture(autouse=True)
def reset_api_cache():
    """Cache keys are stable across clients, so tests reusing a URL must not
    see each other's cached responses."""
    reset_cache()
    yield


class DummyQueryResult:
    def __init__(self, result: FakeQueryResult):
        self._named_results = result.named_results
        self._result_rows = result.result_rows

    def named_results(self) -> Generator[dict, None, None]:
        for result in self._named_results:
            yield result

    @property
    def result_rows(self) -> clickhouse_connect.driver.types.Matrix:
        return self._result_rows


class DummyClickHouseClient:
    def __init__(self, responses: list):
        self.responses = responses
        self.index = 0

    async def query(
        self, sql, parameters: Optional[dict] = None
    ) -> Union[FakeQueryResult, dict]:
        # if dict is passed for return
        if isinstance(self.responses, dict):
            return self.responses

        # if list of TestQueryResult passed for return
        if self.index >= len(self.responses):
            raise IndexError(f"No more fake responses left for query: {sql}")
        result = DummyQueryResult(self.responses[self.index])
        self.index += 1
        return result


@pytest.fixture
def test_app_factory():
    """Creates fake FastApi app and apply result value/s."""

    def _create_test_app(fake_responses: list):
        def override_clickhouse():
            return DummyClickHouseClient(fake_responses)

        app.dependency_overrides[get_clickhouse_client] = override_clickhouse
        return TestClient(app)

    yield _create_test_app
    app.dependency_overrides.clear()
