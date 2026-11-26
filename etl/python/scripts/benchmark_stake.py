from async_substrate_interface import AsyncSubstrateInterface

from etl.python.stake_utils import gather_with_concurrency
from etl.python.utils.utils import fetch_unique_coldkeys, clickhouse_conn
import logging
import time

BLOCK = 8358197


async def main():
    logger = logging.getLogger("benchmark_stake")
    logger.setLevel(logging.DEBUG)
    handler = logging.FileHandler("/tmp/benchmark.log")
    log_format = "%(asctime)s | %(levelname)-8s | %(filename)s:%(lineno)d | %(message)s"
    date_format = "%Y-%m-%d %H:%M:%S"

    formatter = logging.Formatter(fmt=log_format, datefmt=date_format)
    handler.setFormatter(formatter)
    logger.addHandler(handler)
    async with (
        clickhouse_conn() as client,
        AsyncSubstrateInterface(
            "ws://127.0.0.1:9944",
            ss58_format=42,
            chain_name="Bittensor",
            ws_shutdown_timer=None,
            retry_timeout=120.0,
        ) as substrate,
    ):
        block_hash = await substrate.get_block_hash(block_id=BLOCK)
        await substrate.init_runtime(block_hash=block_hash)
        coldkeys = await fetch_unique_coldkeys(client)
        logger.info(f"{len(coldkeys)} Coldkeys")
        logger.info("---- Start ------")
        """
        logger.info("Batched, batch size 100, concurrency 100 | Start")
        start = time.monotonic()
        batch_size = 100
        tasks = []
        for i in range(0, len(coldkeys), batch_size):
            tasks.append(
                lambda i=i: substrate.runtime_call(
                    "StakeInfoRuntimeApi",
                    "get_stake_info_for_coldkeys",
                    params=[coldkeys[i : i + batch_size]],
                    block_hash=block_hash,
                )
            )
        batches = await gather_with_concurrency(
            100,
            tasks,
            progress_label=f"stake-info chunks (block {BLOCK})",
        )
        time_taken = time.monotonic() - start
        logger.info(
            f"Batched, batch size 100, concurrency 100 | Time taken: {time_taken}"
        )
        logger.info("Batched, batch size 50, concurrency 64 | Start")
        start = time.monotonic()
        batch_size = 50
        tasks = []
        for i in range(0, len(coldkeys), batch_size):
            tasks.append(
                lambda i=i: substrate.runtime_call(
                    "StakeInfoRuntimeApi",
                    "get_stake_info_for_coldkeys",
                    params=[coldkeys[i : i + batch_size]],
                    block_hash=block_hash,
                )
            )
        batches = await gather_with_concurrency(
            64,
            tasks,
            progress_label=f"stake-info chunks (block {BLOCK})",
        )
        time_taken = time.monotonic() - start
        logger.info(
            f"Batched, batch size 50, concurrency 64 | Time taken: {time_taken}"
        )
        """
        logger.info("All at once, concurrency 64 | Start")
        start = time.monotonic()
        await gather_with_concurrency(
            64,
            [
                lambda ck=ck: substrate.runtime_call(
                    "StakeInfoRuntimeApi",
                    "get_stake_info_for_coldkey",
                    params=[ck],
                    block_hash=block_hash,
                )
                for ck in coldkeys
            ],
        )
        time_taken = time.monotonic() - start
        logger.info(f"All at once, concurrency 64 | Time taken: {time_taken}")
        logger.info("All at once, concurrency 100 | Start")
        start = time.monotonic()
        await gather_with_concurrency(
            100,
            [
                lambda ck=ck: substrate.runtime_call(
                    "StakeInfoRuntimeApi",
                    "get_stake_info_for_coldkey",
                    params=[ck],
                    block_hash=block_hash,
                )
                for ck in coldkeys
            ],
        )
        time_taken = time.monotonic() - start
        logger.info(f"All at once, concurrency 100 | Time taken: {time_taken}")


if __name__ == "__main__":
    import uvloop

    uvloop.run(main())
