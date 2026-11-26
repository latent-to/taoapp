"""
Discord channel scraper for TAO.app social analytics.

Every failure raises: a non-200 response, a network error, a channel the bot
cannot read. Only a fully paged range counts as a result, so an outage can
never be mistaken for a quiet day.
"""

import asyncio
import os
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Dict, List, Optional

import aiohttp

from etl.python.utils.utils import logger
from etl.python.social_analytics.subnet_discord_mapping import discord_auth_headers

API_BASE = "https://discord.com/api/v10"
DISCORD_EPOCH_MS = 1420070400000

# Ordinary messages and replies; joins, pins, thread notices and command
# echoes are not community discussion.
MESSAGE_TYPES = {0, 19}

# channel id -> username of an announcement relay that repeats other channels.
EXCLUDED_AUTHOR_BY_CHANNEL = {
    "1368959417936252998": "mogmachine",
    "1364251338707570698": "mogmachine",
}

# Attempts per request; rate limits, 5xx and network errors are retried.
MAX_ATTEMPTS = 5


class DiscordScrapeError(RuntimeError):
    """The channel could not be read completely."""


@dataclass
class DiscordMessage:
    message_id: str
    author_id: str
    author_name: str
    author_is_bot: bool
    content: str
    timestamp: datetime
    reply_to_id: Optional[str]
    mention_names: Dict[str, str] = field(default_factory=dict)


def snowflake_for(moment: datetime) -> int:
    """The smallest Discord id created at or after moment."""
    ms = int(moment.timestamp() * 1000)
    return max(ms - DISCORD_EPOCH_MS, 0) << 22


def _parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _user_name(user: Dict[str, Any]) -> str:
    return user.get("global_name") or user.get("username") or ""


def _is_hidden(msg: Dict[str, Any]) -> bool:
    """What Discord sends without the Message Content intent: every content field empty.

    A person cannot post such a message, so many of them mean the bot lost the
    intent (messages that mention the bot keep their content even then).
    """
    return not (
        (msg.get("content") or "").strip()
        or msg.get("embeds")
        or msg.get("attachments")
        or msg.get("components")
        or msg.get("poll")
        or msg.get("sticker_items")
        or msg.get("message_snapshots")
    )


def _message_text(msg: Dict[str, Any]) -> str:
    """The readable text of a message: its content, else what its embeds, poll or
    forwarded message say, else a marker for a bare attachment."""
    content = (msg.get("content") or "").strip()
    if content:
        return content
    parts = []
    for embed in msg.get("embeds") or []:
        parts.extend(
            text
            for text in (
                (embed.get("title") or "").strip(),
                (embed.get("description") or "").strip(),
            )
            if text
        )
    question = (
        ((msg.get("poll") or {}).get("question") or {}).get("text") or ""
    ).strip()
    if question:
        parts.append(f"Poll: {question}")
    for snapshot in msg.get("message_snapshots") or []:
        forwarded = ((snapshot.get("message") or {}).get("content") or "").strip()
        if forwarded:
            parts.append(f"Forwarded: {forwarded}")
    if parts:
        return "\n".join(parts)
    return "[attachment]" if msg.get("attachments") else ""


def parse_message(msg: Dict[str, Any], channel_id: str) -> Optional[DiscordMessage]:
    """A message worth summarizing, or None for system notices and noise."""
    if msg.get("type") not in MESSAGE_TYPES:
        return None
    author = msg.get("author") or {}
    excluded = EXCLUDED_AUTHOR_BY_CHANNEL.get(channel_id)
    if excluded and excluded == author.get("username"):
        return None

    content = _message_text(msg)
    if not content:
        return None

    reference = msg.get("message_reference") or {}
    return DiscordMessage(
        message_id=msg["id"],
        author_id=author.get("id", ""),
        author_name=_user_name(author) or "someone",
        author_is_bot=bool(author.get("bot", False)),
        content=content,
        timestamp=_parse_time(msg["timestamp"]),
        reply_to_id=reference.get("message_id") if msg.get("type") == 19 else None,
        mention_names={
            user["id"]: _user_name(user)
            for user in msg.get("mentions") or []
            if user.get("id") and _user_name(user)
        },
    )


