from __future__ import annotations

import asyncio
import sys
import types
from pathlib import Path

import pytest

from scripts.testing import data_render_testnet as scheduler_module
from scripts.testing.data_render_testnet import JobStatus, Scheduler
from scripts.testing.seed_testnet_etl import require_testnet
from scripts.testing.testnet_etl_jobs import (
    COVERED_BY_WEBSOCKET,
    JOBS,
    JobMode,
    JobSpec,
    jobs_for_profile,
    validate_manifest,
)


def test_manifest_has_unique_dependency_ordered_jobs() -> None:
    validate_manifest()
    positions = {job.name: index for index, job in enumerate(JOBS)}

    assert len(positions) == len(JOBS)
    for job in JOBS:
        assert all(
            positions[dependency] < positions[job.name] for dependency in job.depends_on
        )


def test_every_manifest_module_exists() -> None:
    root = Path(__file__).parents[2]
    for job in JOBS:
        module_path = root / f"{job.module.replace('.', '/')}.py"
        assert module_path.exists(), f"Missing module for {job.name}: {module_path}"


def test_websocket_covered_modules_exist_and_do_not_overlap_jobs() -> None:
    root = Path(__file__).parents[2]
    for module in COVERED_BY_WEBSOCKET:
        module_path = root / f"{module.replace('.', '/')}.py"
        assert module_path.exists(), f"Missing websocket-owned module: {module_path}"

    scheduled = {job.module for job in JOBS}
    assert scheduled.isdisjoint(COVERED_BY_WEBSOCKET)


def test_minimal_profile_is_strict_subset_of_full() -> None:
    minimal = {job.name for job in jobs_for_profile("minimal")}
    full = {job.name for job in jobs_for_profile("full")}

    assert minimal < full
    assert "websocket_insertion" in minimal
    assert "inserter_balance" not in minimal
    assert "inserter_balance" in full


def test_invalid_profile_is_rejected() -> None:
    with pytest.raises(ValueError, match="minimal.*full"):
        jobs_for_profile("everything")


def test_seed_commands_are_explicit() -> None:
    jobs = {job.name: job for job in JOBS}

    assert jobs["seed_runtime_version"].command[-1] == "runtime"
    assert jobs["seed_balance"].command[-1] == "balance"


def test_global_and_job_timeout_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    scheduler = Scheduler("minimal")
    job = next(job for job in scheduler.jobs if job.name == "updater_runtime_version")
    monkeypatch.delenv("TESTNET_ETL_JOB_TIMEOUT", raising=False)
    monkeypatch.delenv("TESTNET_ETL_TIMEOUT_UPDATER_RUNTIME_VERSION", raising=False)

    assert scheduler.timeout_for(job) == job.timeout_seconds
    monkeypatch.setenv("TESTNET_ETL_JOB_TIMEOUT", "42")
    assert scheduler.timeout_for(job) == 42
    monkeypatch.setenv("TESTNET_ETL_TIMEOUT_UPDATER_RUNTIME_VERSION", "17")
    assert scheduler.timeout_for(job) == 17


def test_non_testnet_seed_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RPC_ENDPOINT", "wss://lite.sub.latent.to:443")
    monkeypatch.delenv("ALLOW_NON_TESTNET_RPC", raising=False)

    with pytest.raises(RuntimeError, match="non-testnet"):
        require_testnet()


