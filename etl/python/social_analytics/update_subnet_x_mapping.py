#!/usr/bin/env python3
"""
Script to find Twitter/X handles for subnets by browsing their websites and GitHub repos.
Uses Groq's compound model via OpenAI-compatible API.

Usage:
    python -m etl.python.social_analytics.update_subnet_x_mapping        # Bottom 64 subnets by price
    python -m etl.python.social_analytics.update_subnet_x_mapping --all  # All 128 subnets
"""

import argparse
import asyncio
import json
import logging
import os
import time
from dataclasses import dataclass
from pathlib import Path

import clickhouse_connect
from openai import OpenAI

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

# Use OpenAI SDK with Groq's base URL (same pattern as natural_tao_assistant.py)
GROQ_API_KEY = os.environ.get("GROQ_API_KEY")
GROQ_BASE_URL = "https://api.groq.com/openai/v1"
GROQ_COMPOUND_MODEL = "compound-beta"

# Output to same directory as this script
SCRIPT_DIR = Path(__file__).parent
OUTPUT_FILE = SCRIPT_DIR / "subnet_x_mapping.json"


@dataclass
class SubnetInfo:
    netuid: int
    name: str
    website: str | None
    github: str | None


def create_groq_client() -> OpenAI:
    """Create OpenAI client configured for Groq API."""
    if not GROQ_API_KEY:
        raise ValueError("GROQ_API_KEY environment variable not set")
    return OpenAI(
        api_key=GROQ_API_KEY,
        base_url=GROQ_BASE_URL,
        default_headers={"Groq-Model-Version": "latest"},  # Required for visit_website
    )


async def get_clickhouse_client() -> clickhouse_connect.driver.AsyncClient:
    return await clickhouse_connect.create_async_client(
        host=os.getenv("CLICKHOUSE_HOST", "localhost"),
        port=int(os.getenv("CLICKHOUSE_PORT", 0)),
        user=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", ""),
        secure=os.getenv("CLICKHOUSE_SECURE", "1").lower() in ("1", "true"),
    )


async def fetch_subnets(fetch_all: bool = False) -> list[SubnetInfo]:
    """Fetch subnet info from ClickHouse."""
    client = await get_clickhouse_client()
    try:
        if fetch_all:
            # Fetch all active subnets
            query = """
                SELECT netuid, subnet_name, subnet_website, github_repo
                FROM serving.subnet_identity
                WHERE is_active = true
                    AND subnet_name IS NOT NULL
                ORDER BY netuid ASC, updated_at DESC
                LIMIT 1 BY netuid
            """
        else:
            # Fetch only bottom 64 subnets by price
            query = """
                WITH ranked_subnets AS (
                    SELECT netuid, price,
                        ROW_NUMBER() OVER (ORDER BY price ASC) as price_rank
                    FROM serving.subnet_identity
                    WHERE is_active = true
                    AND price IS NOT NULL
                )
                SELECT si.netuid, si.subnet_name, si.subnet_website, si.github_repo
                FROM serving.subnet_identity si
                INNER JOIN ranked_subnets rs ON si.netuid = rs.netuid
                WHERE si.is_active = true
                    AND si.subnet_name IS NOT NULL
                    AND rs.price_rank <= 64
                ORDER BY si.netuid ASC, si.updated_at DESC
                LIMIT 1 BY si.netuid
            """
        result = await client.query(query)

        subnets = []
        for row in result.result_rows:
            netuid, name, website, github = row
            # Only include if at least one URL exists
            if website or github:
                subnets.append(
                    SubnetInfo(
                        netuid=netuid,
                        name=name or f"Subnet {netuid}",
                        website=website if website else None,
                        github=github if github else None,
                    )
                )

        logger.info(f"Fetched {len(subnets)} subnets with URLs from ClickHouse")
        return subnets
    finally:
        await client.close()


def extract_handle_from_response(response: str) -> str | None:
    """Extract Twitter handle from model response."""
    if not response:
        return None

    response = response.strip()

    # Check for explicit "not found" indicators
    not_found_phrases = [
        "none",
        "not found",
        "no twitter",
        "no x handle",
        "couldn't find",
        "could not find",
        "n/a",
        "unavailable",
    ]
    if any(phrase in response.lower() for phrase in not_found_phrases):
        return None

    # Try to extract handle
    words = response.replace(",", " ").replace(".", " ").split()
    for word in words:
        if word.startswith("@") and len(word) > 1:
            handle = word.strip(".,!?\"'")
            # Basic validation - Twitter handles are 1-15 chars after @
            if 2 <= len(handle) <= 16:
                return handle

    return None


