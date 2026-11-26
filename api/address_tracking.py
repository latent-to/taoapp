"""Lazily add portfolio-requested coldkeys to the hourly-history universe.

``raw.unique_addresses`` is the coldkey universe every hourly history ETL
iterates (``fetch_unique_coldkeys`` in ``etl/python/utils/utils.py``), and it
is populated from staking events only. An address that holds or transfers
TAO but never stakes gets no ``default.balance`` /
``serving.unified_stakes_hourly`` rows, so the portfolio history endpoints
return an empty series for it. Adding every transfer-touched address instead
would ~4x the universe (391,946 absent vs 114,130 present, 2026-08-20) with
per-hour chain balance queries forever for each, mostly for one-shot
exchange deposit wallets nobody will ever view.

So non-staking addresses earn history lazily: the first time a
portfolio/accounting endpoint is asked about a coldkey,
``track_portfolio_coldkey`` writes it to ``raw.tracked_addresses``, which
``raw.tracked_to_unique_addresses_mv`` forwards into
``raw.unique_addresses`` (migration 016). The start of history is the first
hourly ETL run after that first request; earlier balances are deliberately
not backfilled.

Registration must never affect the response it rides on: it runs as a
background task after the response is sent, and a failure only logs and
leaves the coldkey eligible for retry on a later request.
"""

from fastapi import BackgroundTasks, Depends, Request
from scalecodec.utils.ss58 import ss58_decode

from api import logger
from api.database import ClickHouseClientSingleton, get_clickhouse_client

BITTENSOR_SS58_FORMAT = 42

# Coldkeys this process has successfully inserted into ClickHouse. Purely an
# insert suppressor — duplicates across workers or restarts collapse on the
# ReplacingMergeTree key, so this needs no seeding from the database. Marked
# only after the insert commits, never when the task is queued: a queued
# background task only runs if the response succeeds (FastAPI drops it on a
# 422/500), so an eager mark would suppress every later retry on this worker.
# The cost of the late mark is bounded: concurrent or failing requests may
# queue extra inserts for the same coldkey, and those collapse on the key.
_registered: set[str] = set()


def _is_valid_coldkey(address: str) -> bool:
    """True for a checksummed Bittensor SS58 address of a 32-byte account.

    The strictness matters: everything accepted here eventually costs the
    hourly ETLs a per-hour chain balance query, and a malformed address
    would poison the universe for every run. EVM (0x) keys fail the decode,
    matching the filter in raw.unique_addresses_mv.
    """
    try:
        return len(ss58_decode(address, BITTENSOR_SS58_FORMAT)) == 64
    except Exception:
        return False


async def _register(client: ClickHouseClientSingleton, coldkey: str) -> None:
    try:
        await client.insert(
            "raw.tracked_addresses",
            [[coldkey, "portfolio_api"]],
            column_names=["address", "source"],
        )
        _registered.add(coldkey)
    except Exception:
        logger.exception(f"Failed to register tracked address {coldkey}")


async def track_portfolio_coldkey(
    request: Request,
    background_tasks: BackgroundTasks,
    client: ClickHouseClientSingleton = Depends(get_clickhouse_client),
) -> None:
    """Router-level dependency: register the request's ``coldkey`` query
    parameter as a tracked address.

    Reads the raw query string rather than declaring a ``coldkey`` parameter
    so it adds nothing to the endpoints' OpenAPI schemas and never changes
    their validation. Runs on every request, including response-cache hits —
    the cache wraps the endpoint function, not its dependencies.
    """
    coldkey = request.query_params.get("coldkey")
    if not coldkey or coldkey in _registered or not _is_valid_coldkey(coldkey):
        return
    background_tasks.add_task(_register, client, coldkey)
