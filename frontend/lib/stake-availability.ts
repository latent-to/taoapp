import { ApiPromise } from '@polkadot/api';
import { queryOptions } from '@tanstack/react-query';

import { RAO_PER_TAO } from '@/lib/subtensor-utils';
import { callWithTimeout } from '@/lib/request-timeout';

export const STAKE_AVAILABILITY_QUERY_KEY = 'stake-availability';

/**
 * Per-subnet stake from StakeInfoRuntimeApi.getStakeAvailabilityForColdkeys.
 * `available` is the alpha that can leave the subnet now (total minus the
 * rolled locked mass). The lock is one floor per coldkey per subnet, not a
 * hold on a single hotkey.
 */
export interface StakeAvailability {
    total: number;
    locked: number;
    available: number;
}

function raoToAlpha(value: unknown): number {
    if (typeof value === 'number') return value / RAO_PER_TAO;
    if (typeof value === 'bigint') return Number(value) / RAO_PER_TAO;
    if (typeof value === 'string') {
        const cleaned = value.replace(/,/g, '').trim();
        if (!cleaned) return NaN;
        try {
            return Number(BigInt(cleaned)) / RAO_PER_TAO;
        } catch {
            const asNumber = Number(cleaned);
            return Number.isFinite(asNumber) ? asNumber / RAO_PER_TAO : NaN;
        }
    }
    return NaN;
}

function asEntries(raw: unknown): Array<[string, unknown]> {
    if (raw instanceof Map) {
        return [...raw.entries()].map(([key, value]) => [String(key), value]);
    }
    if (Array.isArray(raw)) {
        return raw.flatMap(entry => {
            if (Array.isArray(entry) && entry.length >= 2) {
                return [[String(entry[0]), entry[1]] as [string, unknown]];
            }
            return [];
        });
    }
    if (raw && typeof raw === 'object') {
        return Object.entries(raw as Record<string, unknown>);
    }
    return [];
}

function decodeAvailabilityRow(raw: unknown): StakeAvailability | null {
    if (!raw || typeof raw !== 'object') return null;
    const row = raw as Record<string, unknown>;
    const total = raoToAlpha(row.total);
    const locked = raoToAlpha(row.locked);
    const available = raoToAlpha(row.available);
    if ([total, locked, available].some(value => Number.isNaN(value))) return null;
    return { total, locked, available };
}

/**
 * Decodes the runtime BTreeMap for one coldkey. A missing coldkey, or a
 * subnet the chain omitted, means that subnet has no stake and no lock.
 */
export function decodeStakeAvailabilityForColdkey(
    raw: unknown,
    coldkey: string
): Map<number, StakeAvailability> {
    const coldkeys = asEntries(raw);
    const match =
        coldkeys.find(([key]) => key === coldkey)?.[1] ??
        (coldkeys.length === 1 ? coldkeys[0][1] : undefined);
    const result = new Map<number, StakeAvailability>();
    if (match === undefined) return result;

    for (const [netuidKey, row] of asEntries(match)) {
        const netuid = Number(String(netuidKey).replace(/,/g, ''));
        const decoded = decodeAvailabilityRow(row);
        if (!Number.isInteger(netuid) || netuid < 0 || !decoded) continue;
        result.set(netuid, decoded);
    }
    return result;
}

/**
 * Alpha of `stake` that this operation can spend.
 *
 * Unstake and cross-subnet swaps have to leave the locked mass on the subnet,
 * so they are capped at `available`. A same-subnet move does not reduce the
 * subnet total, and a stake transfer may carry the lock, so both keep the
 * full stake when `leavesSubnet` is false.
 *
 * No availability row means the chain reported no stake and no lock, or the
 * read failed. The position we already have is spendable, and the chain still
 * rejects an amount that would break a real lock.
 */
export function capStakeToAvailable(
    stake: number,
    availability: StakeAvailability | undefined,
    leavesSubnet: boolean
): number {
    const held = Math.max(stake, 0);
    if (!leavesSubnet || !availability) return held;
    return Math.min(held, Math.max(availability.available, 0));
}

/**
 * Locked alpha a same-subnet transfer of `amount` to another coldkey carries
 * with it. The chain spends the unlocked part first, then moves the rest out
 * of the lock (subtensor `transfer_lock`), so this is the amount past
 * `available`, capped at the lock. The lock is per coldkey and subnet, so the
 * source hotkey does not matter.
 */
export function lockedAlphaCarriedByTransfer(
    amount: number,
    availability: StakeAvailability | undefined
): number {
    if (!availability || !(amount > 0)) return 0;
    const pastAvailable = amount - Math.max(availability.available, 0);
    return Math.min(Math.max(pastAvailable, 0), Math.max(availability.locked, 0));
}

export type SwapDirection = 'taoToAlpha' | 'alphaToTao' | 'alphaToAlpha';

/** Sell, and a cross onto another subnet, take alpha off the source subnet. */
export function swapLeavesSubnet(
    direction: SwapDirection,
    sourceSubnetId: number | null,
    destinationSubnetId: number | null
): boolean {
    if (sourceSubnetId === null || sourceSubnetId === -1) return false;
    if (direction === 'alphaToTao') return true;
    return direction === 'alphaToAlpha' && sourceSubnetId !== destinationSubnetId;
}

/** Spendable source alpha for one swap direction. Buy is the free TAO balance, handled by the caller. */
export function spendableSwapStake(input: {
    direction: SwapDirection;
    sourceSubnetId: number | null;
    destinationSubnetId: number | null;
    held: number;
    availability: StakeAvailability | undefined;
}): number {
    return capStakeToAvailable(
        input.held,
        input.availability,
        swapLeavesSubnet(input.direction, input.sourceSubnetId, input.destinationSubnetId)
    );
}

export function stakeAvailabilityQuery(
    api: ApiPromise | null,
    coldkey: string | undefined,
    enabled: boolean
) {
    return queryOptions({
        queryKey: [STAKE_AVAILABILITY_QUERY_KEY, coldkey ?? null] as const,
        queryFn: () => {
            if (!api || !coldkey) {
                throw new Error('Stake availability query ran without a wallet');
            }
            return getStakeAvailabilityForColdkey(api, coldkey);
        },
        enabled,
    });
}

/**
 * How much alpha a coldkey can still remove from each subnet.
 *
 * Throws on failure. An empty map means the coldkey has no stake and no
 * locks, so it must not stand in for a failed read.
 */
export async function getStakeAvailabilityForColdkey(
    api: ApiPromise,
    coldkey: string
): Promise<Map<number, StakeAvailability>> {
    return callWithTimeout(
        async () => {
            const result = await api.call.stakeInfoRuntimeApi.getStakeAvailabilityForColdkeys(
                [coldkey],
                null
            );
            return decodeStakeAvailabilityForColdkey(result.toJSON(), coldkey);
        },
        { source: 'stake availability' }
    );
}
