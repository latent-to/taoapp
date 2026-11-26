from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from typing import NamedTuple, Optional, AsyncIterator, Sequence, TYPE_CHECKING

import clickhouse_connect.driver
import clickhouse_connect.driver.summary as ch_summary
import pandas as pd

from etl.python.constants import U16_MAX, U64_MAX, GLOBAL_MAX_SUBNET_COUNT, RAO_PER_TAO
from etl.python.utils.identity_payload import extract_category_tags

if TYPE_CHECKING:
    from etl.python.data import DynamicInfo

formatter = logging.Formatter(
    "%(asctime)s [%(filename)s:%(lineno)d] %(levelname)s - %(message)s"
)
console_handler = logging.StreamHandler()
console_handler.setFormatter(formatter)
logger = logging.getLogger("clickhouse")
logger.setLevel(logging.INFO)
logger.addHandler(console_handler)

UCID = "22974"  # Unified Cryptoasset ID (refers to Tao) for coinmarketcap


@asynccontextmanager
async def clickhouse_prod_local() -> AsyncIterator[
    tuple[clickhouse_connect.driver.AsyncClient, clickhouse_connect.driver.AsyncClient]
]:
    """
    Provides two clickhouse clients, the first being a prod client, and the second being a local client.
    Use this for pulling data from prod, and inserting data locally. This should largely be used only for local testing
    and development purposes.
    """
    prod_secure = True if os.getenv("CLICKHOUSE_SECURE") == "1" else False
    prod_port = int(
        os.getenv("CLICKHOUSE_PORT", "0")
    )  # 18123 typically for local development
    local_secure = True if os.getenv("LOCAL_CLICKHOUSE_SECURE") == "1" else False
    local_port = int(os.getenv("LOCAL_CLICKHOUSE_PORT", "18131"))
    prod_client = await clickhouse_connect.create_async_client(
        host=os.getenv("CLICKHOUSE_HOST", "localhost"),
        user=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", "changeme"),
        secure=prod_secure,
        port=prod_port,
    )
    local_client = await clickhouse_connect.create_async_client(
        host=os.getenv("LOCAL_CLICKHOUSE_HOST", "localhost"),
        username=os.getenv("LOCAL_CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", "changeme"),
        secure=local_secure,
        port=local_port,
    )
    try:
        yield prod_client, local_client
    finally:
        await prod_client.close()
        await local_client.close()


async def get_clickhouse_connection() -> clickhouse_connect.driver.AsyncClient:
    secure = True if os.getenv("CLICKHOUSE_SECURE") == "1" else False
    default_port = 8443 if secure else 8123
    host = os.getenv("CLICKHOUSE_HOST", "localhost").rstrip(".")
    client = await clickhouse_connect.create_async_client(
        host=host,
        port=int(os.getenv("CLICKHOUSE_PORT", str(default_port))),
        user=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", "changeme"),
        secure=secure,
        send_receive_timeout=30,
        connect_timeout=30,
    )
    return client


@asynccontextmanager
async def clickhouse_conn() -> AsyncIterator[clickhouse_connect.driver.AsyncClient]:
    client = await get_clickhouse_connection()
    try:
        yield client
    finally:
        await client.close()


async def fetch_unique_coldkeys(
    client: clickhouse_connect.driver.AsyncClient,
) -> list[str]:
    """Distinct coldkeys from ``raw.unique_addresses``.

    Deduped in Python because ClickHouse table dedup is not instantaneous.
    """
    result = await client.query("SELECT address FROM raw.unique_addresses")
    coldkeys = list({row[0] for row in result.result_rows})
    logger.info(f"Found {len(coldkeys)} unique coldkeys.")
    return coldkeys


async def fetch_hourly_blocks(
    client: clickhouse_connect.driver.AsyncClient,
    *,
    start: Optional[str] = None,
    hours: Optional[Sequence[str]] = None,
) -> list:
    """Representative ``(hour, block_number, block_hash)`` per hour from
    ``default.block_info`` (the earliest block in each hour, via ``argMin``).

    Pass exactly one selector:
      * ``start`` -- every hour strictly after ``start`` (``timestamp >= start + 1h``).
      * ``hours`` -- only the given ``YYYY-MM-DD HH:00:00`` hours, matched on
        ``toStartOfHour``. Values must already be validated to that exact shape;
        they are inlined into the ``IN`` list.
    """
    if (start is None) == (hours is None):
        raise ValueError("pass exactly one of `start` or `hours`")

    query = """
        SELECT
            toStartOfHour(timestamp) AS timestamp,
            argMin(block_number, timestamp) AS block_number,
            argMin(block_hash, timestamp) AS block_hash
        FROM default.block_info
    """
    if start is not None:
        query += "WHERE timestamp >= (%(start)s + INTERVAL 1 HOUR)\n"
        parameters: Optional[dict] = {"start": start}
    else:
        assert hours is not None  # guaranteed by the selector check above
        in_list = ", ".join(f"'{h}'" for h in hours)
        query += f"WHERE toStartOfHour(timestamp) IN ({in_list})\n"
        parameters = None
    query += "GROUP BY timestamp ORDER BY timestamp"

    result = await client.query(query, parameters=parameters)
    return list(result.result_rows)


