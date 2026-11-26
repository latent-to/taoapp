import re
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from clickhouse_connect.driver import AsyncClient
from fastapi import APIRouter, HTTPException, Path, Depends, Query
from api.cache import cache

from api import logger
from api.database import get_clickhouse_client
from api.pydantic_models import (
    SocialAnalyticsResult,
    SocialAnalyticsSummary,
    SocialDigest,
    SocialSummaryItem,
    XPost,
)
from api.utils import normalize_datetime_to_utc

# /api/beta: the original contract, kept for existing API consumers. It reads
# social.ai_analysis_results, which is no longer written, so it serves the data
# frozen at the switch to /api/v1. To be removed once nothing calls it.
router = APIRouter()


@router.get(
    "/analytics/subnets/social/summary", response_model=list[SocialAnalyticsSummary]
)
@cache(expire=600)  # 10 minute cache
async def get_social_analytics_summary(
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """Get a summary of latest social analytics for all subnets."""
    try:
        query = """
            SELECT 
                netuid,
                argMax(unique_authors, analysis_timestamp) AS latest_unique_authors,
                argMax(total_messages, analysis_timestamp) AS latest_total_messages,
                max(analysis_timestamp) AS last_analysis_timestamp,
                countIf(analysis_timestamp >= now() - INTERVAL 24 HOUR) AS total_analyses_24h
            FROM social.ai_analysis_results
            GROUP BY netuid
            ORDER BY netuid ASC
        """

        result = await client.query(query)

        if not result.result_rows:
            return []

        summaries = []
        for row in result.named_results():
            summaries.append(SocialAnalyticsSummary(**row))

        return summaries

    except Exception as e:
        logger.exception("Error fetching social analytics summary", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/analytics/subnets/social/{netuid}", response_model=list[SocialAnalyticsResult]
)
@cache(expire=600)  # 10 minute cache
async def get_subnet_social_analytics(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Path(..., description="Subnet ID to get social analytics for"),
    start: Optional[datetime] = Query(
        None, description="Start of the data range (ISO format)"
    ),
    end: Optional[datetime] = Query(
        None, description="End of the data range (ISO format)"
    ),
):
    """Get social analytics for a specific subnet."""
    try:
        where_conditions = ["netuid = %(netuid)s"]
        parameters = {"netuid": netuid}

        if start:
            where_conditions.append("analysis_timestamp >= %(start)s")
            parameters["start"] = start

        if end:
            where_conditions.append("analysis_timestamp <= %(end)s")
            parameters["end"] = end

        query = f"""
            SELECT
                analysis_id,
                netuid,
                server_id,
                channel_id,
                analysis_timestamp,
                block_number,
                messages_analyzed,
                analysis_json,
                unique_authors,
                total_messages,
                x_tweets
            FROM social.ai_analysis_results
            WHERE {" AND ".join(where_conditions)}
            ORDER BY analysis_timestamp DESC
        """

        result = await client.query(query, parameters=parameters)

        if not result.result_rows:
            return []

        analytics_data = []
        for row in result.named_results():
            analytics_data.append(SocialAnalyticsResult(**row))

        return analytics_data

    except Exception as e:
        logger.exception(
            f"Error fetching social analytics for subnet {netuid}", exc_info=e
        )
        raise HTTPException(status_code=500, detail=str(e))


@router.get(
    "/analytics/subnets/social/{netuid}/latest", response_model=SocialAnalyticsResult
)
@cache(expire=600)  # 10 minute cache
async def get_subnet_latest_social_analytics(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Path(..., description="Subnet ID to get latest social analytics for"),
):
    """Get the latest social analytics result for a specific subnet."""
    try:
        query = """
            SELECT
                analysis_id,
                netuid,
                server_id,
                channel_id,
                analysis_timestamp,
                block_number,
                messages_analyzed,
                analysis_json,
                unique_authors,
                total_messages,
                x_tweets
            FROM social.ai_analysis_results
            WHERE netuid = %(netuid)s
            ORDER BY analysis_timestamp DESC
            LIMIT 1
        """

        result = await client.query(query, parameters={"netuid": netuid})

        if not result.result_rows:
            raise HTTPException(
                status_code=404, detail=f"No social analytics found for subnet {netuid}"
            )

        row = next(result.named_results())
        return SocialAnalyticsResult(**row)

    except HTTPException:
        raise
    except Exception as e:
        logger.exception(
            f"Error fetching latest social analytics for subnet {netuid}", exc_info=e
        )
        raise HTTPException(status_code=500, detail=str(e))


# /api/v1: daily Discord digests with message sources and X posts, each from
# its own table.
router_v1 = APIRouter()

DEFAULT_WINDOW = timedelta(days=14)
MAX_DAYS = 366

_X_USERNAME = re.compile(r"[A-Za-z0-9_]{1,15}")
_X_AVATAR_PREFIX = "https://pbs.twimg.com/"


def resolve_range(
    start: Optional[datetime], end: Optional[datetime]
) -> tuple[date, date]:
    """The UTC calendar days a request covers, both inclusive.

    Both endpoints read the same days, so a digest and the posts of a range
    always match. A time, if given, only picks the day after conversion to UTC.
    No range: the 14 days before today, and today. Only start: up to today.
    Only end: the 14 days before it, and that day. A range of more than 366 days
    keeps its last 366: the web shares one date picker across all charts.
    """
    start = normalize_datetime_to_utc(start)
    end = normalize_datetime_to_utc(end)
    end_day = end.date() if end else datetime.now(timezone.utc).date()
    start_day = start.date() if start else end_day - DEFAULT_WINDOW
    if start_day > end_day:
        raise HTTPException(status_code=400, detail="start must be before end")
    start_day = max(start_day, end_day - timedelta(days=MAX_DAYS - 1))
    return start_day, end_day


def _aware_utc(moment: datetime) -> datetime:
    """ClickHouse may hand back naive UTC; the API always answers with an offset."""
    if moment.tzinfo is None:
        return moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def _point_parts(point) -> tuple[str, list[str]]:
    """A point's text and source ids, whether the driver reads the named tuple
    as a dict (its default) or as a plain tuple."""
    if isinstance(point, dict):
        return point["text"], point["sources"]
    text, sources = point
    return text, sources


def discord_message_url(server_id: str, channel_id: str, message_id: str) -> str:
    return f"https://discord.com/channels/{server_id}/{channel_id}/{message_id}"


def x_post_url(username: str, post_id: str) -> str:
    """The post's address, only when both parts are well formed."""
    if _X_USERNAME.fullmatch(username) and post_id.isascii() and post_id.isdigit():
        return f"https://x.com/{username}/status/{post_id}"
    return ""


def x_avatar_url(url: str) -> str:
    return url if url.startswith(_X_AVATAR_PREFIX) else ""


@router_v1.get(
    "/analytics/subnets/social/summary", response_model=list[SocialSummaryItem]
)
@cache(expire=600)
async def get_social_digest_summary(
    client: AsyncClient = Depends(get_clickhouse_client),
):
    """Each subnet's latest 'ok' Discord digest, whatever its age."""
    try:
        result = await client.query(
            """
            SELECT netuid, day, headline, total_messages, unique_authors
            FROM social.discord_digests FINAL
            WHERE status = 'ok'
            ORDER BY netuid ASC, day DESC
            LIMIT 1 BY netuid
            """
        )
        return [SocialSummaryItem(**row) for row in result.named_results()]
    except Exception as e:
        logger.exception("Error fetching social digest summary", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))


