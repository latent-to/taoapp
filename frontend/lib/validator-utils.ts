/**
 * Shared validator sort and constants for ValidatorSelectorModal and SubnetSwap.
 */

export const STAKE_DUST_THRESHOLD = 10;

export interface SortableValidator {
    hotkey: string;
    name: string;
    apy: number;
    stake?: number;
}

/**
 * Sort validators by APY descending, with fallback names (hotkey-based, contain '...')
 * pushed to the end. Ties broken by total stake descending.
 */
/**
 * A validator's pool must hold at least this share of the subnet's earning
 * stake (sum of `nominated_stake` over the latest APY snapshot) to be picked
 * as the default by its APY. A dust pool (0.000028 ALPHA on SN125 showed
 * 2.4e11 %) is diluted by the first stake that lands on it, so its rate is
 * not what a new staker would get (issue #1710).
 */
export const TOP_APY_MIN_STAKE_SHARE = 0.01;

export interface ApyObservation {
    hotkey?: unknown;
    timestamp?: unknown;
    alpha_apy?: unknown;
    nominated_stake?: unknown;
}

/**
 * The validator to default a stake to from `/apy/alpha` rows: the highest
 * finite APY in the latest snapshot among pools that hold at least
 * `TOP_APY_MIN_STAKE_SHARE` of that snapshot's earning stake (and at least
 * `STAKE_DUST_THRESHOLD` alpha). Falls back to every pool when none qualifies,
 * and to `null` without a usable row.
 */
export function pickTopApyValidator<T extends ApyObservation>(rows: T[]): T | null {
    const latest = new Map<string, { row: T; ts: number }>();
    let latestTs = -Infinity;
    for (const row of rows) {
        const ts = Date.parse(String(row.timestamp));
        if (typeof row.hotkey !== 'string' || Number.isNaN(ts)) continue;
        if (typeof row.alpha_apy !== 'number' || !Number.isFinite(row.alpha_apy)) continue;
        latestTs = Math.max(latestTs, ts);
        const seen = latest.get(row.hotkey);
        if (!seen || ts > seen.ts) latest.set(row.hotkey, { row, ts });
    }
    // one observation per hotkey, from the latest snapshot only
    const snapshot = [...latest.values()].filter(v => v.ts === latestTs).map(v => v.row);
    if (snapshot.length === 0) return null;

    const stakeOf = (row: T) =>
        typeof row.nominated_stake === 'number' && Number.isFinite(row.nominated_stake)
            ? row.nominated_stake
            : 0;
    const total = snapshot.reduce((sum, row) => sum + stakeOf(row), 0);
    const floor = Math.max(STAKE_DUST_THRESHOLD, total * TOP_APY_MIN_STAKE_SHARE);
    const eligible = snapshot.filter(row => stakeOf(row) >= floor);
    const candidates = eligible.length > 0 ? eligible : snapshot;
    return candidates.reduce((best, row) =>
        (row.alpha_apy as number) > (best.alpha_apy as number) ? row : best
    );
}

export function sortValidators<T extends SortableValidator>(list: T[]): T[] {
    const sorted = [...list];
    sorted.sort((a, b) => {
        // Fallback names (contain '...') go to the end
        const aIsFallback = a.name.includes('...');
        const bIsFallback = b.name.includes('...');
        if (aIsFallback && !bIsFallback) return 1;
        if (!aIsFallback && bIsFallback) return -1;

        // By APY desc, then by total stake desc
        if (b.apy !== a.apy) return b.apy - a.apy;
        return (b.stake ?? 0) - (a.stake ?? 0);
    });
    return sorted;
}
