"""Dependency-aware local testnet ETL scheduler.

The first run is always sequential. Recurring intervals start only after that
bootstrap pass completes, while continuous chain ingestion is supervised in the
background. Production ETL modules and their defaults remain unchanged.
"""

from __future__ import annotations

import asyncio
import os
import re
import signal
import sys
import time
from contextlib import suppress
from datetime import UTC, datetime
from enum import Enum
from pathlib import Path

import clickhouse_connect

from scripts.testing.testnet_etl_jobs import (
    JobMode,
    JobSpec,
    jobs_for_profile,
)

RESTART_BACKOFF_START_S = 5.0
RESTART_BACKOFF_MAX_S = 120.0
RESTART_BACKOFF_RESET_S = 300.0
SHUTDOWN_GRACE_SECONDS = 15.0
# The public testnet RPC answers bursts of storage scans with "RPC work limit
# exceeded". A single blip must not mark a job failed and block its dependents.
RETRY_BACKOFF_S = 20.0

LOG_DIR = Path("scripts/testing/logs")
LOG_DIR.mkdir(parents=True, exist_ok=True)

REQUIRED_SCHEMA_OBJECTS = (
    "default.block_info",
    "default.dynamic_info_all_subnets",
    "default.staking_events_all_subnets",
    "raw.events_processed_v3",
    "raw.metagraphs",
    "raw.runtime_versions",
    "raw.unique_addresses",
    "raw.validator_identity",
    "serving.subnet_identity",
)

_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class JobStatus(str, Enum):
    SUCCESS = "success"
    EMPTY_EXPECTED = "empty_expected"
    BLOCKED = "blocked"
    FAILED = "failed"
    NO_PROGRESS = "no_progress"
    SKIPPED = "skipped"
    # A supervised continuous job that exited and is inside its restart backoff.
    # The process is expected to come back, and any data it already produced is
    # still in ClickHouse, so dependents must not treat this as a hard failure.
    RESTARTING = "restarting"


# A dependency is satisfied when it produced its data (SUCCESS / EMPTY_EXPECTED)
# or is a continuous stream between restarts (RESTARTING). Every other status
# means the dependency has not delivered and dependents must stay blocked.
ACCEPTED_DEPENDENCY_STATUSES = frozenset(
    {JobStatus.SUCCESS, JobStatus.EMPTY_EXPECTED, JobStatus.RESTARTING}
)

# A one-shot bootstrap seed is done only once it has actually produced data.
# RESTARTING never applies to seeds, so it is intentionally excluded here.
SEED_TERMINAL_SUCCESS_STATUSES = frozenset(
    {JobStatus.SUCCESS, JobStatus.EMPTY_EXPECTED}
)


def log(message: str) -> None:
    print(f"[{datetime.now(UTC).isoformat()}] {message}", flush=True)


def bootstrap_retry_seconds() -> float:
    """Cadence for re-checking work that has not run yet.

    Shared by the bootstrap seed retry loop and by recurring jobs still BLOCKED
    on prerequisites, so a revived dependency is picked up on the same short
    interval instead of after a full (up to multi-hour) job interval.
    """
    return float(os.getenv("TESTNET_ETL_BOOTSTRAP_RETRY_INTERVAL", "60"))


def secure_clickhouse() -> bool:
    return os.getenv("CLICKHOUSE_SECURE", "0").strip().lower() in {
        "1",
        "true",
        "yes",
    }


async def create_clickhouse_client():
    return await clickhouse_connect.get_async_client(
        host=os.getenv("CLICKHOUSE_HOST", "localhost"),
        port=int(os.getenv("CLICKHOUSE_PORT", "8123")),
        username=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", ""),
        secure=secure_clickhouse(),
    )


def split_table_name(table: str) -> tuple[str, str]:
    parts = table.split(".")
    if len(parts) != 2 or not all(_IDENTIFIER.fullmatch(part) for part in parts):
        raise ValueError(f"Unsafe ClickHouse table identifier: {table}")
    return parts[0], parts[1]


async def table_exists(client, table: str) -> bool:
    database, name = split_table_name(table)
    result = await client.query(
        """
        SELECT count()
        FROM system.tables
        WHERE database = %(database)s AND name = %(name)s
        """,
        parameters={"database": database, "name": name},
    )
    return int(result.result_rows[0][0]) == 1


