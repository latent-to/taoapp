from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from api.main import app, get_clickhouse_client
from api.routers.analytics.subnets.social import x_post_url
from tests.conftest import DummyClickHouseClient, FakeQueryResult

BASE = "/api/v1/analytics/subnets/social"


class RecordingClickHouseClient(DummyClickHouseClient):
    def __init__(self, responses: list):
        super().__init__(responses)
        self.queries: list[tuple[str, dict | None]] = []

    async def query(self, sql, parameters=None):
        self.queries.append((sql, parameters))
        return await super().query(sql, parameters)


def _get(client, path: str, params: dict | None = None):
    app.dependency_overrides[get_clickhouse_client] = lambda: client
    try:
        return TestClient(app).get(f"{BASE}{path}", params=params or {})
    finally:
        app.dependency_overrides.clear()


def _digest_row(**overrides):
    return {
        "netuid": 15,
        "day": date(2026, 9, 30),
        "server_id": "799672011265015819",
        "channel_id": "1466080859164643389",
        "status": "ok",
        "headline": "Race 11 moved to Oct 2",
        "points": [{"text": "Submissions paused", "sources": ["111", "222"]}],
        "total_messages": 270,
        "unique_authors": 75,
        **overrides,
    }


def test_digests_build_source_urls_and_filter_by_calendar_days():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[_digest_row()])])
    response = _get(client, "/15/digests", {"start": "2026-09-20", "end": "2026-09-30"})

    assert response.status_code == 200
    assert response.json() == [
        {
            "netuid": 15,
            "day": "2026-09-30",
            "status": "ok",
            "headline": "Race 11 moved to Oct 2",
            "points": [
                {
                    "text": "Submissions paused",
                    "sources": [
                        {
                            "message_id": "111",
                            "url": "https://discord.com/channels/799672011265015819/1466080859164643389/111",
                        },
                        {
                            "message_id": "222",
                            "url": "https://discord.com/channels/799672011265015819/1466080859164643389/222",
                        },
                    ],
                }
            ],
            "total_messages": 270,
            "unique_authors": 75,
        }
    ]
    sql, params = client.queries[0]
    assert "FROM social.discord_digests FINAL" in sql
    assert "day >= %(start)s AND day <= %(end)s" in sql
    assert params == {
        "netuid": 15,
        "start": date(2026, 9, 20),
        "end": date(2026, 9, 30),
    }


def test_digest_points_read_as_tuples_are_served_the_same():
    row = _digest_row(points=[("Submissions paused", ["111"])])
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[row])])
    point = _get(client, "/15/digests").json()[0]["points"][0]
    assert point == {
        "text": "Submissions paused",
        "sources": [
            {
                "message_id": "111",
                "url": "https://discord.com/channels/799672011265015819/1466080859164643389/111",
            }
        ],
    }


def test_digests_return_quiet_days():
    client = RecordingClickHouseClient(
        [
            FakeQueryResult(
                named_results=[_digest_row(status="quiet", headline="", points=[])]
            )
        ]
    )
    body = _get(client, "/15/digests").json()
    assert body[0]["status"] == "quiet" and body[0]["points"] == []


def test_default_window_is_today_and_the_14_days_before():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[])])
    assert _get(client, "/15/digests").status_code == 200
    today = datetime.now(timezone.utc).date()
    assert client.queries[0][1]["start"] == today - timedelta(days=14)
    assert client.queries[0][1]["end"] == today


def test_only_end_takes_the_fourteen_days_before_it():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[])])
    _get(client, "/15/posts", {"end": "2026-09-30T18:00:00Z"})
    assert client.queries[0][1]["start"] == date(2026, 9, 16)
    assert client.queries[0][1]["end"] == date(2026, 9, 30)


def test_a_time_picks_the_utc_day():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[])])
    _get(
        client,
        "/15/digests",
        {"start": "2026-09-20T23:30:00-03:00", "end": "2026-09-30"},
    )
    assert client.queries[0][1]["start"] == date(2026, 9, 21)


def test_only_start_runs_until_now():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[])])
    _get(client, "/15/digests", {"start": "2026-09-01"})
    assert client.queries[0][1]["end"] == datetime.now(timezone.utc).date()


def test_start_after_end_is_rejected():
    response = _get(
        RecordingClickHouseClient([]),
        "/15/digests",
        {"start": "2026-09-30", "end": "2026-09-01"},
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "start must be before end"


def test_a_range_of_more_than_366_days_keeps_its_last_366():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[])])
    response = _get(client, "/15/posts", {"start": "2020-01-01", "end": "2026-09-30"})
    assert response.status_code == 200
    start, end = client.queries[0][1]["start"], client.queries[0][1]["end"]
    assert (start, end) == (date(2025, 9, 30), date(2026, 9, 30))
    assert (end - start).days + 1 == 366