def find_twitter_via_groq(client: OpenAI, url: str) -> str | None:
    """Uses Groq's compound model to browse and find Twitter handle."""
    logger.info(f"   Browsing {url}...")

    try:
        response = client.chat.completions.create(
            model=GROQ_COMPOUND_MODEL,
            messages=[
                {
                    "role": "user",
                    "content": (
                        f"Visit this website: {url}\n"
                        "Find the official X/Twitter handle for this project. "
                        "Look for social media links, footer links, or header icons. "
                        "Return ONLY the handle (e.g. @username). "
                        "If not found, return 'None'."
                    ),
                }
            ],
            timeout=30.0,
            extra_body={
                "compound_custom": {"tools": {"enabled_tools": ["visit_website"]}}
            },
        )

        result = response.choices[0].message.content
        return extract_handle_from_response(result)

    except Exception as e:
        logger.error(f"   Error browsing {url}: {e}")
        return None


def process_subnet(client: OpenAI, subnet: SubnetInfo) -> str | None:
    """Try to find Twitter handle for a subnet, trying website first then GitHub."""
    # Try website first
    if subnet.website:
        handle = find_twitter_via_groq(client, subnet.website)
        if handle:
            return handle
        logger.info("   Website didn't have Twitter, trying GitHub...")

    # Fallback to GitHub
    if subnet.github:
        handle = find_twitter_via_groq(client, subnet.github)
        if handle:
            return handle

    return None


def load_existing_mapping() -> dict[int, str]:
    """Load existing mapping from JSON file if it exists."""
    if OUTPUT_FILE.exists():
        try:
            with open(OUTPUT_FILE) as f:
                data = json.load(f)
                # Convert string keys back to int
                return {int(k): v for k, v in data.items()}
        except Exception as e:
            logger.warning(f"Could not load existing mapping: {e}")
    return {}


def save_mapping(mapping: dict[int, str]) -> None:
    """Save mapping to JSON file."""
    # Sort by netuid for consistent output
    sorted_mapping = dict(sorted(mapping.items()))
    with open(OUTPUT_FILE, "w") as f:
        json.dump(sorted_mapping, f, indent=2)
    logger.info(f"📄 Saved mapping to {OUTPUT_FILE}")


async def main():
    parser = argparse.ArgumentParser(description="Update subnet X/Twitter mapping")
    parser.add_argument(
        "--all",
        action="store_true",
        help="Fetch all 128 subnets instead of bottom 64 by price",
    )
    args = parser.parse_args()

    mode = "all subnets" if args.all else "bottom 64 by price"
    logger.info(f"🚀 Starting Twitter handle extraction ({mode})...")

    # Create Groq client via OpenAI SDK
    try:
        groq_client = create_groq_client()
    except ValueError as e:
        logger.error(str(e))
        return

    # Fetch subnets from ClickHouse
    subnets = await fetch_subnets(fetch_all=args.all)
    if not subnets:
        logger.error("No subnets found with URLs")
        return

    # Load existing mapping to preserve entries we don't update
    existing_mapping = load_existing_mapping()
    results: dict[int, str] = existing_mapping.copy()
    failed: list[int] = []
    updated: list[int] = []

    for i, subnet in enumerate(subnets, 1):
        logger.info(
            f"[{i}/{len(subnets)}] Processing NetUID {subnet.netuid}: {subnet.name}"
        )

        handle = process_subnet(groq_client, subnet)

        if handle:
            results[subnet.netuid] = handle
            updated.append(subnet.netuid)
            logger.info(f"   ✅ Found: {handle}")
        else:
            failed.append(subnet.netuid)
            logger.warning("   ❌ Could not find handle")

        # Rate limit
        time.sleep(0.5)

    # Save results
    save_mapping(results)

    logger.info(f"\n{'=' * 50}")
    logger.info(f"✅ Found/updated handles for {len(updated)} subnets: {updated}")
    logger.info(f"❌ Failed to find handles for {len(failed)} subnets: {failed}")


if __name__ == "__main__":
    asyncio.run(main())