@pytest.mark.asyncio
async def test_clickhouse_wait_logs_waiting_then_ready(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    results = iter(
        [
            (False, "connection refused"),
            (True, "schema ready (9/9)"),
        ]
    )

    async def fake_health() -> tuple[bool, str]:
        return next(results)

    monkeypatch.setattr(scheduler_module, "clickhouse_health", fake_health)
    monkeypatch.setenv("TESTNET_ETL_CH_READY_TIMEOUT", "1")
    monkeypatch.setenv("TESTNET_ETL_CH_RETRY_INTERVAL", "0.001")

    assert await scheduler_module.wait_for_clickhouse(asyncio.Event())
    output = capsys.readouterr().out
    assert "[clickhouse] waiting: connection refused" in output
    assert "[clickhouse] ready: schema ready (9/9)" in output


@pytest.mark.asyncio
async def test_clickhouse_timeout_prevents_readiness(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def never_ready() -> tuple[bool, str]:
        return False, "still unavailable"

    monkeypatch.setattr(scheduler_module, "clickhouse_health", never_ready)
    monkeypatch.setenv("TESTNET_ETL_CH_READY_TIMEOUT", "0.002")
    monkeypatch.setenv("TESTNET_ETL_CH_RETRY_INTERVAL", "0.001")

    assert not await scheduler_module.wait_for_clickhouse(asyncio.Event())


@pytest.mark.asyncio
async def test_bootstrap_runs_non_continuous_jobs_sequentially(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    scheduler.jobs = (
        JobSpec(
            "first",
            "scripts.testing.seed_testnet_etl",
            JobMode.BOOTSTRAP,
            frozenset({"minimal"}),
        ),
        JobSpec(
            "stream",
            "etl.python.websocket_insertion",
            JobMode.CONTINUOUS,
            frozenset({"minimal"}),
        ),
        JobSpec(
            "second",
            "etl.python.updater_validator_identity",
            JobMode.SCHEDULED,
            frozenset({"minimal"}),
            interval_minutes=1,
            depends_on=("stream",),
        ),
        JobSpec(
            "third",
            "etl.python.inserter_metagraphs",
            JobMode.SCHEDULED,
            frozenset({"minimal"}),
            interval_minutes=1,
            depends_on=("second",),
        ),
    )
    scheduler.job_locks = {job.name: asyncio.Lock() for job in scheduler.jobs}
    calls: list[str] = []
    active = 0

    async def fake_execute(job: JobSpec, *, bootstrap: bool) -> JobStatus:
        nonlocal active
        assert bootstrap
        assert active == 0
        active += 1
        calls.append(job.name)
        await asyncio.sleep(0)
        active -= 1
        return JobStatus.SUCCESS

    async def fake_supervise(job: JobSpec) -> None:
        calls.append(job.name)

    async def fake_gate() -> bool:
        return True

    monkeypatch.setattr(scheduler, "execute", fake_execute)
    monkeypatch.setattr(scheduler, "supervise", fake_supervise)
    monkeypatch.setattr(scheduler, "wait_for_data_gate", fake_gate)
    monkeypatch.setenv("TESTNET_ETL_RPC_COOLDOWN", "0")

    await scheduler.bootstrap()
    await asyncio.gather(*scheduler.tasks)

    assert calls == ["first", "stream", "second", "third"]


@pytest.mark.asyncio
async def test_failed_dependency_blocks_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    job = JobSpec(
        "dependent",
        "etl.python.transformer_all_subnets",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=1,
        depends_on=("upstream",),
    )
    scheduler.job_locks[job.name] = asyncio.Lock()
    scheduler.statuses["upstream"] = JobStatus.FAILED

    async def must_not_run(*args, **kwargs):
        raise AssertionError("blocked job was executed")

    monkeypatch.setattr(scheduler, "run_command", must_not_run)

    assert await scheduler.execute(job, bootstrap=True) is JobStatus.BLOCKED


@pytest.mark.asyncio
async def test_missing_integration_key_is_skipped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("full")
    job = next(job for job in scheduler.jobs if job.name == "inserter_tao_coin_metrics")
    monkeypatch.delenv("COINMARKETCAP_API_KEY", raising=False)

    assert await scheduler.execute(job, bootstrap=True) is JobStatus.SKIPPED


@pytest.mark.asyncio
async def test_exit_zero_with_empty_required_output_is_no_progress(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    job = JobSpec(
        "producer",
        "etl.python.updater_validator_identity",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=1,
        output_table="raw.validator_identity",
    )
    scheduler.job_locks[job.name] = asyncio.Lock()

    async def empty_table(table: str) -> int:
        assert table == "raw.validator_identity"
        return 0

    async def successful_command(job: JobSpec, timeout: int | None) -> int:
        return 0

    monkeypatch.setattr(scheduler_module, "table_count", empty_table)
    monkeypatch.setattr(scheduler, "run_command", successful_command)

    assert await scheduler.execute(job, bootstrap=True) is JobStatus.NO_PROGRESS


@pytest.mark.asyncio
async def test_unmet_precondition_blocks_without_running(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    job = next(job for job in scheduler.jobs if job.name == "updater_runtime_version")
    assert job.precondition_sql is not None

    async def no_code_updated(sql: str) -> int:
        assert "CodeUpdated" in sql
        return 0

    async def must_not_run(*args, **kwargs):
        raise AssertionError("job ran despite an unmet precondition")

    monkeypatch.setattr(scheduler_module, "scalar_query", no_code_updated)
    monkeypatch.setattr(scheduler, "run_command", must_not_run)
    scheduler.statuses["seed_runtime_version"] = JobStatus.SUCCESS
    scheduler.statuses["websocket_insertion"] = JobStatus.SUCCESS

    assert await scheduler.execute(job, bootstrap=True) is JobStatus.BLOCKED


@pytest.mark.asyncio
async def test_met_precondition_allows_run(monkeypatch: pytest.MonkeyPatch) -> None:
    scheduler = Scheduler("minimal")
    job = next(job for job in scheduler.jobs if job.name == "updater_runtime_version")

    async def has_code_updated(sql: str) -> int:
        return 3

    async def successful_command(job: JobSpec, timeout: int | None) -> int:
        return 0

    async def rows(table: str) -> int:
        return 5

    monkeypatch.setattr(scheduler_module, "scalar_query", has_code_updated)
    monkeypatch.setattr(scheduler_module, "table_count", rows)
    monkeypatch.setattr(scheduler, "run_command", successful_command)
    scheduler.statuses["seed_runtime_version"] = JobStatus.SUCCESS
    scheduler.statuses["websocket_insertion"] = JobStatus.SUCCESS

    assert await scheduler.execute(job, bootstrap=True) is JobStatus.SUCCESS


@pytest.mark.asyncio
async def test_transient_failure_is_retried_then_succeeds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    job = JobSpec(
        "flaky",
        "etl.python.inserter_root_apy",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=1,
        output_table="serving.root_validator_apy",
    )
    scheduler.job_locks[job.name] = asyncio.Lock()
    codes = iter([1, 0])
    attempts = 0

    async def flaky_command(job: JobSpec, timeout: int | None) -> int:
        nonlocal attempts
        attempts += 1
        return next(codes)

    async def rows(table: str) -> int:
        return 7

    monkeypatch.setattr(scheduler, "run_command", flaky_command)
    monkeypatch.setattr(scheduler_module, "table_count", rows)
    monkeypatch.setattr(scheduler_module, "RETRY_BACKOFF_S", 0.001)
    monkeypatch.setenv("TESTNET_ETL_JOB_RETRIES", "2")

    assert await scheduler.execute(job, bootstrap=True) is JobStatus.SUCCESS
    assert attempts == 2


@pytest.mark.asyncio
async def test_retries_are_bounded_before_failing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    job = JobSpec(
        "always_broken",
        "etl.python.inserter_basket_stats",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=1,
    )
    scheduler.job_locks[job.name] = asyncio.Lock()
    attempts = 0

    async def failing_command(job: JobSpec, timeout: int | None) -> int:
        nonlocal attempts
        attempts += 1
        return 1

    monkeypatch.setattr(scheduler, "run_command", failing_command)
    monkeypatch.setattr(scheduler_module, "RETRY_BACKOFF_S", 0.001)
    monkeypatch.setenv("TESTNET_ETL_JOB_RETRIES", "2")

    assert await scheduler.execute(job, bootstrap=True) is JobStatus.FAILED
    assert attempts == 3


@pytest.mark.asyncio
async def test_stop_event_aborts_remaining_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    job = JobSpec(
        "interrupted",
        "etl.python.inserter_basket_stats",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=1,
    )
    scheduler.job_locks[job.name] = asyncio.Lock()
    attempts = 0

    async def failing_command(job: JobSpec, timeout: int | None) -> int:
        nonlocal attempts
        attempts += 1
        scheduler.stop_event.set()
        return 1

    monkeypatch.setattr(scheduler, "run_command", failing_command)
    monkeypatch.setenv("TESTNET_ETL_JOB_RETRIES", "5")

    assert await scheduler.execute(job, bootstrap=True) is JobStatus.FAILED
    assert attempts == 1


@pytest.mark.asyncio
async def test_stop_during_retry_backoff_does_not_respawn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Stop arriving during backoff must not launch another process group."""
    scheduler = Scheduler("minimal")
    job = JobSpec(
        "backoff_interrupt",
        "etl.python.inserter_basket_stats",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=1,
    )
    scheduler.job_locks[job.name] = asyncio.Lock()
    attempts = 0

    async def failing_command(job: JobSpec, timeout: int | None) -> int:
        nonlocal attempts
        attempts += 1
        return 1

    real_wait_for = asyncio.wait_for

    async def wait_for_and_stop(awaitable, timeout=None):
        scheduler.stop_event.set()
        return await real_wait_for(awaitable, timeout=timeout)

    monkeypatch.setattr(scheduler, "run_command", failing_command)
    monkeypatch.setattr(scheduler_module.asyncio, "wait_for", wait_for_and_stop)
    monkeypatch.setenv("TESTNET_ETL_JOB_RETRIES", "5")

    assert await scheduler.execute(job, bootstrap=True) is JobStatus.FAILED
    assert attempts == 1


@pytest.mark.asyncio
async def test_api_cache_is_dropped_after_bootstrap(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    scheduler = Scheduler("minimal")
    scheduler.jobs = ()
    flushed = False
    closed = False

    class FakeClient:
        def __init__(self, host: str, port: int) -> None:
            assert port == 11211

        async def flush_all(self) -> None:
            nonlocal flushed
            flushed = True

        async def close(self) -> None:
            nonlocal closed
            closed = True

    monkeypatch.setitem(
        sys.modules, "aiomcache", types.SimpleNamespace(Client=FakeClient)
    )
    monkeypatch.delenv("MEMCACHED_PORT", raising=False)

    await scheduler.drop_api_cache()

    assert flushed and closed
    assert "cleared API response cache" in capsys.readouterr().out


@pytest.mark.asyncio
async def test_api_cache_failure_does_not_break_bootstrap(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    scheduler = Scheduler("minimal")

    class ExplodingClient:
        def __init__(self, host: str, port: int) -> None:
            raise OSError("memcached unreachable")

    monkeypatch.setitem(
        sys.modules, "aiomcache", types.SimpleNamespace(Client=ExplodingClient)
    )

    await scheduler.drop_api_cache()

    assert "could not clear API response cache" in capsys.readouterr().out


def test_testnet_requirements_cover_undeclared_etl_imports() -> None:
    root = Path(__file__).parents[2]
    extras = (root / "scripts/testing/requirements-testnet.txt").read_text()
    etl_requirements = (root / "etl/python/requirements.txt").read_text()
    emissions = (root / "etl/python/inserter_emissions.py").read_text()

    assert "from asyncstdlib import" in emissions
    assert "asyncstdlib" not in etl_requirements
    assert "asyncstdlib==" in extras


@pytest.mark.asyncio
async def test_supervise_uses_restarting_status_during_backoff(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    stream = JobSpec(
        "stream",
        "etl.python.websocket_insertion",
        JobMode.CONTINUOUS,
        frozenset({"minimal"}),
    )
    scheduler.job_locks[stream.name] = asyncio.Lock()
    monkeypatch.setattr(scheduler_module, "RESTART_BACKOFF_START_S", 5.0)
    monkeypatch.setattr(scheduler_module, "RESTART_BACKOFF_MAX_S", 5.0)
    calls = 0

    async def transient_then_block(job: JobSpec, timeout: int | None) -> int:
        nonlocal calls
        calls += 1
        if calls == 1:
            return 1
        await scheduler.stop_event.wait()
        return 0

    monkeypatch.setattr(scheduler, "run_command", transient_then_block)

    task = asyncio.create_task(scheduler.supervise(stream))
    await asyncio.sleep(0.02)

    assert scheduler.statuses["stream"] is JobStatus.RESTARTING
    dependent = JobSpec(
        "dependent",
        "etl.python.transformer_all_subnets",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=1,
        depends_on=("stream",),
    )
    assert scheduler.failed_dependencies(dependent) == []

    scheduler.stop_event.set()
    await asyncio.wait_for(task, timeout=1)


@pytest.mark.asyncio
async def test_data_gate_timeout_leaves_stream_restarting_not_failed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    scheduler.jobs = (
        JobSpec(
            "stream",
            "etl.python.websocket_insertion",
            JobMode.CONTINUOUS,
            frozenset({"minimal"}),
        ),
    )
    scheduler.job_locks = {job.name: asyncio.Lock() for job in scheduler.jobs}

    async def blocking_supervise(job: JobSpec) -> None:
        await scheduler.stop_event.wait()

    async def timed_out_gate() -> bool:
        return False

    monkeypatch.setattr(scheduler, "supervise", blocking_supervise)
    monkeypatch.setattr(scheduler, "wait_for_data_gate", timed_out_gate)
    monkeypatch.setenv("TESTNET_ETL_RPC_COOLDOWN", "0")

    await scheduler.bootstrap()

    assert scheduler.statuses["stream"] is JobStatus.RESTARTING
    scheduler.stop_event.set()
    await asyncio.gather(*scheduler.tasks, return_exceptions=True)


@pytest.mark.asyncio
async def test_blocked_bootstrap_seed_is_retried_until_it_succeeds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("full")
    seed = next(job for job in scheduler.jobs if job.name == "seed_balance")
    scheduler.statuses["seed_balance"] = JobStatus.BLOCKED
    outcomes = iter([JobStatus.BLOCKED, JobStatus.SUCCESS])
    attempts = 0

    async def fake_execute(job: JobSpec, *, bootstrap: bool) -> JobStatus:
        nonlocal attempts
        assert bootstrap
        attempts += 1
        return next(outcomes)

    monkeypatch.setattr(scheduler, "execute", fake_execute)
    monkeypatch.setenv("TESTNET_ETL_BOOTSTRAP_RETRY_INTERVAL", "0.001")

    await asyncio.wait_for(scheduler.bootstrap_retry_runner(seed), timeout=1)

    assert attempts == 2
    assert scheduler.statuses["seed_balance"] is JobStatus.SUCCESS


@pytest.mark.asyncio
async def test_bootstrap_retry_aborts_on_shutdown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("full")
    seed = next(job for job in scheduler.jobs if job.name == "seed_balance")
    scheduler.statuses["seed_balance"] = JobStatus.FAILED
    attempts = 0

    async def fake_execute(job: JobSpec, *, bootstrap: bool) -> JobStatus:
        nonlocal attempts
        attempts += 1
        return JobStatus.FAILED

    monkeypatch.setattr(scheduler, "execute", fake_execute)
    monkeypatch.setenv("TESTNET_ETL_BOOTSTRAP_RETRY_INTERVAL", "0.001")
    scheduler.stop_event.set()

    await asyncio.wait_for(scheduler.bootstrap_retry_runner(seed), timeout=1)

    assert attempts == 0


@pytest.mark.asyncio
async def test_run_schedules_retry_only_for_unfinished_bootstrap_jobs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("full")

    async def ready(_: asyncio.Event) -> bool:
        return True

    async def fake_bootstrap() -> None:
        scheduler.statuses["seed_balance"] = JobStatus.BLOCKED
        scheduler.statuses["seed_runtime_version"] = JobStatus.SUCCESS

    async def noop_cache() -> None:
        return None

    async def instant_recurring(job: JobSpec) -> None:
        return None

    retried: list[str] = []

    async def fake_retry(job: JobSpec) -> None:
        retried.append(job.name)
        scheduler.stop_event.set()

    monkeypatch.setattr(scheduler_module, "wait_for_clickhouse", ready)
    monkeypatch.setattr(scheduler, "bootstrap", fake_bootstrap)
    monkeypatch.setattr(scheduler, "drop_api_cache", noop_cache)
    monkeypatch.setattr(scheduler, "recurring_runner", instant_recurring)
    monkeypatch.setattr(scheduler, "bootstrap_retry_runner", fake_retry)

    assert await asyncio.wait_for(scheduler.run(), timeout=1) == 0
    assert "seed_balance" in retried
    assert "seed_runtime_version" not in retried


@pytest.mark.asyncio
async def test_recurring_runner_sleeps_before_first_execution(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = Scheduler("minimal")
    job = JobSpec(
        "delayed",
        "etl.python.updater_validator_identity",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=0.001,
    )
    calls = 0

    async def fake_execute(job: JobSpec, *, bootstrap: bool) -> JobStatus:
        nonlocal calls
        assert not bootstrap
        calls += 1
        scheduler.stop_event.set()
        return JobStatus.SUCCESS

    monkeypatch.setattr(scheduler, "execute", fake_execute)
    task = asyncio.create_task(scheduler.recurring_runner(job))
    await asyncio.sleep(0.01)
    assert calls == 0
    await asyncio.wait_for(task, timeout=0.2)
    assert calls == 1


@pytest.mark.asyncio
async def test_recurring_runner_rechecks_blocked_job_on_short_cadence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A job left BLOCKED by bootstrap must not idle a full interval; it re-checks
    # on the short seed-retry cadence so it starts as soon as its prerequisites
    # appear.
    monkeypatch.setenv("TESTNET_ETL_BOOTSTRAP_RETRY_INTERVAL", "0.001")
    scheduler = Scheduler("minimal")
    job = JobSpec(
        "delayed",
        "etl.python.updater_validator_identity",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=60,
    )
    scheduler.statuses[job.name] = JobStatus.BLOCKED
    calls = 0

    async def fake_execute(job: JobSpec, *, bootstrap: bool) -> JobStatus:
        nonlocal calls
        assert not bootstrap
        calls += 1
        scheduler.stop_event.set()
        return JobStatus.SUCCESS

    monkeypatch.setattr(scheduler, "execute", fake_execute)
    task = asyncio.create_task(scheduler.recurring_runner(job))
    # The 60m interval would time this out; the short cadence must finish it.
    await asyncio.wait_for(task, timeout=0.5)
    assert calls == 1


@pytest.mark.asyncio
async def test_recurring_runner_keeps_interval_for_a_job_that_ran(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # NO_PROGRESS means the job actually ran, so it keeps its own interval
    # rather than being polled on the short cadence.
    monkeypatch.setenv("TESTNET_ETL_BOOTSTRAP_RETRY_INTERVAL", "0.001")
    scheduler = Scheduler("minimal")
    job = JobSpec(
        "delayed",
        "etl.python.updater_validator_identity",
        JobMode.SCHEDULED,
        frozenset({"minimal"}),
        interval_minutes=60,
    )
    scheduler.statuses[job.name] = JobStatus.NO_PROGRESS
    calls = 0

    async def fake_execute(job: JobSpec, *, bootstrap: bool) -> JobStatus:
        nonlocal calls
        calls += 1
        scheduler.stop_event.set()
        return JobStatus.SUCCESS

    monkeypatch.setattr(scheduler, "execute", fake_execute)
    task = asyncio.create_task(scheduler.recurring_runner(job))
    await asyncio.sleep(0.02)
    assert calls == 0
    scheduler.stop_event.set()
    await asyncio.wait_for(task, timeout=0.2)
    assert calls == 0
