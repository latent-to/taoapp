-- Record the chain block each stake_allocation snapshot was read at, and expose
-- it through serving.portfolio_allocation so /portfolio/allocation can return
-- block_number. The allocation updaters now pin stake and balance reads to one
-- block per run, so all rows sharing (coldkey, updated_at) share block_number;
-- rows written before this migration default to 0 (block unknown).

ALTER TABLE default.stake_allocation
    ADD COLUMN IF NOT EXISTS `block_number` UInt64 DEFAULT 0 AFTER `updated_at`;

ALTER TABLE serving.portfolio_allocation
    ADD COLUMN IF NOT EXISTS `block_number` UInt64 DEFAULT 0 AFTER `tao_staked`;

DROP VIEW IF EXISTS serving.portfolio_allocation_refresh;

CREATE MATERIALIZED VIEW serving.portfolio_allocation_refresh
REFRESH EVERY 1 MINUTE TO serving.portfolio_allocation
(
    `coldkey` String,
    `hotkey` String,
    `validator_name` String,
    `netuid` Int16,
    `stake` Float64,
    `tao_staked` Float64,
    `block_number` UInt64
)
AS WITH
    latest_block AS
    (
        SELECT max(block_number) AS block_number
        FROM default.dynamic_info_all_subnets
    ),
    latest_dynamic_info AS
    (
        SELECT
            netuid,
            price
        FROM default.dynamic_info_all_subnets
        WHERE block_number = (
            SELECT block_number
            FROM
            latest_block
        )
    )
SELECT
    sa.coldkey AS coldkey,
    sa.hotkey AS hotkey,
    vi.name AS validator_name,
    sa.netuid AS netuid,
    sa.stake AS stake,
    multiIf(sa.netuid = -1, sa.stake, sa.stake * ldi.price) AS tao_staked,
    sa.block_number AS block_number
FROM default.stake_allocation AS sa
LEFT JOIN
latest_dynamic_info AS ldi ON sa.netuid = ldi.netuid
LEFT JOIN raw.validator_identity AS vi ON sa.hotkey = vi.hotkey
WHERE (sa.coldkey, sa.updated_at) IN (
    SELECT
        coldkey,
        max(updated_at)
    FROM default.stake_allocation
    GROUP BY coldkey
);
