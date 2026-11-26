-- Per-subnet alpha dividends for hotkeys that earn without being registered in
-- the subnet's metagraph, written by etl/python/inserter_metagraphs.py.
--
-- With childkeys, a validator can delegate its stake weight on a subnet to a
-- child hotkey; the child is the one registered in the metagraph and credited
-- with the metagraph `dividend`, while the chain pays the parent its share via
-- SubtensorModule.AlphaDividendsPerSubnet (a per-epoch map that includes
-- unregistered parents). The runtime get_metagraph call only covers registered
-- UIDs, so these parents never reach raw.metagraphs and got no APY row -- on
-- SN3 every major validator routes through one child, so the UI showed no APY
-- at all. The metagraph inserter now sweeps AlphaDividendsPerSubnet at each
-- epoch boundary and writes rows here for unregistered hotkeys with positive
-- dividends; nominated_stake is TotalHotkeyAlpha at the same block.
--
-- serving.parent_alpha_apy_mv mirrors serving.alpha_apy_mv's APY computation
-- into the same serving.alpha_apy table, so the API and frontend need no
-- changes. vtrust is 0: parents aren't registered, so they have none.

CREATE TABLE IF NOT EXISTS raw.parent_alpha_dividends
(
    `block_number` UInt64,
    `netuid` Int64,
    `hotkey` String,
    `alpha_dividends` Float64,
    `nominated_stake` Float64
)
ENGINE = SharedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY (block_number, netuid, hotkey)
SETTINGS index_granularity = 8192;

CREATE MATERIALIZED VIEW IF NOT EXISTS serving.parent_alpha_apy_mv TO serving.alpha_apy
(
    `timestamp` DateTime,
    `netuid` Int64,
    `hotkey` String,
    `validator_name` String,
    `alpha_apy` Float64,
    `vtrust` Float32,
    `alpha_dividends_per_hotkey` Float64,
    `alpha_stake` Float64,
    `nominated_stake` Float64,
    `block_number` Int64
)
AS SELECT
    bi.timestamp AS timestamp,
    p.netuid AS netuid,
    p.hotkey AS hotkey,
    coalesce(nullIf(vi.name, ''), p.hotkey) AS validator_name,
    if(p.netuid = 1, (pow(1 + (p.alpha_dividends / p.nominated_stake), 7280 * 3) - 1) * 100, (pow(1 + (p.alpha_dividends / p.nominated_stake), 7280) - 1) * 100) AS alpha_apy,
    toFloat32(0) AS vtrust,
    p.alpha_dividends AS alpha_dividends_per_hotkey,
    p.nominated_stake AS alpha_stake,
    p.nominated_stake AS nominated_stake,
    p.block_number AS block_number
FROM raw.parent_alpha_dividends AS p
LEFT JOIN raw.validator_identity AS vi ON p.hotkey = vi.hotkey
INNER JOIN default.block_info AS bi ON p.block_number = bi.block_number
WHERE p.nominated_stake > 0;
