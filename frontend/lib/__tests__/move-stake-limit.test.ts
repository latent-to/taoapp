import { describe, expect, it, vi } from 'vitest';
import { getTxnWeightFee, RAO_PER_TAO } from '../subtensor-utils';

const HOTKEY_A = '5E2LP6EnZ54m3wS8s1yPvD5c3xo71kQroBw7aUVK32TKeZ5u';
const HOTKEY_B = '5CoZxgtfhcJKX2HmkwnsN18KbaT9aih9eF3b6qVPTgAUbifj';
const COLDKEY = '5D86JWGqDvnm2VCCP5pXpXtxwRfg2GMJ5kPrrzjhQPu56YFF';

function mockApi() {
    const paymentInfo = vi.fn(async () => ({ partialFee: { toBigInt: () => BigInt(1234) } }));
    const moveStakeLimit = vi.fn(() => ({ paymentInfo }));
    const moveStake = vi.fn(() => ({ paymentInfo }));
    return {
        api: { tx: { subtensorModule: { moveStakeLimit, moveStake } } } as any,
        moveStakeLimit,
        moveStake,
    };
}

describe("'move_stake_limit' transaction builder", () => {
    it('builds moveStakeLimit with both hotkeys, the limit price in RAO, and allow_partial', async () => {
        const { api, moveStakeLimit, moveStake } = mockApi();

        const fee = await getTxnWeightFee(api, COLDKEY, 'move_stake_limit', {
            originHotkey: HOTKEY_A,
            destinationHotkey: HOTKEY_B,
            originNetuid: 0,
            destinationNetuid: 31,
            amount: 3,
            limitPrice: 0.0036,
            allowPartial: true,
        });

        expect(fee).toBe('1234');
        expect(moveStake).not.toHaveBeenCalled();
        expect(moveStakeLimit).toHaveBeenCalledTimes(1);
        const [oh, dh, on, dn, amount, limit, partial] = moveStakeLimit.mock.calls[0] as any[];
        expect([oh, dh, on, dn]).toEqual([HOTKEY_A, HOTKEY_B, 0, 31]);
        expect(String(amount)).toBe(String(3 * RAO_PER_TAO));
        expect(limit).toBe(String(Math.floor(0.0036 * RAO_PER_TAO)));
        expect(partial).toBe(true);
    });

    it('defaults to a zero limit and no partial fill when the limit fields are absent', async () => {
        const { api, moveStakeLimit } = mockApi();

        await getTxnWeightFee(api, COLDKEY, 'move_stake_limit', {
            originHotkey: HOTKEY_A,
            destinationHotkey: HOTKEY_B,
            originNetuid: 0,
            destinationNetuid: 31,
            amount: 1.7,
        });

        const [, , , , , limit, partial] = moveStakeLimit.mock.calls[0] as any[];
        expect(limit).toBe('0');
        expect(partial).toBe(false);
    });
});
