"""Global constants loaded from environment variables."""

import logging
import os

DEFAULT_LITE_RPC_ENDPOINT = "wss://lite.sub.latent.to:443"
DEFAULT_ARCHIVE_RPC_ENDPOINT = "wss://archive.sub.latent.to:443"

_RPC_ENDPOINT_IGNORED_MSG = (
    "RPC_ENDPOINT is set but the API ignores it (ETL-only). "
    "Set LITE_RPC_ENDPOINT and ARCHIVE_RPC_ENDPOINT."
)


def _warn_rpc_endpoint_ignored() -> None:
    logging.getLogger("taoapp-api").warning(_RPC_ENDPOINT_IGNORED_MSG)


def resolve_rpc_endpoints() -> tuple[str, str]:
    """Return (lite, archive) websocket URLs from env, with production defaults."""
    lite = os.getenv("LITE_RPC_ENDPOINT")
    archive = os.getenv("ARCHIVE_RPC_ENDPOINT")
    if os.getenv("RPC_ENDPOINT") and (not lite or not archive):
        _warn_rpc_endpoint_ignored()
    return (
        lite or DEFAULT_LITE_RPC_ENDPOINT,
        archive or DEFAULT_ARCHIVE_RPC_ENDPOINT,
    )


LITE_RPC_ENDPOINT, ARCHIVE_RPC_ENDPOINT = resolve_rpc_endpoints()

# Minimum block number threshold for filtering DB scans (not the max, only a cutoff)
MIN_BLOCK_NUMBER_THRESHOLD = int(os.getenv("MIN_BLOCK_NUMBER_THRESHOLD", "7000000"))

EXTRINSICS_TABLE = os.getenv("EXTRINSICS_TABLE", "raw.refined_extrinsics_v2")
# Hash -> (address, blocknumber, extrinsicindex) index for EXTRINSICS_TABLE
# (clickhouse/migrations/020_extrinsic_hash_lookup.sql)
EXTRINSIC_HASH_LOOKUP_TABLE = os.getenv(
    "EXTRINSIC_HASH_LOOKUP_TABLE", "raw.extrinsic_hash_lookup"
)
# Block -> signing addresses index for EXTRINSICS_TABLE
# (clickhouse/migrations/030_extrinsic_block_lookup.sql)
EXTRINSIC_BLOCK_LOOKUP_TABLE = os.getenv(
    "EXTRINSIC_BLOCK_LOOKUP_TABLE", "raw.extrinsic_block_lookup"
)
EVENTS_TABLE = os.getenv("EVENTS_TABLE", "raw.events_processed_v3")
