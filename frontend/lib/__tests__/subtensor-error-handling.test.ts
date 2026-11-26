import { describe, expect, it, vi } from 'vitest';
import { getCurrentPrice, getStakeInfoForColdkey, RAO_PER_TAO } from '../subtensor-utils';
import { DataError } from '../data-error';
import type { ApiPromise } from '@polkadot/api';

function mockApi(overrides: {
    currentAlphaPrice?: () => Promise<{ toJSON: () => number }>;
    getStakeInfoForColdkey?: () => Promise<{ toJSON: () => unknown[] }>;
}): ApiPromise {
    return {
        call: {
            swapRuntimeApi: {
                currentAlphaPrice: overrides.currentAlphaPrice ?? vi.fn(),
            },
            stakeInfoRuntimeApi: {
                getStakeInfoForColdkey: overrides.getStakeInfoForColdkey ?? vi.fn(),
            },
        },
    } as unknown as ApiPromise;
}

describe('getCurrentPrice', () => {
    it('returns the chain price when the RPC succeeds', async () => {
        const api = mockApi({
            currentAlphaPrice: vi.fn().mockResolvedValue({ toJSON: () => 2 * RAO_PER_TAO }),
        });
        await expect(getCurrentPrice(api, 1)).resolves.toBe(2);
    });

    it('throws instead of returning 0 when the RPC rejects', async () => {
        const api = mockApi({
            currentAlphaPrice: vi.fn().mockRejectedValue(new Error('node down')),
        });
        await expect(getCurrentPrice(api, 1)).rejects.toBeInstanceOf(DataError);
        await expect(getCurrentPrice(api, 1)).rejects.not.toBe(0);
    });
});

describe('getStakeInfoForColdkey', () => {
    it('throws instead of returning [] when the RPC rejects', async () => {
        const api = mockApi({
            getStakeInfoForColdkey: vi.fn().mockRejectedValue(new Error('node down')),
        });
        await expect(getStakeInfoForColdkey(api, '5'.padEnd(48, 'A'))).rejects.toBeInstanceOf(
            DataError
        );
    });

    it('returns an empty list only when the chain says there is no stake', async () => {
        const api = mockApi({
            getStakeInfoForColdkey: vi.fn().mockResolvedValue({ toJSON: () => [] }),
        });
        await expect(getStakeInfoForColdkey(api, '5'.padEnd(48, 'A'))).resolves.toEqual([]);
    });
});