class DiscordChannelScraper:
    def __init__(self, token: Optional[str] = None):
        token = token or os.getenv("DISCORD_TOKEN")
        if not token:
            raise ValueError("DISCORD_TOKEN is not set")
        self.headers = discord_auth_headers(token)
        self.request_delay = 0.5

    async def _get(
        self,
        session: aiohttp.ClientSession,
        path: str,
        params: Optional[Dict[str, Any]] = None,
    ) -> Any:
        failure = ""
        for attempt in range(MAX_ATTEMPTS):
            await asyncio.sleep(self.request_delay)
            try:
                async with session.get(
                    f"{API_BASE}{path}", headers=self.headers, params=params
                ) as response:
                    if response.status == 200:
                        return await response.json()
                    if response.status == 429:
                        retry_after = (await response.json()).get("retry_after", 1)
                        logger.warning(f"Discord rate limited, waiting {retry_after}s")
                        await asyncio.sleep(float(retry_after))
                        failure = "kept rate limiting"
                        continue
                    if response.status < 500:
                        raise DiscordScrapeError(
                            f"Discord API {response.status} for {path}"
                        )
                    failure = f"API {response.status}"
            except (aiohttp.ClientError, asyncio.TimeoutError) as e:
                # The error type only: the request object carries the token.
                failure = f"request failed: {type(e).__name__}"
            # 5xx and network errors are usually brief. No wait after the last attempt.
            if attempt < MAX_ATTEMPTS - 1:
                await asyncio.sleep(2**attempt)
        raise DiscordScrapeError(f"Discord {failure} for {path}")

    async def scrape_range(
        self, channel_id: str, start: datetime, end: datetime
    ) -> List[DiscordMessage]:
        """All messages in [start, end), oldest first.

        Discord answers some failures with an empty but successful response, and
        each is reported as an error so it can never be stored as a quiet day:
        - without READ_MESSAGE_HISTORY the message list is empty;
        - without the Message Content intent messages come back empty.
        """
        async with aiohttp.ClientSession() as session:
            channel = await self._get(session, f"/channels/{channel_id}")
            last_message_id = channel.get("last_message_id")
            # No message since start (or ever): nothing to read, whatever the access.
            if not last_message_id or int(last_message_id) < snowflake_for(start):
                return []
            latest = await self._get(
                session, f"/channels/{channel_id}/messages", {"limit": 1}
            )
            if not latest:
                raise DiscordScrapeError(
                    f"Channel {channel_id} has messages the bot cannot read"
                )

            collected: List[DiscordMessage] = []
            discussion = 0
            hidden = 0
            before = str(snowflake_for(end))
            reached_start = False
            while not reached_start:
                page = await self._get(
                    session,
                    f"/channels/{channel_id}/messages",
                    {"limit": 100, "before": before},
                )
                if not page:
                    break
                for raw in page:
                    moment = _parse_time(raw["timestamp"])
                    if moment < start:
                        reached_start = True
                        break
                    if moment >= end:
                        continue
                    if raw.get("type") in MESSAGE_TYPES:
                        discussion += 1
                        hidden += _is_hidden(raw)
                    message = parse_message(raw, channel_id)
                    if message:
                        collected.append(message)
                before = page[-1]["id"]

        # Most messages empty: the intent is gone and the few readable ones (those
        # mentioning the bot) would make an incomplete digest look complete.
        if hidden * 2 > discussion:
            raise DiscordScrapeError(
                f"Channel {channel_id}: {hidden} of {discussion} messages have no content, "
                "check the bot's Message Content intent"
            )

        collected.sort(key=lambda m: m.timestamp)
        logger.info(
            f"Discord channel {channel_id}: {len(collected)} messages "
            f"from {start.isoformat()} to {end.isoformat()}"
        )
        return collected
