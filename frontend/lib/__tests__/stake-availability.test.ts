import { describe, expect, it, vi } from 'vitest';
import type { ApiPromise } from '@polkadot/api';

import { DataError } from '../data-error';
import { RAO_PER_TAO } from '../subtensor-utils';
import {
    capStakeToAvailable,
    decodeStakeAvailabilityForColdkey,
    getStakeAvailabilityForColdkey,
    lockedAlphaCarriedByTransfer,
    spendableSwapStake,
    swapLeavesSubnet,
} from '../stake-availability';

const COLDKEY = '5Coldkey';
const RAO = RAO_PER_TAO;

function availabilityApi(getStakeAvailabilityForColdkeys: ReturnType<typeof vi.fn>): ApiPromise {
    return {
        call: {
            stakeInfoRuntimeApi: { getStakeAvailabilityForColdkeys },
        },
    } as unknown as ApiPromise;
}

describe('decodeStakeAvailabilityForColdkey', () => {
    it('reads total, locked, and available alpha for the coldkey', () => {
        const decoded = decodeStakeAvailabilityForColdkey(
            {
                [COLDKEY]: {
                    '7': { total: 1_500 * RAO, locked: 400 * RAO, available: 1_100 * RAO },
                },
            },
            COLDKEY
        );

        expect(decoded.get(7)).toEqual({ total: 1500, locked: 400, available: 1100 });
    });

    it('accepts comma-separated rao and a single entry keyed by another address', () => {
        const decoded = decodeStakeAvailabilityForColdkey(
            {
                '5Other': {
                    '2': { total: '2,000,000,000', locked: '0', available: '2,000,000,000' },
                },
            },
            COLDKEY
        );

        expect(decoded.get(2)).toEqual({ total: 2, locked: 0, available: 2 });
    });

    it('decodes hex rao amounts', () => {
        const decoded = decodeStakeAvailabilityForColdkey(
            {
                [COLDKEY]: {
                    '4': {
                        total: '0x2540be400',
                        locked: '0x3b9aca00',
                        available: '0x218711a00',
                    },
                },
            },
            COLDKEY
        );

        expect(decoded.get(4)).toEqual({ total: 10, locked: 1, available: 9 });
    });

    it('accepts the tuple form of both maps', () => {
        const decoded = decodeStakeAvailabilityForColdkey(
            [[COLDKEY, [['3', { total: 5 * RAO, locked: RAO, available: 4 * RAO }]]]],
            COLDKEY
        );

        expect(decoded.get(3)).toEqual({ total: 5, locked: 1, available: 4 });
    });

    it('returns an empty map when the coldkey is absent among several', () => {
        const decoded = decodeStakeAvailabilityForColdkey(
            { '5A': { '1': { total: RAO, locked: 0, available: RAO } }, '5B': {} },
            COLDKEY
        );

        expect(decoded.size).toBe(0);
    });
});

describe('capStakeToAvailable', () => {
    const availability = { total: 150, locked: 80, available: 70 };

    it('caps an unstake or cross-subnet swap at the chain available amount', () => {
        expect(capStakeToAvailable(150, availability, true)).toBe(70);
        expect(capStakeToAvailable(40, availability, true)).toBe(40);
    });

    it('leaves same-subnet moves and transfers on the full stake', () => {
        expect(capStakeToAvailable(150, availability, false)).toBe(150);
    });

    it('keeps the stake when the chain reported no lock row', () => {
        expect(capStakeToAvailable(25, undefined, true)).toBe(25);
    });
});

describe('lockedAlphaCarriedByTransfer', () => {
    const availability = { total: 150, locked: 80, available: 70 };

    it('spends the unlocked alpha first', () => {
        expect(lockedAlphaCarriedByTransfer(70, availability)).toBe(0);
        expect(lockedAlphaCarriedByTransfer(40, availability)).toBe(0);
    });

    it('carries the part of the amount past the unlocked alpha', () => {
        expect(lockedAlphaCarriedByTransfer(100, availability)).toBe(30);
        expect(lockedAlphaCarriedByTransfer(150, availability)).toBe(80);
    });

    it('never carries more than the lock', () => {
        expect(lockedAlphaCarriedByTransfer(500, availability)).toBe(80);
    });

    it('carries nothing without a lock row, an amount, or a lock', () => {
        expect(lockedAlphaCarriedByTransfer(100, undefined)).toBe(0);
        expect(lockedAlphaCarriedByTransfer(0, availability)).toBe(0);
        expect(lockedAlphaCarriedByTransfer(NaN, availability)).toBe(0);
        expect(lockedAlphaCarriedByTransfer(100, { total: 150, locked: 0, available: 150 })).toBe(
            0
        );
    });
});

describe('spendableSwapStake', () => {
    const availability = { total: 100, locked: 40, available: 60 };

    it('caps a sell and a cross onto another subnet', () => {
        expect(
            spendableSwapStake({
                direction: 'alphaToTao',
                sourceSubnetId: 1,
                destinationSubnetId: -1,
                held: 100,
                availability,
            })
        ).toBe(60);
        expect(
            spendableSwapStake({
                direction: 'alphaToAlpha',
                sourceSubnetId: 1,
                destinationSubnetId: 2,
                held: 100,
                availability,
            })
        ).toBe(60);
    });

    it('does not cap a same-subnet move', () => {
        expect(
            spendableSwapStake({
                direction: 'alphaToAlpha',
                sourceSubnetId: 1,
                destinationSubnetId: 1,
                held: 100,
                availability,
            })
        ).toBe(100);
        expect(swapLeavesSubnet('alphaToAlpha', 1, 1)).toBe(false);
    });

    it('keeps a sell enabled on the full stake when the availability read failed', () => {
        expect(
            spendableSwapStake({
                direction: 'alphaToTao',
                sourceSubnetId: 1,
                destinationSubnetId: -1,
                held: 100,
                availability: undefined,
            })
        ).toBe(100);
        expect(swapLeavesSubnet('taoToAlpha', -1, 1)).toBe(false);
        expect(swapLeavesSubnet('alphaToAlpha', 1, 1)).toBe(false);
        expect(swapLeavesSubnet('alphaToAlpha', 1, 2)).toBe(true);
    });
});

describe('getStakeAvailabilityForColdkey', () => {
    it('asks the runtime for one coldkey and every subnet', async () => {
        const getStakeAvailabilityForColdkeys = vi.fn().mockResolvedValue({
            toJSON: () => ({
                [COLDKEY]: { '1': { total: RAO, locked: 0, available: RAO } },
            }),
        });

        const result = await getStakeAvailabilityForColdkey(
            availabilityApi(getStakeAvailabilityForColdkeys),
            COLDKEY
        );

        expect(getStakeAvailabilityForColdkeys).toHaveBeenCalledWith([COLDKEY], null);
        expect(result.get(1)).toEqual({ total: 1, locked: 0, available: 1 });
    });

    it('throws instead of returning an empty map when the RPC rejects', async () => {
        const getStakeAvailabilityForColdkeys = vi
            .fn()
            .mockRejectedValue(new Error('method missing'));

        await expect(
            getStakeAvailabilityForColdkey(
                availabilityApi(getStakeAvailabilityForColdkeys),
                COLDKEY
            )
        ).rejects.toBeInstanceOf(DataError);
    });
});
