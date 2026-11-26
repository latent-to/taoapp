"""
Script to fetch blocks with CodeUpdated events from ClickHouse.

Grabs deduplicated blocks from raw.events_processed_v3 where event_name = 'CodeUpdated',
and left joins with default.block_info to get timestamp and block_hash.
Then fetches runtime version for each block via RPC.
Also fetches GitHub release info and joins on specVersion.
"""

import asyncio
import os
import re

import aiohttp
import pandas as pd
import uvloop
from async_substrate_interface import AsyncSubstrateInterface
import clickhouse_connect.driver

from etl.python.utils.constants import EVENTS_TABLE
from etl.python.utils.utils import clickhouse_conn, logger, insert_df_to_clickhouse

GITHUB_RELEASES_URL = "https://api.github.com/repos/RaoFoundation/subtensor/releases"
GITHUB_COMPARE_URL = "https://api.github.com/repos/RaoFoundation/subtensor/compare"

ARCHIVE_ENDPOINT = os.getenv("RPC_ENDPOINT", "wss://archive.sub.latent.to")
GITHUB_TOKEN = os.getenv("GITHUB_TOKEN", "")

# Hardcoded contributor overrides for specific specVersions
CONTRIBUTORS_OVERRIDE = {
    320: "0xcacti,ales-otf,basfroman,camfairchild,gztensor,JohnReedV,l0r1s,open-junius,sam0x17,thewhaleking,unconst",
    348: "sam0x17,camfairchild",
}


def timestamp_from_chain(value: int) -> pd.Timestamp:
    """Convert a Timestamp.Now value to a pd.Timestamp.

    The pallet stores milliseconds since epoch, but seconds have been observed
    historically. A ms value is ~1e12 and a seconds value ~1e9, so 1e11 cleanly
    separates the two (1e11 ms = 1973; 1e11 s = year 5138).
    """
    return pd.Timestamp(value, unit="ms" if value > 1e11 else "s")


async def fetch_runtime_version_blocks(
    client: clickhouse_connect.driver.AsyncClient,
) -> pd.DataFrame:
    """Fetch blocks with CodeUpdated events along with timestamp and block_hash."""
    query = f"""
        SELECT
            e.block,
            b.timestamp,
            b.block_hash
        FROM (
            SELECT DISTINCT block
            FROM {EVENTS_TABLE}
            WHERE event_name = 'CodeUpdated'
        ) e
        LEFT JOIN default.block_info b ON toInt64(e.block) = toInt64(b.block_number)
        ORDER BY e.block DESC
    """

    logger.info("🔍 Fetching CodeUpdated events from ClickHouse...")
    result = await client.query(query)
    df = pd.DataFrame(result.result_rows, columns=result.column_names)
    logger.info(f"✅ Fetched {len(df)} blocks with CodeUpdated events")
    return df


async def get_runtime_version(
    substrate: AsyncSubstrateInterface, block_hash: str
) -> dict | None:
    """Get runtime version for a specific block hash."""
    if not block_hash:
        return None
    try:
        runtime_info = await substrate.get_block_runtime_info(block_hash)
        return runtime_info
    except Exception as e:
        logger.warning(f"⚠️ Failed to get runtime version for {block_hash}: {e}")
        return None


async def backfill_missing_block_info(
    substrate: AsyncSubstrateInterface, df: pd.DataFrame
) -> pd.DataFrame:
    """Fill in block_hash and timestamp via RPC for blocks absent from block_info.

    default.block_info has gaps; the left join then yields an empty block_hash
    (and epoch-0 timestamp), which would otherwise produce garbage rows.
    """
    missing = df.index[df["block_hash"].isna() | (df["block_hash"] == "")]
    if missing.empty:
        return df

    logger.info(f"🔍 Backfilling {len(missing)} blocks missing from block_info...")
    unresolved = []
    for idx in missing:
        block = int(df.at[idx, "block"])
        block_hash = await substrate.get_block_hash(block)
        if not block_hash:
            logger.warning(f"⚠️ No block hash for block {block}; skipping for now")
            unresolved.append(idx)
            continue
        timestamp_ms = await substrate.query("Timestamp", "Now", block_hash=block_hash)
        df.at[idx, "block_hash"] = block_hash
        df.at[idx, "timestamp"] = timestamp_from_chain(timestamp_ms)
        logger.info(f"📄 Backfilled block {block}: {block_hash}")
    if unresolved:
        df = df.drop(index=unresolved)
    return df


