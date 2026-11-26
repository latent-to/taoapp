"""
A coldkey's identity chain: the coldkeys that were swapped into it.

One implementation for the daily job's repair path, the emissions model and the
gap audit. It lives here, not in inserter_emissions_raw, so that importing it
has no side effects (that module opens log files and tunes the interpreter).
"""

from collections import defaultdict

from etl.python.utils.constants import EVENTS_TABLE
from etl.python.utils.utils import logger


def swap_sources(rows) -> dict[str, set[str]]:
    """
    {target_coldkey: {source coldkeys}} from (event_name, timestamp, source,
    target) rows of ColdkeySwapped and ColdkeySwapScheduled.

    A `ColdkeySwapped` is a swap. A `ColdkeySwapScheduled` only counts when it
    predates the first `ColdkeySwapped` in the data (2024-10-01 on mainnet):
    until then a scheduled swap executed without an execution event (472 such
    pairs, 434 of which show the stake moving). Later, a schedule is an
    intent: it can be re-pointed to another target, disputed or cleared, and
    counting it put a coldkey into the identity of a target it never moved to.
    """
    rows = list(rows)
    swapped_at = [ts for name, ts, _, _ in rows if name == "ColdkeySwapped"]
    first_swapped = min(swapped_at) if swapped_at else None
    swaps: dict[str, set[str]] = defaultdict(set)
    for name, ts, source, target in rows:
        if name == "ColdkeySwapped" or (
            name == "ColdkeySwapScheduled"
            and (first_swapped is None or ts < first_swapped)
        ):
            swaps[target].add(source)
    return swaps


async def load_coldkey_swaps(client) -> dict[str, set[str]]:
    """{target_coldkey: {source coldkeys}} (see swap_sources), in one query."""
    sql = f"""
        SELECT event_name, timestamp, coldkey, target_coldkey
        FROM {EVENTS_TABLE}
        WHERE event_name IN ('ColdkeySwapped', 'ColdkeySwapScheduled')
          AND coldkey IS NOT NULL AND target_coldkey IS NOT NULL
    """
    rows = []
    with await client.query_row_block_stream(sql) as stream:
        async for chunk in stream:
            rows.extend(chunk)
    return swap_sources(rows)


def previous_coldkeys(coldkey: str, swaps: dict[str, set[str]]) -> list[str]:
    """
    The coldkey's predecessors, oldest last, following the unique source of
    each swap into it. A coldkey with several sources ends the chain with a
    warning instead of raising, so one odd history cannot stop a whole run;
    a cycle ends it too.
    """
    chain: list[str] = []
    seen = {coldkey}
    current = coldkey
    while True:
        sources = swaps.get(current, set())
        if len(sources) > 1:
            logger.warning(
                f"{current}: {len(sources)} coldkeys swapped into it, chain stops here"
            )
            return chain
        if not sources:
            return chain
        (prev,) = sources
        if prev in seen:
            return chain
        seen.add(prev)
        chain.append(prev)
        current = prev


async def get_previous_coldkeys(client, coldkey: str) -> list[str]:
    """Previous coldkeys of one coldkey (one query for the swap pairs)."""
    return previous_coldkeys(coldkey, await load_coldkey_swaps(client))