async def table_count(table: str) -> int:
    database, name = split_table_name(table)
    client = await create_clickhouse_client()
    try:
        if not await table_exists(client, table):
            raise RuntimeError(f"Required table does not exist: {table}")
        result = await client.query(
            f"SELECT count() FROM `{database}`.`{name}`"  # noqa: S608
        )
        return int(result.result_rows[0][0])
    finally:
        await client.close()


async def scalar_query(sql: str) -> int:
    client = await create_clickhouse_client()
    try:
        result = await client.query(sql)
        return int(result.result_rows[0][0])
    finally:
        await client.close()


async def clickhouse_health() -> tuple[bool, str]:
    client = None
    try:
        client = await create_clickhouse_client()
        result = await client.query("SELECT 1")
        if not result.result_rows or int(result.result_rows[0][0]) != 1:
            return False, "SELECT 1 returned an unexpected result"

        missing = [
            table
            for table in REQUIRED_SCHEMA_OBJECTS
            if not await table_exists(client, table)
        ]
        if missing:
            return False, f"schema is missing: {', '.join(missing)}"
        return (
            True,
            f"schema ready ({len(REQUIRED_SCHEMA_OBJECTS)}/{len(REQUIRED_SCHEMA_OBJECTS)})",
        )
    except Exception as error:
        return False, f"{type(error).__name__}: {error}"
    finally:
        if client is not None:
            await client.close()


async def wait_for_clickhouse(stop_event: asyncio.Event) -> bool:
    timeout = float(os.getenv("TESTNET_ETL_CH_READY_TIMEOUT", "120"))
    interval = float(os.getenv("TESTNET_ETL_CH_RETRY_INTERVAL", "2"))
    deadline = time.monotonic() + timeout
    attempt = 0

    while not stop_event.is_set():
        attempt += 1
        ready, detail = await clickhouse_health()
        if ready:
            log(f"[clickhouse] ready: {detail}")
            return True
        remaining = max(0.0, deadline - time.monotonic())
        if remaining <= 0:
            log(f"[clickhouse] timeout after {attempt} attempts: {detail}")
            return False
        log(
            f"[clickhouse] waiting: {detail}; "
            f"retry {attempt} in {min(interval, remaining):.0f}s"
        )
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=min(interval, remaining))
        except TimeoutError:
            pass
    return False


