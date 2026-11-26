"""
Live single-row inserter for raw.runtime_versions.

websocket_insertion.py already resolves the decoding runtime for every block via
init_runtime; this module watches that spec version and, when it changes,
locates the exact CodeUpdated block, enriches it with GitHub release info
(best effort), and inserts one row. The daily updater_runtime_version.py cron
stays the source of truth: it rebuilds every row (the table is a
ReplacingMergeTree keyed on block), repairing anything the live path could not
fill in (a GitHub release published only after deployment, or the middle
boundary of several upgrades landing inside one downtime window).

The spec version init_runtime reports for block N is the version of the state
at N-1 (the version its extrinsics were encoded with), so a change first
observed at block N means the CodeUpdated event executed at some block in
(last_seen, N-1] — with a live, gapless subscription that is exactly N-1.
state_getRuntimeVersion at the CodeUpdated block's own hash already returns the
NEW spec, which is precisely what the cron records, so live rows and cron rows
share the same (block, specVersion) shape and deduplicate cleanly.
"""

import asyncio

import aiohttp
import clickhouse_connect.driver
import pandas as pd
from async_substrate_interface import AsyncSubstrateInterface

from etl.python.updater_runtime_version import (
    CONTRIBUTORS_OVERRIDE,
    fetch_compare_contributors,
    fetch_github_releases,
    get_github_headers,
    timestamp_from_chain,
)
from etl.python.utils.utils import insert_df_to_clickhouse, logger

TABLE_NAME = "raw.runtime_versions"


class RuntimeVersionInserter:
    """Tracks the live spec version across blocks; inserts a row on change.

    State is (state_block, spec_version): the chain state as of state_block ran
    spec_version. Seeded from the newest row already in ClickHouse so an
    upgrade that executed while the process was down is still caught on the
    first live block. The spec baseline only advances after a successful
    insert, so a failed insert is retried on the next block.
    """

    _last: tuple[int, int] | None
    _seeded: bool

    def __init__(self):
        self._last = None
        self._seeded = False

    async def single(
        self,
        block_number: int,
        observed_spec: int | None,
        substrate: AsyncSubstrateInterface,
        client: clickhouse_connect.driver.AsyncClient,
    ):
        """Process one live block; observed_spec is init_runtime's version for it."""
        if observed_spec is None:
            logger.warning(
                f"No spec version observed for block {block_number}; skipping "
                "runtime version check"
            )
            return
        # init_runtime's version for block N describes the state at N-1
        state_block = block_number - 1

        if not self._seeded:
            await self._seed(client)
        if self._last is None:
            # Empty table: the first observation becomes the baseline
            self._last = (state_block, observed_spec)
            return

        last_block, last_spec = self._last
        if state_block <= last_block:
            # Out-of-order or already-covered block (e.g. the cron row seeded
            # from ClickHouse is newer than this block)
            return
        if observed_spec == last_spec:
            self._last = (state_block, observed_spec)
            return

        change_block = await self._find_change_block(
            substrate, last_block, state_block, last_spec
        )
        await self._insert_row(change_block, last_spec, substrate, client)
        self._last = (state_block, observed_spec)

    async def _seed(self, client: clickhouse_connect.driver.AsyncClient):
        result = await client.query(
            f"SELECT block, specVersion FROM {TABLE_NAME} ORDER BY block DESC LIMIT 1"
        )
        if result.result_rows:
            block, spec = result.result_rows[0]
            self._last = (int(block), int(spec))
            logger.info(
                f"Runtime version tracker seeded: spec {spec} as of block {block}"
            )
        self._seeded = True

    async def _state_spec(
        self, substrate: AsyncSubstrateInterface, block_number: int
    ) -> int:
        """Spec version of the chain state at block_number."""
        block_hash = await substrate.get_block_hash(block_number)
        runtime_info = await substrate.get_block_runtime_info(block_hash)
        return runtime_info["specVersion"]

    async def _find_change_block(
        self,
        substrate: AsyncSubstrateInterface,
        lo: int,
        hi: int,
        old_spec: int,
    ) -> int:
        """Find the first block in (lo, hi] whose state spec differs from old_spec.

        The state at lo is known to run old_spec and the state at hi is known
        not to. With a gapless live stream hi == lo + 1 and this returns hi
        immediately; after downtime it binary-searches the gap. If several
        upgrades landed inside the gap only the first boundary is found — the
        daily cron inserts the rest.
        """
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if await self._state_spec(substrate, mid) == old_spec:
                lo = mid
            else:
                hi = mid
        return hi

    async def _insert_row(
        self,
        change_block: int,
        old_spec: int,
        substrate: AsyncSubstrateInterface,
        client: clickhouse_connect.driver.AsyncClient,
    ):
        block_hash = await substrate.get_block_hash(change_block)
        runtime_info = await substrate.get_block_runtime_info(block_hash)
        new_spec = int(runtime_info["specVersion"])
        chain_timestamp = await substrate.query(
            "Timestamp", "Now", block_hash=block_hash
        )
        release_url, contributors = await self._github_enrichment(new_spec, old_spec)

        df = pd.DataFrame(
            [
                {
                    "block": change_block,
                    "timestamp": timestamp_from_chain(chain_timestamp),
                    "block_hash": block_hash,
                    "specVersion": new_spec,
                    "release_url": release_url,
                    "contributors": contributors,
                }
            ]
        )
        await insert_df_to_clickhouse(client, TABLE_NAME, df)
        logger.info(
            f"🆕 Runtime upgrade detected: spec {old_spec} -> {new_spec} at block "
            f"{change_block}; inserted into {TABLE_NAME}"
        )

    async def _github_enrichment(self, new_spec: int, old_spec: int) -> tuple[str, str]:
        """Best-effort release_url and contributors for new_spec.

        Any failure (rate limit, release not yet published) degrades to empty
        strings; the daily cron re-inserts the fully enriched row later and
        wins the ReplacingMergeTree merge. Capped by a timeout so a hung
        GitHub API cannot stall the live block pipeline.
        """
        release_url = ""
        contributors = ""
        try:
            async with asyncio.timeout(60):
                df_releases = await fetch_github_releases()
                if not df_releases.empty:
                    current = df_releases[df_releases["specVersion"] == new_spec]
                    previous = df_releases[df_releases["specVersion"] == old_spec]
                    if not current.empty:
                        release_url = current.iloc[0]["release_url"]
                        if not previous.empty:
                            async with aiohttp.ClientSession(
                                headers=get_github_headers()
                            ) as session:
                                contributors = await fetch_compare_contributors(
                                    session,
                                    previous.iloc[0]["release_tag"],
                                    current.iloc[0]["release_tag"],
                                )
        except Exception as e:
            logger.warning(f"⚠️ GitHub enrichment failed for spec {new_spec}: {e}")
        contributors = CONTRIBUTORS_OVERRIDE.get(new_spec, contributors)
        return release_url, contributors