async def fetch_runtime_versions(df: pd.DataFrame) -> pd.DataFrame:
    """Fetch runtime versions for all blocks in the dataframe."""
    async with AsyncSubstrateInterface(
        ARCHIVE_ENDPOINT,
        chain_name="Bittensor",
    ) as substrate:
        df = await backfill_missing_block_info(substrate, df)

        logger.info(f"🔍 Fetching runtime versions for {len(df)} blocks...")

        tasks = [
            get_runtime_version(substrate, row["block_hash"])
            for _, row in df.iterrows()
        ]
        results = await asyncio.gather(*tasks)

        df["runtime_version"] = results
        logger.info("✅ Finished fetching runtime versions")
        return df


def get_github_headers() -> dict:
    """Get headers for GitHub API requests."""
    headers = {"Accept": "application/vnd.github.v3+json"}
    if GITHUB_TOKEN:
        headers["Authorization"] = f"token {GITHUB_TOKEN}"
    return headers


async def fetch_github_releases() -> pd.DataFrame:
    """Fetch GitHub releases and extract specVersion from tag_name."""
    logger.info("🔍 Fetching GitHub releases...")

    all_releases = []
    page = 1
    per_page = 100
    headers = get_github_headers()

    async with aiohttp.ClientSession() as session:
        while True:
            url = f"{GITHUB_RELEASES_URL}?per_page={per_page}&page={page}"
            async with session.get(url, headers=headers) as response:
                if response.status != 200:
                    logger.warning(
                        f"⚠️ Failed to fetch releases page {page}: {response.status}"
                    )
                    break

                releases = await response.json()
                if not releases:
                    break

                all_releases.extend(releases)
                logger.info(f"📄 Fetched page {page} with {len(releases)} releases")

                if len(releases) < per_page:
                    break
                page += 1

    logger.info(f"✅ Fetched {len(all_releases)} total releases from GitHub")

    # Extract specVersion from tag_name. Two formats exist:
    # - old: "v3.2.15-348" / "3.2.14-345" (specVersion after the dash)
    # - new (since spec 430): "v440" (tag is just the specVersion)
    release_data = []
    for release in all_releases:
        tag_name = release.get("tag_name", "")
        match = re.search(r"-(\d+)$", tag_name) or re.fullmatch(r"v?(\d+)", tag_name)
        if match:
            spec_version = int(match.group(1))
            release_data.append(
                {
                    "specVersion": spec_version,
                    "release_tag": tag_name,
                    "release_url": release.get("html_url", ""),
                }
            )
        else:
            logger.warning(f"Unable to find release for tag {tag_name}")

    df_releases = pd.DataFrame(release_data)
    if not df_releases.empty:
        # Multiple tags can map to one specVersion (e.g. v3.3.7-374 and
        # v3.3.8-374); keep the newest tag (releases are returned newest-first)
        # so the merge on specVersion doesn't duplicate rows.
        df_releases = df_releases.drop_duplicates(subset="specVersion", keep="first")
    logger.info(f"✅ Parsed {len(df_releases)} releases with valid specVersion")
    return df_releases


BOT_LOGINS = frozenset(
    {
        "web-flow",
        "github-actions[bot]",
        "dependabot[bot]",
        "dependabot-preview[bot]",
        "renovate[bot]",
        "codecov[bot]",
        "brainsucker",
    }
)


def is_bot(login: str) -> bool:
    """Check if a login is a known bot or bot-like account."""
    login_lower = login.lower()
    return (
        login_lower in BOT_LOGINS or "[bot]" in login_lower or "github" in login_lower
    )


async def fetch_compare_contributors(
    session: aiohttp.ClientSession, prev_tag: str, current_tag: str
) -> str:
    """Fetch human contributors (non-merge commits) for prev_tag...current_tag.

    Returns a comma-joined, sorted string of logins; empty string on failure.
    """
    url = f"{GITHUB_COMPARE_URL}/{prev_tag}...{current_tag}"
    try:
        async with session.get(url) as response:
            if response.status != 200:
                text = await response.text()
                logger.warning(
                    f"⚠️ Compare failed {prev_tag}...{current_tag}: {response.status} - {text[:100]}"
                )
                return ""
            data = await response.json()

        commits = data.get("commits", [])

        # Get unique contributor logins from non-merge commits only
        authors = set()
        for commit in commits:
            parents = commit.get("parents", [])
            # Skip merge commits (they have > 1 parent)
            if len(parents) > 1:
                continue

            author = commit.get("author")
            if author and author.get("login"):
                login = author["login"]
                if not is_bot(login):
                    authors.add(login)

        return ",".join(sorted(authors))
    except Exception as e:
        logger.warning(f"⚠️ Error comparing {prev_tag}...{current_tag}: {e}")
        return ""