@router_v1.get(
    "/analytics/subnets/social/{netuid}/digests", response_model=list[SocialDigest]
)
@cache(expire=600)
async def get_subnet_social_digests(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Path(..., ge=0, le=65535, description="Subnet ID"),
    start: Optional[datetime] = Query(
        None,
        description="First day of the range (UTC); defaults to 14 days before today",
    ),
    end: Optional[datetime] = Query(
        None, description="Last day of the range (UTC); defaults to today"
    ),
):
    """Daily Discord digests for the UTC days from start to end, newest first."""
    start, end = resolve_range(start, end)
    try:
        result = await client.query(
            """
            SELECT netuid, day, server_id, channel_id, status, headline, points,
                   total_messages, unique_authors
            FROM social.discord_digests FINAL
            WHERE netuid = %(netuid)s AND day >= %(start)s AND day <= %(end)s
            ORDER BY day DESC
            """,
            parameters={"netuid": netuid, "start": start, "end": end},
        )
        digests = []
        for row in result.named_results():
            digests.append(
                SocialDigest(
                    netuid=row["netuid"],
                    day=row["day"],
                    status=row["status"],
                    headline=row["headline"],
                    points=[
                        {
                            "text": text,
                            "sources": [
                                {
                                    "message_id": message_id,
                                    "url": discord_message_url(
                                        row["server_id"], row["channel_id"], message_id
                                    ),
                                }
                                for message_id in sources
                            ],
                        }
                        for text, sources in map(_point_parts, row["points"])
                    ],
                    total_messages=row["total_messages"],
                    unique_authors=row["unique_authors"],
                )
            )
        return digests
    except Exception as e:
        logger.exception(
            f"Error fetching social digests for subnet {netuid}", exc_info=e
        )
        raise HTTPException(status_code=500, detail=str(e))


@router_v1.get("/analytics/subnets/social/{netuid}/posts", response_model=list[XPost])
@cache(expire=600)
async def get_subnet_x_posts(
    client: AsyncClient = Depends(get_clickhouse_client),
    netuid: int = Path(..., ge=0, le=65535, description="Subnet ID"),
    start: Optional[datetime] = Query(
        None,
        description="First day of the range (UTC); defaults to 14 days before today",
    ),
    end: Optional[datetime] = Query(
        None, description="Last day of the range (UTC); defaults to today"
    ),
    limit: int = Query(50, ge=1, le=100, description="Maximum number of posts"),
):
    """Posts of the subnet's X account created on the UTC days from start to end, newest first."""
    start, end = resolve_range(start, end)
    try:
        result = await client.query(
            """
            SELECT post_id, username, display_name, profile_image_url, text, created_at
            FROM social.x_posts FINAL
            WHERE netuid = %(netuid)s
              AND toDate(created_at) >= %(start)s AND toDate(created_at) <= %(end)s
            ORDER BY created_at DESC, post_id DESC
            LIMIT %(limit)s
            """,
            parameters={"netuid": netuid, "start": start, "end": end, "limit": limit},
        )
        return [
            XPost(
                post_id=row["post_id"],
                username=row["username"],
                display_name=row["display_name"],
                text=row["text"],
                created_at=_aware_utc(row["created_at"]),
                url=x_post_url(row["username"], row["post_id"]),
                profile_image_url=x_avatar_url(row["profile_image_url"]),
            )
            for row in result.named_results()
        ]
    except Exception as e:
        logger.exception(f"Error fetching X posts for subnet {netuid}", exc_info=e)
        raise HTTPException(status_code=500, detail=str(e))
