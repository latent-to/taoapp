import asyncio
import os

import clickhouse_connect
from clickhouse_connect.driver.exceptions import DatabaseError


async def create_tables():
    client = await clickhouse_connect.create_async_client(
        host=os.getenv("CLICKHOUSE_HOST", "localhost"),
        user="default",
        password=os.getenv("CLICKHOUSE_PASSWORD", "changeme"),
        secure=False,
        port=8123,
    )
    print("Connected to ClickHouse")
    table_commands = [
        """
            CREATE TABLE balance
        (
            timestamp DateTime,
            coldkey String,
            balance Float64,
            block_number UInt64
        ) ENGINE = ReplacingMergeTree()
        ORDER BY timestamp;
        """,
        """
        CREATE TABLE block_info
        (
            block_number UInt64,
            block_hash String,
            timestamp DateTime
        ) ENGINE = ReplacingMergeTree()
        ORDER BY block_number;
        """,
        """
        CREATE TABLE dynamic_info_all_subnets
        (
            netuid UInt16,
            block_number UInt64,
            alpha_in Float64,
            alpha_out Float64,
            tao_in Float64,
            price Float64,
            alpha_out_emission Int64,
            alpha_in_emission Float64,
            tao_in_emission Float64,
            pending_alpha_emission Float64,
            pending_root_emission Float64,
            subnet_volume Float64,
            moving_price String
        ) ENGINE = ReplacingMergeTree()
        ORDER BY netuid;
        """,
        """
        CREATE TABLE optimize_commands
        (
            command String
        ) ENGINE = Memory;
        """,
        """
        CREATE TABLE stake_allocation
        (
            timestamp DateTime,
            coldkey String,
            hotkey String,
            netuid Int8,
            stake Float64,
            locked Float64,
            emission Float64,
            taoEmission Float64,
            drain Float64,
            isRegistered Bool
        ) ENGINE = ReplacingMergeTree()
        ORDER BY timestamp;
        """,
        """
        CREATE TABLE stake_info
        (
            timestamp DateTime,
            netuid UInt16,
            coldkey String,
            hotkey String,
            stake Float64,
            emission Float64,
            drain Float64,
            locked Float64,
            taoEmission Float64,
            isRegistered Bool,
            blockNumber UInt64
        ) ENGINE = ReplacingMergeTree()
        ORDER BY timestamp;
        """,
        """
        CREATE TABLE staking_events_all_subnets
        (
            block_number UInt64,
            extrinsic_id Int64,
            event_id String,
            event_idx Int64 DEFAULT -1,
            coldkey String,
            hotkey String,
            amount_in Float64,
            amount_out Float64,
            netuid Int64,
            op_type LowCardinality(String) DEFAULT 'trade'
        ) ENGINE = MergeTree()
        ORDER BY block_number;
        """,
    ]
    for command in table_commands:
        try:
            result = await client.command(command)
            print(result.summary)
        except DatabaseError as e:
            print(e)
    try:
        serving_db_creation = await client.command("CREATE DATABASE serving")
        print("Serving database created", serving_db_creation.summary)
    except DatabaseError as e:
        print(f"Unable to create serving database: {e}")
    serving_tables = [
        """
        CREATE TABLE serving.analytics_macro
        (
            `timestamp` DateTime64(3),
            `sum_price` Float64,
            `cumsum_tao_emission` Float64,
            `sum_tao_in` Float64,
            `pct_relative` Float64,
            `total_trading_volume_tao` Float64,
            `root_tao` Float64,
            `sum_root_emission` Float64,
            `block_number` UInt64
        )
        ENGINE = ReplacingMergeTree(timestamp)
        PRIMARY KEY timestamp
        ORDER BY timestamp
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.analytics
        (
            `timestamp` DateTime64(3),
            `sum_price` Float64,
            `cum_tao_emission` Float64,
            `sum_tao_in` Float64,
            `pct_relative` Float64,
            `block_number` UInt64
        )
        ENGINE = ReplacingMergeTree(timestamp)
        PRIMARY KEY timestamp
        ORDER BY timestamp
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.alpha_apy
        (
            `timestamp` DateTime,
            `netuid` Int32,
            `hotkey` String,
            `validator_name` String,
            `alpha_apy` Float64,
            `vtrust` Float64,
            `alpha_dividends_per_hotkey` Float64,
            `alpha_stake` Float64,
            `nominated_stake` Float64,
            `block_number` UInt64
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (timestamp, netuid, hotkey)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.analytics_macro_5min
        (
            `timestamp` DateTime,
            `sum_price` Float64,
            `cumsum_tao_emission` Float64,
            `sum_tao_in` Float64,
            `pct_relative` Float64,
            `total_trading_volume_tao` Float64,
            `root_tao` Float64,
            `sum_tao_in_pct` Float64,
            `root_tao_pct` Float64,
            `other_pct` Float64
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (toStartOfFiveMinute(timestamp), timestamp)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.analytics_metagraphs
        (
            `timestamp` DateTime,
            `netuid` Int64,
            `root_prop` Float64,
            `alpha_prop` Float64,
            `num_validators` Int32,
            `num_miners` Int32,
            `block_number` UInt64
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (timestamp, netuid)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.analytics_subnets
        (
            `timestamp` DateTime64(3),
            `root_emission` Float64,
            `netuid` Int64,
            `block_number` UInt64
        )
        ENGINE = ReplacingMergeTree(timestamp)
        PRIMARY KEY timestamp
        ORDER BY timestamp
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.analytics_subnets
        (
            `timestamp` DateTime64(3),
            `root_emission` Float64,
            `netuid` Int64,
            `block_number` UInt64
        )
        ENGINE = ReplacingMergeTree(timestamp)
        PRIMARY KEY timestamp
        ORDER BY timestamp
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.analytics_subnets_15min
        (
            `timestamp` DateTime,
            `netuid` Int64,
            `buy_volume_tao` Float64,
            `sell_volume_tao` Float64,
            `net_volume_tao` Float64,
            `buy_volume_alpha` Float64,
            `sell_volume_alpha` Float64,
            `net_volume_alpha` Float64
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (timestamp, netuid)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.estimated_root_apy_1h
        (
            `timestamp` DateTime,
            `root_emission` Float64,
            `est_apy` Float64
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (toStartOfHour(timestamp), timestamp)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.filled_stake_info
        (
            `timestamp` DateTime,
            `netuid` UInt32,
            `coldkey` String,
            `stake` Float64
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (timestamp, netuid, coldkey)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.portfolio_allocation
        (
            `coldkey` String,
            `hotkey` String,
            `validator_name` String,
            `netuid` Int8,
            `stake` Float64,
            `tao_staked` Float64
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (coldkey, hotkey, netuid)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.portfolio_balance_breakdown
        (
            `timestamp` DateTime,
            `coldkey` String,
            `netuid` UInt32,
            `stake` Float64,
            `price` Float64,
            `dtao_value` Float64,
            `tao_balance` Float64
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (timestamp, coldkey, netuid)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.portfolio_pnl
        (
            `coldkey` String,
            `netuid` UInt8,
            `realized_pnl_tao` Float64,
            `unrealized_pnl_tao` Float64,
            `unrealized_pnl_pct` Float64,
            `reward_earnings_tao` Float64,
            `total_pnl_tao` Float64,
            `current_avg_buy_price` Float64,
            `avg_buy_price_at_last_sale` Float64,
            `avg_sell_price` Float64,
            `total_alpha_bought` Float64,
            `total_alpha_sold` Float64,
            `total_tao_spent` Float64,
            `total_tao_received` Float64
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (coldkey, netuid)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.price_sustainability_360_blocks
        (
            `netuid` Int64,
            `tao_needed` Float64
        )
        ENGINE = ReplacingMergeTree()
        PRIMARY KEY netuid
        ORDER BY netuid
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.subnet_holders
        (
            `netuid` UInt32,
            `coldkey` String,
            `total_alpha_stake` Float64,
            `pct` Float64,
            `total_tao_stake` Float64,
            `total_usd_stake` Float64,
            `identity` String
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY (netuid, coldkey)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.subnet_identity
        (
            `netuid` Int64,
            `network_registered_at` Int64,
            `owner_coldkey` String,
            `owner_hotkey` String,
            `tempo` Int64,
            `price` Float64,
            `tao_in` Float64,
            `alpha_in` Float64,
            `alpha_out` Float64,
            `emission_pct` Float64,
            `alpha_emitted_pct` Float64,
            `subnet_name` String,
            `github_repo` String,
            `subnet_contact` String,
            `subnet_url` String,
            `subnet_website` String,
            `discord` String,
            `additional` String,
            `symbol` Nullable(String),
            `is_active` Bool,
            `updated_at` DateTime DEFAULT now()
        )
        ENGINE = ReplacingMergeTree(updated_at)
        PRIMARY KEY netuid
        ORDER BY netuid
        TTL updated_at + INTERVAL 2 HOUR
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.subnet_screener
        (
            `netuid` UInt32,
            `subnet_name` String,
            `price` Float64,
            `alpha_in` Float64,
            `alpha_out` Float64,
            `tao_in` Float64,
            `alpha_circ` Float64,
            `market_cap_tao` Float64,
            `fdv_tao` Float64,
            `emission_pct` Float64,
            `alpha_emitted_pct` Float64,
            `buy_volume_tao_1d` Float64,
            `sell_volume_tao_1d` Float64,
            `total_volume_tao_1d` Float64,
            `price_1h_pct_change` Float64,
            `price_1d_pct_change` Float64,
            `price_7d_pct_change` Float64,
            `buy_volume_pct_change` Float64,
            `sell_volume_pct_change` Float64,
            `total_volume_pct_change` Float64,
            `root_prop` Nullable(Float64),
            `alpha_prop` Nullable(Float64)
        )
        ENGINE = ReplacingMergeTree()
        ORDER BY netuid
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.tao_coin_metrics
        (
            `timestamp` DateTime64(3),
            `price` Float64,
            `market_cap` Float64,
            `max_supply` Int64,
            `circulating_supply` Int64,
            `total_supply` Int64,
            `volume_24h` Float64,
            `volume_change_24h` Float64,
            `percent_change_24h` Float64,
            `fdv` Float64
        )
        ENGINE = ReplacingMergeTree(timestamp)
        PRIMARY KEY timestamp
        ORDER BY timestamp
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.root_validator_apy
        (
            `timestamp` DateTime,
            `block_number` Int64,
            `hotkey` String,
            `validator_name` String,
            `root_apy` Float64,
            `daily_return` Float64,
            `tao_dividends_per_day` Float64,
            `root_stake` Float64
        )
        ENGINE = ReplacingMergeTree()
        PARTITION BY toYYYYMM(timestamp)
        ORDER BY (timestamp, hotkey)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.basket_stats
        (
            `timestamp` DateTime,
            `total_nav_tao` Float64,
            `total_deposited_tao` Float64,
            `total_redeemed_tao` Float64,
            `total_root_tao` Float64,
            `num_funds` UInt16
        )
        ENGINE = ReplacingMergeTree(timestamp)
        PARTITION BY toYYYYMM(timestamp)
        ORDER BY timestamp
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.basket_funds
        (
            `timestamp` DateTime,
            `hotkey` String,
            `shares` UInt64,
            `nav_tao` Float64,
            `realizable_nav_tao` Nullable(Float64),
            `share_price` Float64,
            `deposited_tao` Float64,
            `redeemed_tao` Float64
        )
        ENGINE = ReplacingMergeTree()
        PARTITION BY toYYYYMM(timestamp)
        ORDER BY (timestamp, hotkey)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.basket_holdings
        (
            `timestamp` DateTime,
            `hotkey` String,
            `netuid` UInt16,
            `alpha` Float64,
            `tao_value` Float64,
            `realizable_tao` Nullable(Float64)
        )
        ENGINE = ReplacingMergeTree()
        PARTITION BY toYYYYMM(timestamp)
        ORDER BY (timestamp, hotkey, netuid)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.beta_index
        (
            `timestamp` DateTime,
            `block` UInt64,
            `bag_level` Float64,
            `stake_level` Float64
        )
        ENGINE = ReplacingMergeTree()
        PARTITION BY toYYYYMM(timestamp)
        ORDER BY timestamp
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.basket_pricing
        (
            `timestamp` DateTime,
            `block` UInt64,
            `hotkey` String,
            `spot_price` Float64,
            `display_price` Float64,
            `stake_price` Float64,
            `staker_yield` Float64,
            `staker_twr` Float64,
            `spot_nav_tao` Float64,
            `shares` UInt64,
            `display_shares` Float64,
            `first_block` UInt64,
            `provisional` UInt8
        )
        ENGINE = ReplacingMergeTree()
        PARTITION BY toYYYYMM(timestamp)
        ORDER BY (hotkey, timestamp)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.basket_positions
        (
            `timestamp` DateTime,
            `block` UInt64,
            `hotkey` String,
            `coldkey` String,
            `shares` UInt64,
            `pct_of_supply` Float64,
            `value_tao` Float64
        )
        ENGINE = ReplacingMergeTree()
        PARTITION BY toYYYYMM(timestamp)
        ORDER BY (timestamp, hotkey, coldkey)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.basket_holder_stats
        (
            `timestamp` DateTime,
            `block` UInt64,
            `hotkey` String,
            `num_holders` UInt32,
            `largest_pct` Float64,
            `top10_pct` Float64,
            `hhi` Float64
        )
        ENGINE = ReplacingMergeTree()
        PARTITION BY toYYYYMM(timestamp)
        ORDER BY (hotkey, timestamp)
        SETTINGS index_granularity = 8192
        """,
        """
        CREATE TABLE serving.basket_events
        (
            `timestamp` DateTime,
            `block` UInt64,
            `extrinsic_idx` UInt16,
            `event_idx` UInt64,
            `hotkey` String,
            `event_name` LowCardinality(String),
            `coldkey` String,
            `netuid` Int32,
            `target_netuid` Int32,
            `tao` UInt64,
            `alpha` UInt64,
            `i64_1` Int64
        )
        ENGINE = ReplacingMergeTree()
        PARTITION BY toYYYYMM(timestamp)
        ORDER BY (hotkey, timestamp, block, event_idx)
        SETTINGS index_granularity = 8192
        """,
    ]
    for command in serving_tables:
        try:
            result = await client.command(command)
            print(result.summary)
        except DatabaseError as e:
            print(e)


if __name__ == "__main__":
    asyncio.run(create_tables())
