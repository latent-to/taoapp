import { describe, expect, it, vi } from 'vitest';
import { estimateLimitPrice } from '@/components/SubnetSwap';
import { RAO_PER_TAO } from '@/lib/subtensor-utils';

const PRICE = 0.0036; // TAO per alpha on the destination subnet

vi.mock('@/lib/subtensor-utils', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/subtensor-utils')>();
    // A fill at exactly the pool price, so the limit is price * (1 + slippage).
    return { ...actual, simSwapTaoForAlpha: vi.fn(async (_api, _netuid, rao) => rao / PRICE) };
});

const api = {} as never;
const maxPrice = PRICE * 1.001;

describe('estimateLimitPrice into a subnet', () => {
    it('gives add_stake_limit its max TAO per alpha', async () => {
        expect(await estimateLimitPrice(api, -1, 31, 1, PRICE, 1, 0.1)).toBeCloseTo(maxPrice, 12);
    });

    it('gives a move off Root origin price / destination price', async () => {
        const limit = Math.floor(
            (await estimateLimitPrice(api, 0, 31, 1, PRICE, 1, 0.1)) * RAO_PER_TAO
        );

        // subtensor get_max_amount_move turns it back into the max alpha price: 1e9 / limit * 1e9.
        const chainMaxPrice = (RAO_PER_TAO / limit) * RAO_PER_TAO;
        expect(chainMaxPrice / RAO_PER_TAO).toBeCloseTo(maxPrice, 9);
    });
});
