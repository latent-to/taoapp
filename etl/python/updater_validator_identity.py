import os
from typing import Optional

from async_substrate_interface.async_substrate import AsyncSubstrateInterface
import pandas as pd
import uvloop

from etl.python.utils.utils import clickhouse_conn, insert_df_to_clickhouse

identities = None

ARCHIVE_ENDPOINT = os.getenv("ARCHIVE_ENDPOINT", "wss://archive.sub.latent.to")

# Identity fields are free text set by the validator; the image is served by
# the frontend as an <img src>, so only http(s) URLs of sane length pass.
MAX_IMAGE_URL_LEN = 512


def _text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (bytes, bytearray)):
        return bytes(value).decode("utf-8", errors="replace")
    return str(value)


def sanitize_image_url(value) -> str:
    """The identity's ``image`` as a URL the frontend may load, else ''."""
    url = _text(value).strip()
    if not url or len(url) > MAX_IMAGE_URL_LEN:
        return ""
    if not (url.startswith("https://") or url.startswith("http://")):
        return ""
    if any(ch.isspace() for ch in url):
        return ""
    return url


def identity_rows(hotkey_identities: dict[str, dict]) -> list[list[str]]:
    """``[hotkey, name, image]`` rows for raw.validator_identity."""
    rows = []
    for hotkey, data in hotkey_identities.items():
        identity = data.get("identity") or {}
        rows.append(
            [
                hotkey,
                _text(identity.get("name", "")),
                sanitize_image_url(identity.get("image", "")),
            ]
        )
    return rows


def coldkey_identity_rows(coldkey_identities: dict[str, dict]) -> list[list[str]]:
    """``[coldkey, name, image]`` rows for raw.coldkey_identity.

    Same identity record as the hotkey rows, keyed by the coldkey that set it,
    so coldkeys without hotkeys (transfer senders, stake destinations) resolve.
    """
    return identity_rows(coldkey_identities)


async def query_all_identities(
    substrate: AsyncSubstrateInterface,
    block_hash: Optional[str] = None,
) -> dict[str, dict]:
    """
    Queries all identities on the Bittensor blockchain.

    :param substrate: The AsyncSubstrateInterface instance to use for queries.
    :param block_hash: The hash of the blockchain block number at which to perform the query.

    :return: A dictionary mapping addresses to their decoded identity data.
    """

    identities_ = await substrate.query_map(
        module="SubtensorModule",
        storage_function="IdentitiesV2",
        block_hash=block_hash,
    )
    all_identities = {}
    async for ss58_address, identity in identities_:
        all_identities[ss58_address] = identity

    return all_identities


async def fetch_coldkey_hotkey_identities(
    substrate: AsyncSubstrateInterface,
    block_hash: Optional[str] = None,
) -> dict[str, dict]:
    """
    Builds a dictionary containing coldkeys and hotkeys with their associated identities and relationships.
    :param substrate: The AsyncSubstrateInterface instance to use for queries.
    :param block_hash: The hash of the blockchain block number for the query.
    :return: Dict with 'coldkeys' and 'hotkeys' as keys.
    """
    if block_hash is None:
        block_hash = await substrate.get_block_hash(None)

    coldkey_identities = await query_all_identities(substrate, block_hash)
    identities_ = {"coldkeys": {}, "hotkeys": {}}
    if not coldkey_identities:
        return identities_

    storage_keys = [
        await substrate.create_storage_key(
            "SubtensorModule",
            "OwnedHotkeys",
            [ck],
            block_hash=block_hash,
        )
        for ck in coldkey_identities.keys()
    ]

    query = await substrate.query_multi(storage_keys, block_hash=block_hash)
    hotkeys: list[str]

    for storage_key, hotkeys in query:  # type: ignore[assignment]
        coldkey_ss58 = storage_key.params[0]  # type: ignore[index]
        coldkey_identity = coldkey_identities.get(coldkey_ss58)
        identities_["coldkeys"][coldkey_ss58] = {
            "identity": coldkey_identity,
            "hotkeys": hotkeys,
        }

        for hotkey_ss58 in hotkeys:
            identities_["hotkeys"][hotkey_ss58] = {
                "coldkey": coldkey_ss58,
                "identity": coldkey_identity,
            }

    return identities_


async def load_identities():
    """Load identities into global variable for interactive use."""
    global identities
    print("Connecting to Bittensor archive...")

    async with AsyncSubstrateInterface(
        ARCHIVE_ENDPOINT, chain_name="Bittensor"
    ) as substrate:
        print(f"Connected to {substrate.url}")
        print("Fetching coldkey and hotkey identities...")
        identities = await fetch_coldkey_hotkey_identities(substrate)
        print(
            f"Found {len(identities['coldkeys'])} coldkeys and {len(identities['hotkeys'])} hotkeys"
        )
        print("Identities loaded into global variable 'identities'")
        return identities


async def main():
    """Run the demo when script is executed directly."""
    identities_ = await load_identities()

    print(
        f"Found {len(identities_['coldkeys'])} coldkeys and {len(identities_['hotkeys'])} hotkeys"
    )

    print("\nSummary:")
    print(f"Total coldkeys: {len(identities_['coldkeys'])}")
    print(f"Total hotkeys: {len(identities_['hotkeys'])}")

    async with clickhouse_conn() as client:
        data = identity_rows(identities_["hotkeys"])
        df = pd.DataFrame(data, columns=["hotkey", "name", "image"])
        print(f"Identities with an image URL: {int((df['image'] != '').sum())}")
        print("\n✅ Sample data (first 10 rows):")
        print(df.head(10))

        print(
            f"\n🔄 Inserting {len(df)} rows into ClickHouse table raw.validator_identity..."
        )
        summary = await insert_df_to_clickhouse(client, "raw.validator_identity", df)
        if summary:
            print("✅ Insert completed successfully!")
            print("📈 Insert Summary:")
            print(f"   • Rows written: {summary.summary['written_rows']}")
            print(f"   • Bytes written: {summary.summary['written_bytes']}")
            print(
                f"   • Elapsed time: {int(summary.summary['elapsed_ns']) / 1_000_000:.2f}ms"
            )
        else:
            print("❌ No summary returned")

        print("\n🔄 Optimizing table...")
        await client.command("OPTIMIZE TABLE raw.validator_identity FINAL")
        print("✅ Table optimization completed")

        coldkey_df = pd.DataFrame(
            coldkey_identity_rows(identities_["coldkeys"]),
            columns=["coldkey", "name", "image"],
        )
        print(
            f"\n🔄 Inserting {len(coldkey_df)} rows into ClickHouse table raw.coldkey_identity..."
        )
        summary = await insert_df_to_clickhouse(
            client, "raw.coldkey_identity", coldkey_df
        )
        if summary:
            print(f"✅ Rows written: {summary.summary['written_rows']}")
        else:
            print("❌ No summary returned")
        await client.command("OPTIMIZE TABLE raw.coldkey_identity FINAL")


if __name__ == "__main__":
    uvloop.run(main())
