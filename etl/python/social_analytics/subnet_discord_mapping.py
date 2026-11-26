"""Subnet Discord Channel Mapping.

Fetches netuid -> channel_id mappings directly from Discord API on-demand.
"""

import asyncio
import aiohttp
import os
from typing import Dict, NamedTuple, Optional

from etl.python.utils.utils import logger

BITTENSOR_GUILD_ID = "799672011265015819"
SUBNET_CAP = 128


class SubnetChannels(NamedTuple):
    """netuid -> channel_id, plus channel_id -> name for every text channel."""

    mapping: Dict[int, str]
    names: Dict[str, str]


# Module-level cache
_cached_channels: Optional[SubnetChannels] = None

USER_AGENT = "DiscordBot (https://tao.app, 1.0)"


def discord_auth_headers(token: str) -> Dict[str, str]:
    """Build Discord API headers for a bot token.

    Accepts a raw token or one already prefixed with "Bot ".
    """
    token = token.strip()
    if not token.startswith("Bot "):
        token = f"Bot {token}"
    return {
        "Authorization": token,
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
    }


def _extract_subnet_number(channel_name: str) -> Optional[int]:
    """
    Extract netuid from channel name (split on U+30FB katakana middle dot).

    Current nomenclature: <netuid>・<name>・<greek letter>
    Example: '013 ・ daτaverse ・ ν' -> 13

    Legacy (pre-rename): <emoji>・<name>・<netuid>
    Example: 'ר・nepher・49' -> 49
    """
    parts = [p.strip() for p in channel_name.split("・")]
    if len(parts) < 3:
        return None

    # New format: zero-padded netuid in the first segment
    if parts[0].isdigit():
        return int(parts[0])

    # Legacy: numeric netuid in the last segment
    if parts[-1].isdigit():
        return int(parts[-1])

    return None


async def fetch_subnet_channels(
    max_retries: int = 3, retry_delay: float = 4.0
) -> SubnetChannels:
    """
    Fetch subnet channel mapping from Discord API with retry logic.

    Args:
        max_retries: Maximum retry attempts for transient errors
        retry_delay: Base delay between retries (exponential backoff)

    Returns:
        SubnetChannels: netuid -> channel_id and channel_id -> name

    Raises:
        ValueError: If DISCORD_TOKEN is not set
        RuntimeError: If all retries exhausted and no cached mapping available
    """
    global _cached_channels

    token = os.getenv("DISCORD_TOKEN")
    if not token:
        raise ValueError("DISCORD_TOKEN not set")

    headers = discord_auth_headers(token)

    url = f"https://discord.com/api/v10/guilds/{BITTENSOR_GUILD_ID}/channels"

    logger.info(f"Fetching channels from Bittensor guild {BITTENSOR_GUILD_ID}...")

    last_error = None
    for attempt in range(max_retries):
        try:
            async with aiohttp.ClientSession() as session:
                async with session.get(url, headers=headers) as response:
                    if response.status == 429:
                        retry_after = (await response.json()).get("retry_after", 1)
                        logger.warning(
                            f"Discord rate limited, waiting {retry_after}s..."
                        )
                        await asyncio.sleep(retry_after)
                        continue

                    if response.status >= 500:
                        # Server error - retry with backoff
                        delay = retry_delay * (2**attempt)
                        logger.warning(
                            f"Discord server error {response.status}, "
                            f"retry {attempt + 1}/{max_retries} in {delay}s..."
                        )
                        await asyncio.sleep(delay)
                        continue

                    if response.status != 200:
                        raise RuntimeError(f"Discord API error: {response.status}")

                    channels = await response.json()
                    break

        except aiohttp.ClientError as e:
            # Network errors - retry with backoff
            delay = retry_delay * (2**attempt)
            logger.warning(
                f"Discord request failed: {e}, "
                f"retry {attempt + 1}/{max_retries} in {delay}s..."
            )
            last_error = e
            await asyncio.sleep(delay)
            continue
    else:
        # All retries exhausted
        if _cached_channels:
            logger.warning(
                f"Discord API unavailable after {max_retries} retries, "
                f"using cached mapping ({len(_cached_channels.mapping)} channels)"
            )
            return _cached_channels
        raise ConnectionError(
            f"Discord API unavailable after {max_retries} retries: {last_error}"
        )

    logger.info(f"Found {len(channels)} total channels in guild")

    mapping = {}
    names = {}
    for channel in channels:
        if channel.get("type") != 0:  # Text channels only
            continue

        name = channel.get("name", "")
        channel_id = channel.get("id")
        if channel_id and name:
            names[channel_id] = name

        if "unclaimed" in name.lower():
            continue

        netuid = _extract_subnet_number(name)
        if netuid and netuid <= SUBNET_CAP:
            mapping[netuid] = channel_id

    logger.info(
        f"Mapped {len(mapping)} subnet channels (excluding subnets > {SUBNET_CAP})"
    )

    _cached_channels = SubnetChannels(mapping, names)
    return _cached_channels


def get_active_subnets(mapping: Dict[int, str]) -> list[int]:
    """Get list of active subnet UIDs with Discord channels."""
    return list(mapping.keys())


def get_channel_id(mapping: Dict[int, str], netuid: int) -> str | None:
    """Get Discord channel ID for a subnet UID."""
    return mapping.get(netuid)


def get_subnet_count(mapping: Dict[int, str]) -> int:
    """Get total number of subnets with Discord channels."""
    return len(mapping)


async def main() -> None:
    """Display the mapping."""
    mapping = (await fetch_subnet_channels()).mapping

    print("🔗 Subnet Discord Channel Mapping")
    print("=" * 50)
    print(f"Total subnets with Discord channels: {get_subnet_count(mapping)}")
    print("=" * 50)

    for netuid in sorted(mapping.keys()):
        channel_id = mapping[netuid]
        print(f"Subnet {netuid:3d} -> {channel_id}")

    print("=" * 50)
    print(f"✅ Ready to scrape {get_subnet_count(mapping)} subnet channels!")


if __name__ == "__main__":
    asyncio.run(main())
