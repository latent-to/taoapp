import sys
from datetime import datetime, timezone
from pathlib import Path

# The MCP server imports its config as a top-level module.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "mcps" / "mcp_servers"))

import api_client  # noqa: E402
from api_client import TaoAppClient  # noqa: E402


def test_get_social_returns_digests_and_posts_for_the_same_window(monkeypatch):
    calls = []

    def fake_request(self, endpoint, params=None):
        calls.append((endpoint, params))
        return [{"endpoint": endpoint}]

    monkeypatch.setattr(TaoAppClient, "make_request", fake_request)

    class FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 10, 1, 23, 59, 59, tzinfo=timezone.utc)

    monkeypatch.setattr(api_client, "datetime", FrozenDatetime)

    result = TaoAppClient().get_social(15)

    assert result == {
        "digests": [{"endpoint": "/api/v1/analytics/subnets/social/15/digests"}],
        "posts": [{"endpoint": "/api/v1/analytics/subnets/social/15/posts"}],
    }
    days = {"start": "2026-09-17", "end": "2026-10-01"}
    assert [params for _, params in calls] == [days, days]