class Scheduler:
    def __init__(self, profile: str) -> None:
        self.profile = profile
        self.jobs = jobs_for_profile(profile)
        self.stop_event = asyncio.Event()
        self.tasks: list[asyncio.Task] = []
        self.processes: dict[int, asyncio.subprocess.Process] = {}
        self.statuses: dict[str, JobStatus] = {}
        self.job_locks = {job.name: asyncio.Lock() for job in self.jobs}

    def request_stop(self) -> None:
        if self.stop_event.is_set():
            return
        log("[etl] stop requested")
        self.stop_event.set()
        asyncio.create_task(self.terminate_processes())

    async def terminate_process(self, proc: asyncio.subprocess.Process) -> None:
        if proc.returncode is not None:
            return
        with suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGTERM)
        try:
            await asyncio.wait_for(proc.wait(), timeout=SHUTDOWN_GRACE_SECONDS)
        except TimeoutError:
            with suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            with suppress(ProcessLookupError):
                await proc.wait()

    async def terminate_processes(self) -> None:
        await asyncio.gather(
            *(self.terminate_process(proc) for proc in tuple(self.processes.values())),
            return_exceptions=True,
        )

    async def run_command(self, job: JobSpec, timeout: int | None) -> int:
        command = (sys.executable, *job.command)
        log_path = LOG_DIR / f"py_{job.module.replace('.', '_')}_{job.name}.log"
        started = time.monotonic()

        with open(log_path, "a+", encoding="utf-8") as log_file:
            log_file.write(
                f"\n\n[{datetime.now(UTC).isoformat()}] Running: {' '.join(command)}\n"
            )
            log_file.flush()
            proc = await asyncio.create_subprocess_exec(
                *command,
                stdout=log_file,
                stderr=log_file,
                start_new_session=True,
            )
            self.processes[proc.pid] = proc
            try:
                if timeout is None:
                    code = await proc.wait()
                else:
                    try:
                        code = await asyncio.wait_for(proc.wait(), timeout=timeout)
                    except TimeoutError:
                        log(f"[etl] timeout: {job.name} exceeded {timeout}s")
                        await self.terminate_process(proc)
                        code = 124
            except asyncio.CancelledError:
                await self.terminate_process(proc)
                raise
            finally:
                self.processes.pop(proc.pid, None)

            duration = time.monotonic() - started
            log_file.write(
                f"[{datetime.now(UTC).isoformat()}] Finished: "
                f"{job.name} (code {code}, {duration:.1f}s)\n"
            )
            log_file.flush()
            return code

    async def missing_nonempty_tables(self, job: JobSpec) -> list[str]:
        missing = []
        for table in job.requires_nonempty_tables:
            try:
                if await table_count(table) == 0:
                    missing.append(table)
            except Exception as error:
                log(f"[etl] table check failed for {table}: {error}")
                missing.append(table)
        return missing

    def missing_env(self, job: JobSpec) -> list[str]:
        return [name for name in job.requires_env if not os.getenv(name)]

    def failed_dependencies(self, job: JobSpec) -> list[str]:
        return [
            dependency
            for dependency in job.depends_on
            if self.statuses.get(dependency) not in ACCEPTED_DEPENDENCY_STATUSES
        ]

    async def unmet_precondition(self, job: JobSpec) -> str | None:
        if not job.precondition_sql:
            return None
        try:
            matches = await scalar_query(job.precondition_sql)
        except Exception as error:
            return f"precondition query failed: {error}"
        if matches > 0:
            return None
        return job.precondition_detail or "precondition query returned no rows"

    def retries_for(self) -> int:
        return max(0, int(os.getenv("TESTNET_ETL_JOB_RETRIES", "2")))

    def timeout_for(self, job: JobSpec) -> int:
        specific = os.getenv(f"TESTNET_ETL_TIMEOUT_{job.name.upper()}")
        if specific:
            return int(specific)
        global_timeout = os.getenv("TESTNET_ETL_JOB_TIMEOUT")
        if global_timeout:
            return int(global_timeout)
        return job.timeout_seconds or 900

    async def execute(self, job: JobSpec, *, bootstrap: bool) -> JobStatus:
        async with self.job_locks[job.name]:
            missing_env = self.missing_env(job)
            if missing_env:
                log(
                    f"[etl] {'bootstrap' if bootstrap else 'periodic'} skip "
                    f"{job.name}: missing env {', '.join(missing_env)}"
                )
                return JobStatus.SKIPPED

            failed_dependencies = self.failed_dependencies(job)
            if failed_dependencies:
                log(
                    f"[etl] {'bootstrap' if bootstrap else 'periodic'} blocked "
                    f"{job.name}: dependencies {', '.join(failed_dependencies)}"
                )
                return JobStatus.BLOCKED

            missing_tables = await self.missing_nonempty_tables(job)
            if missing_tables:
                log(
                    f"[etl] {'bootstrap' if bootstrap else 'periodic'} blocked "
                    f"{job.name}: empty tables {', '.join(missing_tables)}"
                )
                return JobStatus.BLOCKED

            unmet = await self.unmet_precondition(job)
            if unmet:
                log(
                    f"[etl] {'bootstrap' if bootstrap else 'periodic'} blocked "
                    f"{job.name}: {unmet}"
                )
                return JobStatus.BLOCKED

            before = None
            if job.output_table:
                with suppress(Exception):
                    before = await table_count(job.output_table)

            phase = "bootstrap" if bootstrap else "periodic"
            attempts = self.retries_for() + 1
            timeout = self.timeout_for(job)
            for attempt in range(1, attempts + 1):
                # Stop can land during the backoff wait below. Without this
                # guard the next iteration would spawn a fresh process group
                # after request_stop already drained the previous set.
                if self.stop_event.is_set():
                    log(f"[etl] {phase} aborted: {job.name} stop before attempt")
                    return JobStatus.FAILED
                log(f"[etl] {phase} start: {job.name} attempt {attempt}/{attempts}")
                code = await self.run_command(job, timeout)
                if code == 0:
                    break
                if attempt == attempts or self.stop_event.is_set():
                    log(f"[etl] {phase} failed: {job.name} exit={code}")
                    return JobStatus.FAILED
                delay = RETRY_BACKOFF_S * attempt
                log(
                    f"[etl] {phase} retry: {job.name} exit={code}; "
                    f"next attempt in {delay:.0f}s"
                )
                try:
                    await asyncio.wait_for(self.stop_event.wait(), timeout=delay)
                except TimeoutError:
                    pass
                else:
                    log(f"[etl] {phase} aborted: {job.name} stop during retry backoff")
                    return JobStatus.FAILED

            if not job.output_table:
                log(f"[etl] {phase} success: {job.name} exit=0")
                return JobStatus.SUCCESS

            try:
                after = await table_count(job.output_table)
            except Exception as error:
                log(f"[etl] output check failed for {job.name}: {error}")
                return JobStatus.FAILED

            if after == 0:
                status = (
                    JobStatus.EMPTY_EXPECTED
                    if job.allow_empty_output
                    else JobStatus.NO_PROGRESS
                )
            else:
                status = JobStatus.SUCCESS
            log(
                f"[etl] {phase} {status.value}: {job.name} "
                f"rows_before={before} rows_after={after}"
            )
            return status

    async def supervise(self, job: JobSpec) -> None:
        backoff = RESTART_BACKOFF_START_S
        while not self.stop_event.is_set():
            self.statuses[job.name] = JobStatus.SUCCESS
            started = time.monotonic()
            code = await self.run_command(job, timeout=None)
            uptime = time.monotonic() - started
            if self.stop_event.is_set():
                return
            if uptime >= RESTART_BACKOFF_RESET_S:
                backoff = RESTART_BACKOFF_START_S
            # RESTARTING, not FAILED: the process is coming back and the rows it
            # already streamed remain in ClickHouse. Marking it FAILED here would
            # block every depends_on job for the whole backoff window even though
            # their real gate is requires_nonempty_tables, not this status.
            self.statuses[job.name] = JobStatus.RESTARTING
            log(
                f"[etl] continuous job {job.name} exited code={code} "
                f"after {uptime:.0f}s; restart in {backoff:.0f}s"
            )
            try:
                await asyncio.wait_for(self.stop_event.wait(), timeout=backoff)
            except TimeoutError:
                pass
            backoff = min(backoff * 2, RESTART_BACKOFF_MAX_S)

    async def wait_for_data_gate(self) -> bool:
        timeout = float(os.getenv("TESTNET_ETL_DATA_GATE_TIMEOUT", "300"))
        interval = float(os.getenv("TESTNET_ETL_DATA_GATE_INTERVAL", "5"))
        deadline = time.monotonic() + timeout
        while not self.stop_event.is_set():
            try:
                rows = await table_count("default.block_info")
            except Exception as error:
                rows = 0
                detail = str(error)
            else:
                detail = f"default.block_info rows={rows}"
            if rows > 0:
                log(f"[etl] ingestion gate ready: {detail}")
                return True
            remaining = max(0.0, deadline - time.monotonic())
            if remaining <= 0:
                log(f"[etl] ingestion gate timeout: {detail}")
                return False
            log(f"[etl] ingestion gate waiting: {detail}")
            try:
                await asyncio.wait_for(
                    self.stop_event.wait(), timeout=min(interval, remaining)
                )
            except TimeoutError:
                pass
        return False

    async def bootstrap_retry_runner(self, job: JobSpec) -> None:
        """Re-run a one-shot bootstrap seed until it delivers or we stop.

        A BOOTSTRAP job executes once in the sequential pass and, unlike a
        SCHEDULED job, gets no recurring runner. If that single attempt is
        BLOCKED (its prerequisites had not filled yet) or FAILED (a transient
        RPC/ClickHouse blip), the stale status would block its dependents for
        the whole session. This retries it on a slow loop so it recovers once
        the prerequisites appear.
        """
        interval = bootstrap_retry_seconds()
        while not self.stop_event.is_set():
            try:
                await asyncio.wait_for(self.stop_event.wait(), timeout=interval)
                return
            except TimeoutError:
                pass
            status = await self.execute(job, bootstrap=True)
            self.statuses[job.name] = status
            if status in SEED_TERMINAL_SUCCESS_STATUSES:
                log(f"[etl] bootstrap retry succeeded: {job.name} ({status.value})")
                return

    async def recurring_runner(self, job: JobSpec) -> None:
        interval = job.interval_seconds()
        log(f"[etl] schedule: {job.name} every {interval / 60:g}m")
        while not self.stop_event.is_set():
            # A BLOCKED job never launched: a dependency or gate table was not
            # ready yet. Re-check on the short seed-retry cadence so it starts
            # as soon as bootstrap_retry_runner revives what it waited on,
            # instead of idling a whole interval (up to hours). Every other
            # status means the job actually ran, so it keeps its own interval.
            blocked = self.statuses.get(job.name) is JobStatus.BLOCKED
            delay = bootstrap_retry_seconds() if blocked else interval
            try:
                await asyncio.wait_for(self.stop_event.wait(), timeout=delay)
                return
            except TimeoutError:
                pass
            self.statuses[job.name] = await self.execute(job, bootstrap=False)

    async def bootstrap(self) -> None:
        total = len(self.jobs)
        for index, job in enumerate(self.jobs, start=1):
            if self.stop_event.is_set():
                return
            if job.mode is JobMode.CONTINUOUS:
                log(f"[etl] bootstrap {index:02d}/{total} start: {job.name}")
                self.statuses[job.name] = JobStatus.SUCCESS
                self.tasks.append(asyncio.create_task(self.supervise(job)))
                # Give the continuous process task a chance to spawn before
                # polling its output gate or starting scheduled producers.
                await asyncio.sleep(0)
                if not await self.wait_for_data_gate():
                    # The gate timed out, but supervise() keeps the process
                    # running and may still open it later. RESTARTING (accepted)
                    # instead of FAILED avoids freezing dependents forever on a
                    # merely slow stream; their requires_nonempty_tables gate
                    # still holds them until real rows land.
                    self.statuses[job.name] = JobStatus.RESTARTING
                continue

            log(f"[etl] bootstrap {index:02d}/{total}: {job.name}")
            self.statuses[job.name] = await self.execute(job, bootstrap=True)
            cooldown = float(os.getenv("TESTNET_ETL_RPC_COOLDOWN", "3"))
            if cooldown > 0 and index < total:
                try:
                    await asyncio.wait_for(self.stop_event.wait(), timeout=cooldown)
                except TimeoutError:
                    pass

    def report(self) -> None:
        counts = {
            status: sum(value is status for value in self.statuses.values())
            for status in JobStatus
        }
        degraded = any(
            counts[status] > 0
            for status in (
                JobStatus.BLOCKED,
                JobStatus.FAILED,
                JobStatus.NO_PROGRESS,
            )
        )
        summary = " ".join(f"{status.value}={counts[status]}" for status in JobStatus)
        log(
            f"[etl] bootstrap complete: {'DEGRADED' if degraded else 'READY'} "
            f"profile={self.profile} {summary}"
        )

    async def drop_api_cache(self) -> None:
        """Clear memcached once the first data pass is done.

        The API caches responses for a couple of minutes. Anything requested
        while the tables were still empty (every refreshable view starts empty
        on a fresh volume) would otherwise keep serving an empty subnet list
        long after the data landed.
        """
        try:
            import aiomcache

            client = aiomcache.Client(
                os.getenv("MEMCACHED_HOST", "localhost"),
                int(os.getenv("MEMCACHED_PORT", "11211")),
            )
            try:
                await client.flush_all()
            finally:
                await client.close()
            log("[etl] cleared API response cache")
        except Exception as error:
            log(f"[etl] could not clear API response cache: {error}")

    async def run(self) -> int:
        if not await wait_for_clickhouse(self.stop_event):
            return 1
        log(
            f"[etl] starting sequential bootstrap profile={self.profile}; "
            "recurring intervals are disabled until it completes"
        )
        await self.bootstrap()
        if self.stop_event.is_set():
            await self.shutdown()
            return 0

        self.report()
        await self.drop_api_cache()
        for job in self.jobs:
            if job.mode is JobMode.SCHEDULED:
                self.tasks.append(asyncio.create_task(self.recurring_runner(job)))
            elif (
                job.mode is JobMode.BOOTSTRAP
                and self.statuses.get(job.name) not in SEED_TERMINAL_SUCCESS_STATUSES
            ):
                self.tasks.append(asyncio.create_task(self.bootstrap_retry_runner(job)))
        await self.stop_event.wait()
        await self.shutdown()
        return 0

    async def shutdown(self) -> None:
        log("[etl] shutting down scheduler and subprocesses")
        self.stop_event.set()
        for task in self.tasks:
            task.cancel()
        await self.terminate_processes()
        try:
            await asyncio.wait_for(
                asyncio.gather(*self.tasks, return_exceptions=True),
                timeout=SHUTDOWN_GRACE_SECONDS,
            )
        except TimeoutError:
            log("[etl] shutdown timeout; remaining tasks were cancelled")
        log("[etl] scheduler stopped")


async def main() -> int:
    profile = os.getenv("TESTNET_ETL_PROFILE", "full").strip().lower()
    scheduler = Scheduler(profile)
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        with suppress(NotImplementedError):
            loop.add_signal_handler(sig, scheduler.request_stop)
    return await scheduler.run()


if __name__ == "__main__":
    try:
        raise SystemExit(asyncio.run(main()))
    except KeyboardInterrupt:
        raise SystemExit(0) from None
