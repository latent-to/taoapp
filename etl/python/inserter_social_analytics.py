"""
Daily Discord digests and X posts for every subnet.

Fills in 2 tables:
- social.discord_digests: one row per subnet per UTC day
- social.x_posts: one row per post

Each run covers the last --days UTC days (default 2, so a day missed by one
run is filled by the next). Days that already have an 'ok' digest are skipped
unless --force. A failed scrape or summary writes nothing for that day.

    python -m etl.python.inserter_social_analytics [--days N] [--netuid N] [--force] [--dry-run]

Used local environment variables:
- DISCORD_TOKEN: Discord bot token
- GROQ_API_KEY: summary model
- TWITTER_API_KEY: X source (TwitterAPI.io)
"""

import argparse
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

import clickhouse_connect.driver
import uvloop

from etl.python.utils.utils import clickhouse_conn, logger
from etl.python.social_analytics.discord_data_evaluator import (
    Digest,
    DiscordDigestWriter,
)
from etl.python.social_analytics.discord_scraper import (
    DiscordChannelScraper,
    DiscordMessage,
)
from etl.python.social_analytics.subnet_discord_mapping import (
    BITTENSOR_GUILD_ID,
    SubnetChannels,
    fetch_subnet_channels,
)
from etl.python.social_analytics.subnet_x_mapping import SUBNET_MAPPING
from etl.python.social_analytics.x_api_scraper import create_x_api_scraper
from etl.python.social_analytics.x_posts import X_POST_COLUMNS, post_rows

DIGEST_COLUMNS = [
    "netuid",
    "day",
    "server_id",
    "channel_id",
    "status",
    "headline",
    "points",
    "total_messages",
    "unique_authors",
    "generated_at",
    "version",
]


@dataclass
class ReportEntry:
    """What one subnet, day or source ended with; the status drives logs and the exit code."""

    netuid: Optional[int]
    source: str  # "discord", "x", "mapping" or "setup"
    status: str  # "ok", "quiet", "error" or "skipped"
    detail: str = ""
    day: Optional[date] = None

    def __str__(self) -> str:
        where = f"SN{self.netuid}" if self.netuid is not None else "all subnets"
        when = f" {self.day}" if self.day else ""
        detail = f": {self.detail}" if self.detail else ""
        return f"{where}{when} {self.source} {self.status}{detail}"


def is_outage(report: Sequence[ReportEntry]) -> bool:
    """A source failed as a whole: the run must not look like a success.

    Quiet days are left out: a silent channel is read without the model, so it
    says nothing about whether the model or the bot still work.

    A day that an earlier run already summarized is not an outage: on a second
    run only the quiet channels and the channels that fail on every run are
    left, and their errors alone must not fail the job.
    """
    if any(e.source in ("mapping", "setup") and e.status == "error" for e in report):
        return True
    discord = [e for e in report if e.source == "discord"]
    failed = [e for e in discord if e.status == "error"]
    if failed and not any(e.status == "ok" for e in discord):
        summarized = {e.day for e in discord if e.status == "skipped"}
        if any(e.day not in summarized for e in failed):
            return True
    x = [e for e in report if e.source == "x"]
    return bool(x) and all(e.status == "error" for e in x)


def digest_version(status: str, generated_at: datetime) -> int:
    """'ok' always outranks 'quiet'; within a status the newer row wins."""
    return (int(status == "ok") << 62) | int(generated_at.timestamp() * 1000)


def days_to_cover(days: int, today: date) -> List[date]:
    """The last `days` complete UTC days, oldest first."""
    return [today - timedelta(days=n) for n in range(days, 0, -1)]


def day_start(day: date) -> datetime:
    return datetime.combine(day, time.min, tzinfo=timezone.utc)


def digest_row(
    netuid: int,
    day: date,
    channel_id: str,
    messages: Sequence[DiscordMessage],
    digest: Optional[Digest],
    generated_at: datetime,
) -> List[Any]:
    status = "ok" if digest else "quiet"
    return [
        netuid,
        day,
        BITTENSOR_GUILD_ID,
        channel_id,
        status,
        digest.headline if digest else "",
        [(p.text, p.sources) for p in digest.points] if digest else [],
        len(messages),
        len({m.author_id for m in messages if not m.author_is_bot}),
        generated_at,
        digest_version(status, generated_at),
    ]


class XScrapeError(RuntimeError):
    """No source could read the account: unlike an account with no posts."""


def x_handle(netuid: int) -> str:
    handle = SUBNET_MAPPING.get(netuid, "")
    return "" if handle in ("", "@") else handle


def scrape_x_tweets(netuid: int) -> List[Dict[str, Any]]:
    """Recent posts of the subnet's X account, from TwitterAPI.io.

    Raises XScrapeError when the account could not be read, so a revoked key or
    a rate-limited day is reported instead of looking like zero posts.
    """
    x_username = x_handle(netuid)

    twitter_scraper = create_x_api_scraper()
    if not twitter_scraper:
        raise XScrapeError("no X source configured (TWITTER_API_KEY not set)")
    tweets = twitter_scraper.get_user_tweets(x_username)
    if not tweets and twitter_scraper.last_search_failed:
        raise XScrapeError(f"TwitterAPI could not read @{x_username}")
    return tweets


async def ok_days(
    client: clickhouse_connect.driver.AsyncClient, since: date
) -> Set[Tuple[int, date]]:
    result = await client.query(
        "SELECT netuid, day FROM social.discord_digests FINAL "
        "WHERE status = 'ok' AND day >= %(since)s",
        parameters={"since": since},
    )
    return {(int(row[0]), row[1]) for row in result.result_rows}


async def verify_social_tables(client: clickhouse_connect.driver.AsyncClient):
    for table in ("social.discord_digests", "social.x_posts"):
        await client.query(f"SELECT 1 FROM {table} LIMIT 1")