def test_netuid_out_of_range_is_a_validation_error():
    assert _get(RecordingClickHouseClient([]), "/70000/digests").status_code == 422


def _post_row(**overrides):
    return {
        "post_id": "2104794483745587425",
        "username": "oroagents",
        "display_name": "ORO",
        "profile_image_url": "https://pbs.twimg.com/profile_images/1/p.jpg",
        "text": "Commerce is going to prove to be big",
        "created_at": datetime(2026, 9, 29, 4, 44, 44),
        **overrides,
    }


def test_posts_build_the_url_on_the_server():
    client = RecordingClickHouseClient([FakeQueryResult(named_results=[_post_row()])])
    response = _get(
        client,
        "/15/posts",
        {"start": "2026-09-01T00:00:00Z", "end": "2026-10-01T00:00:00Z"},
    )

    assert response.status_code == 200
    assert response.json() == [
        {
            "post_id": "2104794483745587425",
            "username": "oroagents",
            "display_name": "ORO",
            "text": "Commerce is going to prove to be big",
            "created_at": "2026-09-29T04:44:44Z",
            "url": "https://x.com/oroagents/status/2104794483745587425",
            "profile_image_url": "https://pbs.twimg.com/profile_images/1/p.jpg",
        }
    ]
    sql, params = client.queries[0]
    assert "FROM social.x_posts FINAL" in sql
    assert "toDate(created_at) >= %(start)s AND toDate(created_at) <= %(end)s" in sql
    assert "ORDER BY created_at DESC, post_id DESC" in sql
    # The same inclusive UTC days as digests, whatever the time of day given.
    assert params == {
        "netuid": 15,
        "start": date(2026, 9, 1),
        "end": date(2026, 10, 1),
        "limit": 50,
    }


@pytest.mark.parametrize(
    "username, post_id",
    [
        ("oro\n", "1"),
        ("оро", "1"),
        ("oro", "12²"),
        ("evil.com/x?", "1"),
        ("a" * 16, "1"),
    ],
)
def test_x_post_url_needs_an_exact_ascii_handle_and_id(username, post_id):
    assert x_post_url(username, post_id) == ""


def test_x_post_url_for_a_real_post():
    assert x_post_url("oro_1", "42") == "https://x.com/oro_1/status/42"


def test_untrusted_post_parts_never_become_links():
    client = RecordingClickHouseClient(
        [
            FakeQueryResult(
                named_results=[
                    _post_row(
                        username="evil.com/x?",
                        profile_image_url="https://evil.com/a.png",
                    )
                ]
            )
        ]
    )
    body = _get(client, "/15/posts").json()
    assert body[0]["url"] == "" and body[0]["profile_image_url"] == ""


@pytest.mark.parametrize("limit", [0, 101])
def test_posts_limit_is_bounded(limit):
    response = _get(RecordingClickHouseClient([]), "/15/posts", {"limit": limit})
    assert response.status_code == 422


def test_summary_takes_each_subnets_latest_ok_digest():
    client = RecordingClickHouseClient(
        [
            FakeQueryResult(
                named_results=[
                    {
                        "netuid": 15,
                        "day": date(2026, 9, 30),
                        "headline": "Race 11 moved",
                        "total_messages": 270,
                        "unique_authors": 75,
                    }
                ]
            )
        ]
    )
    response = _get(client, "/summary")

    assert response.status_code == 200
    assert response.json() == [
        {
            "netuid": 15,
            "day": "2026-09-30",
            "headline": "Race 11 moved",
            "total_messages": 270,
            "unique_authors": 75,
        }
    ]
    sql = client.queries[0][0]
    assert "WHERE status = 'ok'" in sql and "LIMIT 1 BY netuid" in sql


def test_beta_routes_still_serve_the_archive():
    row = {
        "analysis_id": "a1",
        "netuid": 15,
        "server_id": "799672011265015819",
        "channel_id": "c1",
        "analysis_timestamp": datetime(2026, 9, 30, 0, 7),
        "block_number": 1,
        "messages_analyzed": 3,
        "analysis_json": {"executive_summary": "old"},
        "unique_authors": 2,
        "total_messages": 3,
        "x_tweets": [],
    }
    client = RecordingClickHouseClient(
        [FakeQueryResult(named_results=[row], result_rows=[tuple(row.values())])]
    )
    app.dependency_overrides[get_clickhouse_client] = lambda: client
    try:
        response = TestClient(app).get("/api/beta/analytics/subnets/social/15")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    assert response.json()[0]["analysis_json"] == {"executive_summary": "old"}
    assert "FROM social.ai_analysis_results" in client.queries[0][0]