class EmissionSplit(NamedTuple):
    """A subnet's owner / validator / miner emission split as fractions of 1.

    Etao (spec 480+) stores the split as five u64 parts of u64::MAX (burn,
    recycle, owner, validator, miner). Burn and recycle must be zero in v1, so
    only the last three are kept. `created_via_lease` marks subnets whose
    owner share cannot drop below 18 %.
    """

    owner: float
    validator: float
    miner: float
    created_via_lease: bool


# Index of each slot in SubtensorModule.SubnetEmissionWeights.
EMISSION_SLOT_OWNER = 2
EMISSION_SLOT_VALIDATOR = 3
EMISSION_SLOT_MINER = 4


def emission_parts_to_fraction(parts: int) -> float:
    """u64 part of u64::MAX -> fraction of 1 (0.18 for the default owner slot)."""
    return int(parts) / U64_MAX


def dynamic_info_to_subnet_identity(
    dynamic_info: DynamicInfo,
    is_active: bool,
    emission_pct: float = 0.0,
    alpha_supply: Optional[tuple[int, int, int]] = None,
    emission_split: Optional[EmissionSplit] = None,
) -> dict:
    # `alpha_supply` is (TotalAlphaStaked, SubnetProtocolAlpha, AlphaBurned) in
    # rao. None writes NULL, which the screener reads as "market cap inputs
    # unknown" and the subnet page as "burned unknown", not 0.
    total_alpha_staked, protocol_alpha, alpha_burned = (
        (as_tao(alpha_supply[0]), as_tao(alpha_supply[1]), as_tao(alpha_supply[2]))
        if alpha_supply is not None
        else (None, None, None)
    )
    # `emission_split` is None when the chain has no vector for the subnet;
    # NULL in the screener means "split unknown", not 0 %.
    owner_emission, validator_emission, miner_emission, created_via_lease = (
        emission_split if emission_split is not None else (None, None, None, None)
    )
    subnet_identity = (
        dynamic_info.subnet_identity.__dict__ if dynamic_info.subnet_identity else {}
    )
    additional = subnet_identity.get("additional", "")
    # Owner-set category/tags live compressed inside `additional` (TAOAppv1);
    # surface them as columns so the screener can filter without decoding.
    category, tags = extract_category_tags(additional)

    return {
        "netuid": dynamic_info.netuid,
        "updated_at": pd.Timestamp.now(),
        "network_registered_at": dynamic_info.network_registered_at,
        "owner_coldkey": dynamic_info.owner_coldkey,
        "owner_hotkey": dynamic_info.owner_hotkey,
        "tempo": dynamic_info.tempo,
        "price": as_tao(dynamic_info.price),
        "tao_in": as_tao(dynamic_info.tao_in),
        "alpha_in": as_tao(dynamic_info.alpha_in),
        "alpha_out": as_tao(dynamic_info.alpha_out),
        "total_alpha_staked": total_alpha_staked,
        "protocol_alpha": protocol_alpha,
        "alpha_burned": alpha_burned,
        "owner_emission": owner_emission,
        "validator_emission": validator_emission,
        "miner_emission": miner_emission,
        "created_via_lease": created_via_lease,
        "emission_pct": emission_pct,
        "alpha_emitted_pct": 100
        * (as_tao(dynamic_info.alpha_in) + as_tao(dynamic_info.alpha_out))
        / 21000000.0,
        "subnet_name": subnet_identity.get("subnet_name", ""),
        "github_repo": subnet_identity.get("github_repo", ""),
        "subnet_contact": subnet_identity.get("subnet_contact", ""),
        "subnet_url": subnet_identity.get("subnet_url", ""),
        "subnet_website": subnet_identity.get("subnet_website", ""),
        "discord": subnet_identity.get("discord", ""),
        "additional": additional,
        "description": subnet_identity.get("description", ""),
        "logo_url": subnet_identity.get("logo_url", ""),
        "category": category,
        "tags": tags,
        "symbol": dynamic_info.symbol if dynamic_info.symbol else "",
        "is_active": is_active,
    }


