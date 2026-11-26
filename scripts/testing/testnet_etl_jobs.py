"""Declarative job manifest for the local testnet ETL scheduler.

Only orchestration policy belongs here. Production ETL modules remain
independent and unchanged.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from enum import Enum


class JobMode(str, Enum):
    BOOTSTRAP = "bootstrap"
    CONTINUOUS = "continuous"
    SCHEDULED = "scheduled"


@dataclass(frozen=True)
class JobSpec:
    name: str
    module: str
    mode: JobMode
    profiles: frozenset[str]
    interval_minutes: float | None = None
    depends_on: tuple[str, ...] = ()
    requires_nonempty_tables: tuple[str, ...] = ()
    requires_env: tuple[str, ...] = ()
    # Scalar count query that must return > 0 before the job may run. Used when
    # "table has rows" is too coarse a precondition.
    precondition_sql: str | None = None
    precondition_detail: str | None = None
    output_table: str | None = None
    allow_empty_output: bool = False
    timeout_seconds: int | None = None
    args: tuple[str, ...] = ()

    @property
    def command(self) -> tuple[str, ...]:
        return ("-m", self.module, *self.args)

    def enabled_for(self, profile: str) -> bool:
        return profile in self.profiles

    def interval_seconds(self) -> float:
        env_name = f"TESTNET_ETL_INTERVAL_{self.name.upper()}"
        minutes = float(os.getenv(env_name, str(self.interval_minutes)))
        if minutes <= 0:
            raise ValueError(f"{env_name} must be greater than zero")
        return minutes * 60


MINIMAL = frozenset({"minimal", "full"})
FULL = frozenset({"full"})


# Manifest order is the strict first-run order. Dependencies are also checked
# at runtime so a future reordering cannot silently violate the DAG.
JOBS: tuple[JobSpec, ...] = (
    JobSpec(
        name="seed_runtime_version",
        module="scripts.testing.seed_testnet_etl",
        mode=JobMode.BOOTSTRAP,
        profiles=MINIMAL,
        output_table="raw.runtime_versions",
        timeout_seconds=120,
        args=("runtime",),
    ),
    JobSpec(
        name="websocket_insertion",
        module="etl.python.websocket_insertion",
        mode=JobMode.CONTINUOUS,
        profiles=MINIMAL,
    ),
    JobSpec(
        name="updater_validator_identity",
        module="etl.python.updater_validator_identity",
        mode=JobMode.SCHEDULED,
        profiles=MINIMAL,
        interval_minutes=60,
        output_table="raw.validator_identity",
        timeout_seconds=300,
    ),
    JobSpec(
        name="inserter_tao_coin_metrics",
        module="etl.python.inserter_tao_coin_metrics",
        mode=JobMode.SCHEDULED,
        profiles=MINIMAL,
        interval_minutes=5,
        requires_env=("COINMARKETCAP_API_KEY",),
        output_table="serving.tao_coin_metrics",
        allow_empty_output=True,
        timeout_seconds=180,
    ),
    JobSpec(
        name="inserter_metagraphs",
        module="etl.python.inserter_metagraphs",
        mode=JobMode.SCHEDULED,
        profiles=MINIMAL,
        interval_minutes=35,
        depends_on=("websocket_insertion",),
        requires_nonempty_tables=("default.block_info",),
        output_table="raw.metagraphs",
        timeout_seconds=900,
    ),
    JobSpec(
        name="updater_runtime_version",
        module="etl.python.updater_runtime_version",
        mode=JobMode.SCHEDULED,
        profiles=MINIMAL,
        interval_minutes=360,
        depends_on=("seed_runtime_version", "websocket_insertion"),
        output_table="raw.runtime_versions",
        timeout_seconds=300,
        # The module builds its dataframe from CodeUpdated events and indexes
        # block_hash unconditionally, so a window without a runtime upgrade
        # makes it raise KeyError instead of exiting cleanly. A short local
        # window almost never contains one.
        precondition_sql=(
            "SELECT count() FROM raw.events_processed_v3 "
            "WHERE event_name = 'CodeUpdated'"
        ),
        precondition_detail="no CodeUpdated events in the local block window",
    ),
    JobSpec(
        name="gapfiller_block_info",
        module="etl.python.gapfiller_block_info",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        depends_on=("websocket_insertion",),
        output_table="default.block_info",
        timeout_seconds=600,
    ),
    JobSpec(
        name="gapfiller_dynamic_info",
        module="etl.python.gapfiller_dynamic_info",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=30,
        depends_on=("websocket_insertion",),
        output_table="default.dynamic_info_all_subnets",
        timeout_seconds=600,
    ),
    JobSpec(
        name="gapfiller_staking_events",
        module="etl.python.gapfiller_staking_events",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=30,
        depends_on=("websocket_insertion",),
        output_table="default.staking_events_all_subnets",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="gapfiller_extrinsics_and_events",
        module="etl.python.gapfiller_extrinsics_and_events",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=120,
        depends_on=("seed_runtime_version", "websocket_insertion"),
        output_table="raw.events_processed_v3",
        allow_empty_output=True,
        timeout_seconds=900,
    ),
    JobSpec(
        name="seed_balance",
        module="scripts.testing.seed_testnet_etl",
        mode=JobMode.BOOTSTRAP,
        profiles=FULL,
        depends_on=("websocket_insertion",),
        requires_nonempty_tables=("raw.unique_addresses", "default.block_info"),
        output_table="default.balance",
        timeout_seconds=300,
        args=("balance",),
    ),
    JobSpec(
        name="inserter_validators_stakes",
        module="etl.python.inserter_validators_stakes",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=120,
        depends_on=("updater_validator_identity", "inserter_metagraphs"),
        requires_nonempty_tables=("raw.validator_identity",),
        output_table="raw.validator_stakes",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="inserter_root_apy",
        module="etl.python.inserter_root_apy",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        depends_on=("updater_validator_identity",),
        requires_nonempty_tables=("raw.validator_identity",),
        output_table="serving.root_validator_apy",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="inserter_stake_info",
        module="etl.python.inserter_stake_info",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        depends_on=("websocket_insertion",),
        requires_nonempty_tables=("raw.unique_addresses", "default.block_info"),
        output_table="default.stake_info",
        timeout_seconds=900,
    ),
    JobSpec(
        name="inserter_balance",
        module="etl.python.inserter_balance",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        depends_on=("seed_balance",),
        requires_nonempty_tables=(
            "raw.unique_addresses",
            "default.block_info",
            "default.balance",
        ),
        output_table="default.balance",
        timeout_seconds=900,
    ),
    JobSpec(
        name="updater_allocation",
        module="etl.python.updater_allocation",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=10,
        depends_on=("websocket_insertion",),
        requires_nonempty_tables=("raw.events_processed_v3",),
        output_table="default.stake_allocation",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="updater_allocation_edge_cases",
        module="etl.python.updater_allocation_edge_cases",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=240,
        depends_on=("inserter_metagraphs",),
        requires_nonempty_tables=("raw.metagraphs", "serving.subnet_identity"),
        output_table="default.stake_allocation",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="transformer_all_subnets",
        module="etl.python.transformer_all_subnets",
        mode=JobMode.SCHEDULED,
        profiles=MINIMAL,
        interval_minutes=5,
        depends_on=("websocket_insertion",),
        requires_nonempty_tables=(
            "default.block_info",
            "default.dynamic_info_all_subnets",
            "serving.subnet_identity",
        ),
        output_table="serving.analytics_macro",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="inserter_basket_stats",
        module="etl.python.inserter_basket_stats",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        output_table="serving.basket_stats",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="inserter_basket_pricing",
        module="etl.python.inserter_basket_pricing",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        output_table="serving.basket_pricing",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="inserter_basket_positions",
        module="etl.python.inserter_basket_positions",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        depends_on=("updater_allocation",),
        output_table="serving.basket_positions",
        allow_empty_output=True,
        timeout_seconds=2400,
    ),
    JobSpec(
        name="inserter_emissions",
        module="etl.python.inserter_emissions",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=120,
        depends_on=("websocket_insertion",),
        requires_nonempty_tables=("raw.events_processed_v3",),
        output_table="raw.emissions",
        allow_empty_output=True,
        timeout_seconds=900,
    ),
    JobSpec(
        name="gapfiller_unified_stakes_hourly",
        module="etl.python.gapfiller_unified_stakes_hourly",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=360,
        depends_on=("inserter_tao_coin_metrics",),
        requires_nonempty_tables=(
            "raw.unique_addresses",
            "default.block_info",
            "default.dynamic_info_all_subnets",
            "serving.tao_coin_metrics",
        ),
        output_table="serving.unified_stakes_hourly",
        allow_empty_output=True,
        timeout_seconds=900,
    ),
    JobSpec(
        name="filled_stake_info",
        module="etl.python.filled_stake_info",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        depends_on=("inserter_stake_info",),
        requires_nonempty_tables=("default.stake_info",),
        output_table="serving.filled_stake_info",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="gapfiller_tao_coin_metrics",
        module="etl.python.gapfiller_tao_coin_metrics",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        depends_on=("inserter_tao_coin_metrics",),
        requires_env=("COINMARKETCAP_API_KEY",),
        output_table="serving.tao_coin_metrics",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="updater_fear_greed_index",
        module="etl.python.updater_fear_greed_index",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=360,
        depends_on=("inserter_tao_coin_metrics", "websocket_insertion"),
        requires_env=("COINMARKETCAP_API_KEY",),
        requires_nonempty_tables=(
            "default.dynamic_info_all_subnets",
            "serving.subnet_identity",
        ),
        output_table="serving.fear_greed_index",
        allow_empty_output=True,
        timeout_seconds=600,
    ),
    JobSpec(
        name="price_sustainability",
        module="etl.python.price_sustainability",
        mode=JobMode.SCHEDULED,
        profiles=FULL,
        interval_minutes=60,
        allow_empty_output=True,
        timeout_seconds=600,
    ),
)


# Runnable producers owned by websocket_insertion; launching them separately
# would create competing writers for the same per-block data.
COVERED_BY_WEBSOCKET: tuple[str, ...] = (
    "etl.python.insert_extrinsics_and_events",
    "etl.python.inserter_all_subnets",
    "etl.python.inserter_block_info",
    "etl.python.inserter_sn_id_changes",
)


def jobs_for_profile(profile: str) -> tuple[JobSpec, ...]:
    if profile not in {"minimal", "full"}:
        raise ValueError("TESTNET_ETL_PROFILE must be 'minimal' or 'full'")
    return tuple(job for job in JOBS if job.enabled_for(profile))


def validate_manifest() -> None:
    names = [job.name for job in JOBS]
    if len(names) != len(set(names)):
        raise ValueError("Duplicate job names in testnet ETL manifest")

    positions = {job.name: index for index, job in enumerate(JOBS)}
    scheduled_modules = {job.module for job in JOBS}
    competing_writers = scheduled_modules & set(COVERED_BY_WEBSOCKET)
    if competing_writers:
        raise ValueError(
            "Modules are both scheduled and owned by websocket_insertion: "
            f"{sorted(competing_writers)}"
        )

    for job in JOBS:
        if job.mode is JobMode.SCHEDULED and job.interval_minutes is None:
            raise ValueError(f"{job.name} has no recurring interval")
        for dependency in job.depends_on:
            if dependency not in positions:
                raise ValueError(f"{job.name} has unknown dependency {dependency}")
            if positions[dependency] >= positions[job.name]:
                raise ValueError(
                    f"{job.name} must appear after dependency {dependency}"
                )


validate_manifest()
