import asyncio
import signal
import sys
from contextlib import suppress
from datetime import datetime, UTC
from pathlib import Path

# if time is -1 then the script will not be repeated
RENDER_MAP = {
    # non-stop module
    "python -m clickhouse.websocket_insertion": -1,
    # scheduled modules
    "python -m clickhouse.inserter_stake_info": 0.5,
    "python -m clickhouse.inserter_metagraphs": 0.5,  # on render.com: every 35 mins
    "python -m clickhouse.transformer_all_subnets": 0.5,
    "python -m clickhouse.updater_fear_greed_index": 0.5,  # on render.com:  at 12:05 AM UTC
    "python -m clickhouse.inserter_tao_coin_metrics": 1,
    "python -m clickhouse.filled_stake_info": 0.5,
    "python -m clickhouse.price_sustainability": 5,  # on render.com: at 13 minutes past the hour
    "python -m clickhouse.updater_validator_identity": 5,  # on render.com: at 40 minutes past the hour
    "python -m clickhouse.gapfiller_tao_coin_metrics": 5,
    # should be added (run from clickhouse/ys-utils/)
    # "npx ts-node inserter_balance.ts": 60,
    # "npx ts-node updater_allocation.ts": 2,
    # testing part
    # "python -m clickhouse.monitors.clickhouse_sync_monitor": 30,  # on render.com: at 35 minutes past the hour
    # "python -m clickhouse.price_alert_monitor": 1,
    # should help to cover the case when ws lose some of blocks
    # "python -m clickhouse.gapfiller_staking_events": 1,  # on render.com: every 5 minutes
    # "python -m clickhouse.gapfiller_dynamic_info": 1,
}


LOG_DIR = Path("scripts/testing/logs")
LOG_DIR.mkdir(parents=True, exist_ok=True)

running_tasks = []
subprocesses = []


def sanitize_log_filename(cmd: str) -> str:
    base = (
        cmd.replace("python -m ", "py_")
        .replace("npx ts-node ", "ts_")
        .replace(" ", "_")
    )
    return f"{base}.log"


async def run_command(cmd: str):
    log_path = LOG_DIR / sanitize_log_filename(cmd)
    timestamp = datetime.now(UTC).isoformat()

    with open(log_path, "a+") as log_file:
        log_file.write(f"\n\n[{timestamp}] Running: {cmd}\n")
        log_file.flush()

        proc = await asyncio.create_subprocess_shell(
            cmd,
            stdout=log_file,
            stderr=log_file,
        )
        subprocesses.append(proc)
        await proc.wait()

        log_file.write(
            f"[{datetime.now(UTC).isoformat()}] Finished: {cmd} (code {proc.returncode})\n"
        )
        log_file.flush()


async def periodic_runner(cmd: str, interval: int):
    print(f"Execute command `{cmd}`")
    await run_command(cmd)  # initial immediate run

    if interval == -1:
        return  # don't repeat

    while True:
        await asyncio.sleep(interval * 60)
        await run_command(cmd)


async def main():
    # Run only the one with interval == -1 (background one)
    for cmd, interval in RENDER_MAP.items():
        if interval == -1:
            print(f"Execute command `{cmd}`")
            task = asyncio.create_task(run_command(cmd))
            running_tasks.append(task)
            break

    # Remaining commands: one after another in order
    for cmd, interval in RENDER_MAP.items():
        if interval == -1:
            continue

        # awaiting the first call end
        print(f"Execute command `{cmd}`")
        await run_command(cmd)
        # Then create task
        task = asyncio.create_task(periodic_runner(cmd, interval))
        running_tasks.append(task)

    await asyncio.gather(*running_tasks)


def shutdown():
    print("Shutting down scheduler and all subprocesses...")
    for proc in subprocesses:
        with suppress(ProcessLookupError):
            if proc.returncode is None:
                proc.terminate()
    for task in running_tasks:
        task.cancel()
    sys.exit(0)


if __name__ == "__main__":
    signal.signal(signal.SIGINT, lambda s, f: shutdown())
    signal.signal(signal.SIGTERM, lambda s, f: shutdown())
    try:
        print("To stop rendering press Ctrl+C. This can take a time.")
        asyncio.run(main())
    except asyncio.CancelledError:
        pass