def dynamic_info_to_dict(dynamic_info: DynamicInfo, block_number: int) -> dict:
    return {
        "netuid": dynamic_info.netuid,
        "block_number": block_number,
        "alpha_in": as_tao(dynamic_info.alpha_in),
        "alpha_out": as_tao(dynamic_info.alpha_out),
        "tao_in": as_tao(dynamic_info.tao_in),
        "price": as_tao(dynamic_info.price),
        "alpha_out_emission": as_tao(dynamic_info.alpha_out_emission),
        "alpha_in_emission": as_tao(dynamic_info.alpha_in_emission),
        "tao_in_emission": as_tao(dynamic_info.tao_in_emission),
        "pending_alpha_emission": as_tao(dynamic_info.pending_alpha_emission),
        "pending_root_emission": as_tao(dynamic_info.pending_root_emission),
        "subnet_volume": as_tao(dynamic_info.subnet_volume),
        "moving_price": dynamic_info.moving_price,
    }


async def insert_df_to_clickhouse(
    client: clickhouse_connect.driver.AsyncClient,
    table_name: str,
    df: pd.DataFrame,
    use_async_insert: bool = False,
) -> Optional[ch_summary.QuerySummary]:
    if df.empty:
        logger.info(f"DataFrame is empty, no data to write to {table_name}")
        return None

    settings = {}
    if use_async_insert:
        settings = {"async_insert": 1, "wait_for_async_insert": 1}

    if settings:
        return await client.insert_df(table_name, df, settings=settings)
    else:
        return await client.insert(
            table_name, df.values.tolist(), column_names=df.columns.tolist()
        )


async def rebuild_df_to_clickhouse(
    client: clickhouse_connect.driver.AsyncClient,
    table_name: str,
    df: pd.DataFrame,
    primary_key: str = "timestamp",
    to_insert: bool = False,
) -> Optional[ch_summary.QuerySummary]:
    if df.empty:
        print(f"DataFrame is empty, no data to write to {table_name}")
        return None

    dtype_mapping = {
        "float64": "Float64",
        "int64": "Int64",
        "datetime64[ns]": "DateTime64(3)",
        "object": "String",
    }

    column_defs = []
    for col, dtype in df.dtypes.items():
        ch_type = dtype_mapping[str(dtype)]
        column_defs.append(f"    {col} {ch_type}")

    query_parts = [
        f"CREATE TABLE IF NOT EXISTS {table_name}",
        "(",
        ",".join(column_defs),
        ")",
        f"ENGINE = ReplacingMergeTree({primary_key})",
        f"PRIMARY KEY {primary_key}",
    ]
    query = "\n".join(query_parts)

    print(f"Rewriting {table_name}...")
    await client.command(f"DROP TABLE IF EXISTS {table_name};")
    await client.command(query)

    if to_insert:
        return await insert_df_to_clickhouse(client, table_name, df)
    return None


async def rewrite_df_to_clickhouse(
    client: clickhouse_connect.driver.AsyncClient,
    table_name: str,
    df: pd.DataFrame,
) -> Optional[ch_summary.QuerySummary]:
    """
    Replaces data in a ClickHouse table with data from a pandas DataFrame.

    Args:
        client: ClickHouse AsyncClient
        table_name: Name of the target ClickHouse table
        df: Pandas DataFrame containing the data to write

    Returns:
        QueryResult from the insert operation or None if an error occurred
    """
    if df.empty:
        logger.info(f"DataFrame is empty, no data to write to {table_name}")
        return None
    try:
        truncate_query = f"TRUNCATE TABLE IF EXISTS {table_name}"
        await client.command(truncate_query)
        return await insert_df_to_clickhouse(client, table_name, df)
    except Exception as e:
        print(f"Error rewriting data to ClickHouse table {table_name}: {e}")
        return None


def u16_normalized_float(x: int) -> float:
    return float(x) / float(U16_MAX)


def u64_normalized_float(x: int) -> float:
    return float(x) / float(U64_MAX)


def get_netuid_and_mechid_by_storage_index(storage_index: int) -> tuple[int, int]:
    """Returns the netuid and mechid from the storage index.

    Chain APIs (e.g., SubMetagraph response) returns netuid which is storage index that encodes both the netuid and
    mechid. This function reverses the encoding to extract these components.

    Parameters:
        storage_index: The storage index of the subnet.

    Returns:
        tuple[int, int]:
            - netuid - subnet identifier.
            - mechid - mechanism identifier.
    """
    return (
        storage_index % GLOBAL_MAX_SUBNET_COUNT,
        storage_index // GLOBAL_MAX_SUBNET_COUNT,
    )


def as_tao(value: int) -> float:
    return value / RAO_PER_TAO
