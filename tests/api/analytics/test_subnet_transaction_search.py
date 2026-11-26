from datetime import timedelta

from fastapi.testclient import TestClient

from api.main import app, get_clickhouse_client
from tests.conftest import DummyClickHouseClient, FakeQueryResult

HOTKEY = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"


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


def _get(client: RecordingClickHouseClient, params: dict):
    def override_clickhouse():
        return client

    app.dependency_overrides[get_clickhouse_client] = override_clickhouse
    try:
        return TestClient(app).get(
            "/api/beta/analytics/subnets/transactions", params=params
        )
    finally:
        app.dependency_overrides.clear()


def _range_params(netuid: int = 17, **extra):
    return {
        "netuid": netuid,
        "start": "2026-01-01T00:00:00Z",
        "end": "2026-09-01T00:00:00Z",
        **extra,
    }


def test_subnet_transactions_search_matches_coldkey_hotkey_and_name():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, _range_params(search=HOTKEY))

    assert response.status_code == 200
    assert response.json()["total"] == 0
    sql, params = client.queries[0]
    assert "positionCaseInsensitive(se.coldkey, %(search)s) = 1" in sql
    assert "positionCaseInsensitive(se.hotkey, %(search)s) = 1" in sql
    assert "positionCaseInsensitive(ifNull(vi.name, ''), %(search)s) > 0" in sql
    assert params["search"] == HOTKEY
    assert params["netuid"] == 17


def test_subnet_transactions_search_defaults_to_dtao_start_when_start_omitted():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(
        client,
        {"netuid": 19, "end": "2026-09-16T00:00:00Z", "search": HOTKEY},
    )

    assert response.status_code == 200
    _, params = client.queries[0]
    assert params["search"] == HOTKEY
    assert params["start"].year == 2025
    assert params["start"].month == 2
    assert params["start"].day == 13


def test_subnet_transactions_without_search_does_not_add_search_filter():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, _range_params(netuid=18))

    assert response.status_code == 200
    sql, params = client.queries[0]
    assert "positionCaseInsensitive(se.hotkey" not in sql
    assert "positionCaseInsensitive(se.coldkey" not in sql
    assert "search" not in params


def test_subnet_transactions_join_one_block_and_identity_row_per_event():
    # block_info and validator_identity are ReplacingMergeTree; unmerged
    # duplicates must not multiply the transaction rows (issue #1447).
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, _range_params())

    assert response.status_code == 200
    _count_sql, page_sql = (sql for sql, _ in client.queries)
    assert "LEFT ANY JOIN (" in page_sql
    assert "AS bi ON se.block_number = bi.block_number" in page_sql
    assert "LEFT ANY JOIN raw.validator_identity AS vi FINAL" in page_sql
    assert " LEFT JOIN " not in page_sql


def test_subnet_transactions_window_is_a_block_range_on_the_events_table():
    # The time window lives on block_info.timestamp. Without a block_number
    # bound the events table is read for the subnet's whole history and the whole
    # chain's block table is joined.
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, _range_params())

    assert response.status_code == 200
    count_sql, page_sql = (sql for sql, _ in client.queries)
    for sql in (count_sql, page_sql):
        assert "WHERE timestamp >= %(start)s) AS lo_block" in sql
        assert "WHERE timestamp <= %(end)s) AS hi_block" in sql
        assert "se.block_number >= lo_block" in sql
        assert "se.block_number <= hi_block" in sql
    # Only the window's blocks are joined, not the whole block table.
    assert "WHERE block_number >= lo_block AND block_number <= hi_block" in page_sql
    # The timestamp conditions stay for exact edges.
    assert "bi.timestamp >= %(start)s" in page_sql
    assert "bi.timestamp <= %(end)s" in page_sql


def test_subnet_transactions_without_end_has_no_upper_block_bound():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, {"netuid": 17})

    assert response.status_code == 200
    for sql, params in client.queries:
        assert "AS lo_block" in sql
        assert "hi_block" not in sql
        assert params["end"] - params["start"] == timedelta(days=2)


def test_subnet_transactions_count_without_search_does_not_join():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, _range_params())

    assert response.status_code == 200
    count_sql, _ = client.queries[0]
    assert "JOIN" not in count_sql
    assert "SELECT count()" in count_sql
    # Events whose block is missing from block_info never appear in the page, so
    # the total must not count them either.
    assert "se.block_number IN (" in count_sql
    assert "FROM default.block_info" in count_sql


def test_subnet_transactions_count_with_search_keeps_the_identity_join():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, _range_params(search=HOTKEY))

    assert response.status_code == 200
    count_sql, _ = client.queries[0]
    assert "LEFT ANY JOIN raw.validator_identity AS vi FINAL" in count_sql
    assert "positionCaseInsensitive(ifNull(vi.name, ''), %(search)s) > 0" in count_sql


def test_subnet_transactions_order_is_stable_across_pages():
    # Many events share a block, and so a timestamp: OFFSET pages need the
    # event's own position as a tiebreaker or rows can repeat or go missing.
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, _range_params(page=2, page_size=50))

    assert response.status_code == 200
    page_sql, _ = client.queries[1]
    # event_idx is -1 on rows from before it existed, so it can tie within an extrinsic.
    order_by = " ".join(page_sql[page_sql.index("ORDER BY") :].split())
    assert order_by.startswith(
        "ORDER BY timestamp DESC, se.block_number DESC, se.extrinsic_id DESC, "
        "se.event_idx DESC, se.event_id DESC, se.coldkey DESC, se.hotkey DESC"
    )
    assert "LIMIT 50 OFFSET 50" in page_sql


def test_subnet_transactions_coldkey_filter_applies_to_the_events_table():
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, _range_params(coldkey=HOTKEY))

    assert response.status_code == 200
    for sql, params in client.queries:
        assert "se.coldkey = %(coldkey)s" in sql
        assert params["coldkey"] == HOTKEY


def test_subnet_transactions_count_only_counts_blocks_inside_the_timestamps():
    # lo_block is 0 when start is later than the newest block. A count bounded by
    # block number alone would then total the subnet's whole history while the page,
    # which also filters on bi.timestamp, is empty and next_page keeps going.
    client = RecordingClickHouseClient(empty_paginated_responses())
    response = _get(client, {"netuid": 17, "start": "2999-01-01T00:00:00Z"})

    assert response.status_code == 200
    count_sql, _ = client.queries[0]
    in_subquery = count_sql[count_sql.index("se.block_number IN (") :]
    assert "block_number >= lo_block" in in_subquery
    assert "timestamp >= %(start)s" in in_subquery
    assert "timestamp <= %(end)s" in in_subquery