async def fetch_contributors_for_releases(
    df_releases: pd.DataFrame, deployed_specs: set[int]
) -> pd.DataFrame:
    """Fetch real human contributors (non-merge commits) between consecutive
    deployed releases.

    Matches GitHub's release page "Contributors" section by:
    - Only counting non-merge commits (commits with exactly 1 parent)
    - Excluding bot accounts

    Only releases whose specVersion actually executed on-chain participate in
    the compare ranges: proposed tags that never deployed (e.g. v430/v431,
    superseded by v432) would otherwise become the base of a range and the
    commits they contain would be attributed to no deployed runtime.
    """
    if df_releases.empty:
        return df_releases

    logger.info("🔍 Fetching contributors for each release...")

    # Sort deployed releases from oldest to newest by specVersion
    sorted_releases = (
        df_releases[df_releases["specVersion"].isin(deployed_specs)]
        .sort_values("specVersion", ascending=True)
        .reset_index(drop=True)
    )
    tags = sorted_releases["release_tag"].tolist()

    if len(tags) < 2:
        df_releases["contributors"] = ""
        return df_releases

    # First (oldest) release has no previous to compare
    contributors_map = {tags[0]: ""}
    headers = get_github_headers()

    async with aiohttp.ClientSession(headers=headers) as session:
        for i in range(1, len(tags)):
            prev_tag = tags[i - 1]
            current_tag = tags[i]
            contributors = await fetch_compare_contributors(
                session, prev_tag, current_tag
            )
            contributors_map[current_tag] = contributors
            if contributors:
                logger.info(
                    f"📄 {current_tag}: {len(contributors.split(','))} contributors"
                )
            # Small delay to avoid rate limiting
            await asyncio.sleep(0.1)

    # Never-deployed releases have no tag in contributors_map -> empty string
    df_releases["contributors"] = (
        df_releases["release_tag"].map(contributors_map).fillna("")
    )
    logger.info("✅ Finished fetching contributors")
    return df_releases


async def main():
    async with clickhouse_conn() as client:
        df = await fetch_runtime_version_blocks(client)
        df = await fetch_runtime_versions(df)

        df["specVersion"] = df["runtime_version"].apply(
            lambda x: x.get("specVersion") if x else None
        )

        # Drop the original runtime_version column
        df = df.drop(columns=["runtime_version"])

        # Fetch GitHub releases and contributors (compare ranges only span
        # runtimes that actually executed on-chain)
        deployed_specs = set(df["specVersion"].dropna().astype(int))
        df_releases = await fetch_github_releases()
        df_releases = await fetch_contributors_for_releases(df_releases, deployed_specs)

        # Drop release_tag before merging (only needed for compare API)
        df_releases = df_releases.drop(columns=["release_tag"])

        # Join on specVersion
        df = df.merge(df_releases, on="specVersion", how="left")

        # Fill NaN values with empty strings for string columns (from left join misses)
        df["release_url"] = df["release_url"].fillna("")
        df["contributors"] = df["contributors"].fillna("")

        # Apply hardcoded contributor overrides
        for spec_version, contributors in CONTRIBUTORS_OVERRIDE.items():
            df.loc[df["specVersion"] == spec_version, "contributors"] = contributors

        print(df)

        # Insert into ClickHouse
        table_name = "raw.runtime_versions"
        logger.info(f"💾 Inserting {len(df)} rows into {table_name}...")
        result = await insert_df_to_clickhouse(client, table_name, df)
        if result:
            logger.info(f"✅ Successfully inserted {result.written_rows} rows")
        else:
            logger.info("⚠️ No rows were inserted")

        logger.info("🔄 Optimizing table...")
        await client.command(f"OPTIMIZE TABLE {table_name} FINAL")
        logger.info("✅ Table optimization completed")

    return df


if __name__ == "__main__":
    uvloop.run(main())
