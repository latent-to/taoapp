"""
Rows for social.x_posts from either X source (SN13 or TwitterAPI.io).

A post is identified by the numeric id in its status URL, which both sources
provide, so the same post fetched twice or from two sources is one row.
"""

import html
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

_STATUS_ID = re.compile(r"/status/(\d+)")

X_POST_COLUMNS = [
    "netuid",
    "post_id",
    "username",
    "display_name",
    "profile_image_url",
    "text",
    "created_at",
    "fetched_at",
]


def parse_post_time(value: str) -> Optional[datetime]:
    """ISO 8601 (SN13) or 'Tue Dec 10 07:00:30 +0000 2024' (TwitterAPI.io), in UTC."""
    if not value:
        return None
    for parse in (
        lambda v: datetime.fromisoformat(v.replace("Z", "+00:00")),
        lambda v: datetime.strptime(v, "%a %b %d %H:%M:%S %z %Y"),
    ):
        try:
            moment = parse(value)
        except ValueError:
            continue
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=timezone.utc)
        return moment.astimezone(timezone.utc)
    return None


def post_rows(
    netuid: int, tweets: List[Dict[str, Any]], fetched_at: datetime
) -> List[List[Any]]:
    """Insertable rows in X_POST_COLUMNS order; posts without an id or time are dropped."""
    rows: Dict[str, List[Any]] = {}
    for tweet in tweets:
        match = _STATUS_ID.search(tweet.get("url") or "")
        created_at = parse_post_time(tweet.get("datetime") or "")
        if not match or not created_at:
            continue
        post_id = match.group(1)
        rows[post_id] = [
            netuid,
            post_id,
            tweet.get("username") or "",
            tweet.get("display_name") or "",
            tweet.get("profile_image_url") or "",
            html.unescape(tweet.get("text") or ""),
            created_at,
            fetched_at,
        ]
    return list(rows.values())
