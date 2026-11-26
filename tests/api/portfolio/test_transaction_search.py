from fastapi.testclient import TestClient

from api.main import app, get_clickhouse_client
from tests.conftest import DummyClickHouseClient, FakeQueryResult

ALICE = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
BOB = "5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty"

COMPOSED_EXTRINSIC_ID = (
    "startsWith(toString(bi.block_number) || '-' || "
    "lpad(toString(se.extrinsic_id), 2, '0'), %(search)s)"
)
HASH_PREFIX = "positionCaseInsensitive(extrinsichash, %(search)s) = 1"
HASH_PREFIX_WITH_0X = (
    "positionCaseInsensitive(extrinsichash, concat('0x', %(search)s)) = 1"
)


class RecordingClickHouseClient(DummyClickHouseClient):
    def __init__(self, responses: list):
        super().__init__(responses)
        self.queries: list[tuple[str, dict | None]] = []

    async def query(self, sql, parameters=None):
        self.queries.append((sql, parameters))
        return await super().query(sql, parameters)


def empty_paginated_responses():
    return [
        FakeQueryResult(result_rows=[(0,)]),
        FakeQueryResult(named_results=[]),
    ]


def _get(client: RecordingClickHouseClient, path: str, params: dict):
    def override_clickhouse():
        return client

    app.dependency_overrides[get_clickhouse_client] = override_clickhouse
    try:
        return TestClient(app).get(path, params=params)
    finally:
        app.dependency_overrides.clear()


def _range_params(**extra):
    return {
        "start": "2026-01-01T00:00:00Z",
        "end": "2026-09-01T00:00:00Z",
        **extra,
    }


def test_transfers_search_uses_prefix_match():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/portfolio/transfers",
        _range_params(coldkey=ALICE, search="5FHneW"),
    )

    assert response.status_code == 200
    assert response.json()["total"] == 0
    sql, params = client.queries[0]
    assert "positionCaseInsensitive(coldkey, %(search)s) = 1" in sql
    assert "positionCaseInsensitive(target_coldkey, %(search)s) = 1" in sql
    assert params["search"] == "5FHneW"
    assert params["coldkey"] == ALICE


def test_transfers_search_uses_prefix_match_for_full_address():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/portfolio/transfers",
        _range_params(coldkey=ALICE, search=BOB),
    )

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert "positionCaseInsensitive(coldkey, %(search)s) = 1" in sql
    assert "positionCaseInsensitive(target_coldkey, %(search)s) = 1" in sql
    assert "coldkey = %(search)s" not in sql
    assert params["search"] == BOB


def test_transfers_without_search_hides_subnet_accounts():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/portfolio/transfers",
        _range_params(coldkey=ALICE),
    )

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert (
        "NOT (startsWith(coldkey, %(subnet_account_prefix)s) OR startsWith(target_coldkey, %(subnet_account_prefix)s))"
        in sql
    )
    assert params["subnet_account_prefix"]
    assert "positionCaseInsensitive" not in sql
    assert "search" not in params


def test_transfers_include_subnet_accounts_skips_exclusion():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/portfolio/transfers",
        _range_params(coldkey=ALICE, include_subnet_accounts="true"),
    )

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert "subnet_account_prefix" not in sql
    assert "subnet_account_prefix" not in params


def test_external_stake_transfers_hide_subnet_accounts_by_default():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/portfolio/stake-transfers/external",
        _range_params(coldkey=ALICE),
    )

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert (
        "NOT (startsWith(coldkey, %(subnet_account_prefix)s) OR startsWith(target_coldkey, %(subnet_account_prefix)s))"
        in sql
    )
    assert params["subnet_account_prefix"]


def test_trades_search_matches_hotkey_name_and_composed_extrinsic_id():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/portfolio/transactions",
        _range_params(coldkey=ALICE, search="6912345-03"),
    )

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert "positionCaseInsensitive(se.hotkey, %(search)s) = 1" in sql
    assert "positionCaseInsensitive(ifNull(vi.name, ''), %(search)s) > 0" in sql
    assert COMPOSED_EXTRINSIC_ID in sql
    assert "position(toString(bi.block_number)" not in sql
    assert "position(lpad(toString(se.extrinsic_id)" not in sql
    assert params["search"] == "6912345-03"


def test_trades_without_search_does_not_add_search_filter():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/portfolio/transactions",
        _range_params(coldkey=ALICE),
    )

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert COMPOSED_EXTRINSIC_ID not in sql
    assert "positionCaseInsensitive(se.hotkey" not in sql
    assert "search" not in params


def test_extrinsics_search_matches_module_function_and_hash_with_or_without_0x():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/address/extrinsics",
        _range_params(address=ALICE, search="8690b4"),
    )

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert "positionCaseInsensitive(callmodule, %(search)s) > 0" in sql
    assert "positionCaseInsensitive(callfunction, %(search)s) > 0" in sql
    assert HASH_PREFIX in sql
    assert HASH_PREFIX_WITH_0X in sql
    assert "startsWith(toString(blocknumber)" not in sql
    assert "position(toString(blocknumber)" not in sql
    assert params["search"] == "8690b4"


def test_extrinsics_search_uses_block_prefix_only_for_digits():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/address/extrinsics",
        _range_params(address=ALICE, search="6912345"),
    )

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert "startsWith(toString(blocknumber), %(search)s)" in sql
    assert "position(toString(blocknumber)" not in sql
    assert params["search"] == "6912345"


def test_extrinsics_without_search_does_not_add_search_filter():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/address/extrinsics",
        _range_params(address=ALICE),
    )

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert "positionCaseInsensitive(callmodule" not in sql
    assert HASH_PREFIX not in sql
    assert "search" not in params


def test_trades_join_one_block_and_identity_row_per_event():
    # block_info and validator_identity are ReplacingMergeTree; unmerged
    # duplicates must not multiply the trade rows (issue #1447).
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        "/api/beta/portfolio/transactions",
        _range_params(coldkey=ALICE),
    )

    assert response.status_code == 200
    for sql, _ in client.queries:
        assert "LEFT ANY JOIN default.block_info bi" in sql
        assert "LEFT ANY JOIN raw.validator_identity AS vi FINAL" in sql
        assert " LEFT JOIN " not in sql