async def digest_subnet(
    netuid: int,
    channel_id: str,
    days: List[date],
    channels: SubnetChannels,
    scraper: DiscordChannelScraper,
    writer: DiscordDigestWriter,
) -> Tuple[List[List[Any]], List[ReportEntry]]:
    """Rows for the days that could be read and summarized, and what each day ended with."""
    try:
        messages = await scraper.scrape_range(
            channel_id, day_start(days[0]), day_start(days[-1] + timedelta(days=1))
        )
    except Exception as e:
        return [], [
            ReportEntry(netuid, "discord", "error", f"{type(e).__name__}: {e}", day)
            for day in days
        ]

    by_day: Dict[date, List[DiscordMessage]] = defaultdict(list)
    for message in messages:
        by_day[message.timestamp.astimezone(timezone.utc).date()].append(message)

    rows, entries = [], []
    for day in days:
        day_messages = by_day.get(day, [])
        # One day's failure never costs the other days of the subnet.
        try:
            digest = (
                writer.write(day_messages, channels.names) if day_messages else None
            )
        except Exception as e:
            entries.append(
                ReportEntry(netuid, "discord", "error", f"{type(e).__name__}: {e}", day)
            )
            continue
        generated_at = datetime.now(timezone.utc)
        rows.append(
            digest_row(netuid, day, channel_id, day_messages, digest, generated_at)
        )
        entries.append(
            ReportEntry(
                netuid,
                "discord",
                "ok" if digest else "quiet",
                f"{len(day_messages)} messages"
                + (f", {digest.headline}" if digest else ""),
                day,
            )
        )
    return rows, entries


async def run(args: argparse.Namespace) -> List[ReportEntry]:
    report: List[ReportEntry] = []
    today = datetime.now(timezone.utc).date()
    days = days_to_cover(args.days, today)

    try:
        channels = await fetch_subnet_channels()
    except Exception as e:
        report.append(
            ReportEntry(
                None, "mapping", "error", f"{type(e).__name__}: {e}, X posts only"
            )
        )
        channels = SubnetChannels({}, {})

    discord_subnets = sorted(channels.mapping.items())
    # Only subnets with an X account: each entry in the report is a real attempt.
    x_subnets = sorted(netuid for netuid in SUBNET_MAPPING if x_handle(netuid))
    if args.netuid is not None:
        discord_subnets = [(n, c) for n, c in discord_subnets if n == args.netuid]
        x_subnets = [n for n in x_subnets if n == args.netuid]

    scraper = writer = None
    if discord_subnets:
        # Missing Discord or Groq credentials end the Discord part only; X still runs.
        try:
            scraper = DiscordChannelScraper()
            writer = DiscordDigestWriter()
        except Exception as e:
            report.append(
                ReportEntry(
                    None, "setup", "error", f"{type(e).__name__}: {e}, X posts only"
                )
            )
            discord_subnets = []

    async def write(client, table: str, rows: List[List[Any]], columns: List[str]):
        if rows and client is not None:
            await client.insert(table, rows, column_names=columns)

    async def process(client):
        skip = set()
        if client is not None and not args.force:
            skip = await ok_days(client, days[0])
            for day in days:
                done = sum(1 for _, ok_day in skip if ok_day == day)
                if done:
                    report.append(
                        ReportEntry(
                            None,
                            "discord",
                            "skipped",
                            f"{done} subnets already have a digest",
                            day,
                        )
                    )

        for netuid, channel_id in discord_subnets:
            todo = [day for day in days if (netuid, day) not in skip]
            if not todo:
                continue
            rows, entries = await digest_subnet(
                netuid, channel_id, todo, channels, scraper, writer
            )
            try:
                await write(client, "social.discord_digests", rows, DIGEST_COLUMNS)
            except Exception as e:
                # Nothing of this subnet was stored: report the written days as failed.
                failure = f"insert failed, {type(e).__name__}: {e}"
                entries = [
                    entry
                    if entry.status == "error"
                    else ReportEntry(netuid, "discord", "error", failure, entry.day)
                    for entry in entries
                ]
            report.extend(entries)

        fetched_at = datetime.now(timezone.utc)
        for netuid in x_subnets:
            try:
                rows = post_rows(netuid, scrape_x_tweets(netuid), fetched_at)
                await write(client, "social.x_posts", rows, X_POST_COLUMNS)
                report.append(ReportEntry(netuid, "x", "ok", f"{len(rows)} posts"))
            except Exception as e:
                report.append(
                    ReportEntry(netuid, "x", "error", f"{type(e).__name__}: {e}")
                )

    if args.dry_run:
        await process(None)
    else:
        async with clickhouse_conn() as client:
            await verify_social_tables(client)
            await process(client)
    return report


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("--days", type=int, default=2)
    parser.add_argument("--netuid", type=int)
    parser.add_argument("--force", action="store_true")
    parser.add_argument(
        "--dry-run", action="store_true", help="print, write nothing, no ClickHouse"
    )
    args = parser.parse_args(argv)
    if args.days < 1:
        parser.error("--days must be at least 1")
    return args


async def main(argv: Optional[Sequence[str]] = None):
    report = await run(parse_args(argv))
    errors = [entry for entry in report if entry.status == "error"]
    written = [entry for entry in report if entry.status in ("ok", "quiet")]
    for entry in report:
        (logger.error if entry.status == "error" else logger.info)(str(entry))
    logger.info(f"Social analytics done: {len(written)} written, {len(errors)} errors")
    if is_outage(report):
        # Nothing could be read: fail the job so the scheduler shows it.
        raise SystemExit(1)


if __name__ == "__main__":
    uvloop.run(main())
