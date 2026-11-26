import { describe, expect, it } from 'vitest';
import { crossStakeFeeLeg, formatBittensorFeeTotal } from '../bittensor-fee';

describe('crossStakeFeeLeg', () => {
    it('prices a move into root on the source alpha, not the root destination', () => {
        expect(crossStakeFeeLeg(8, 0, 42.5)).toEqual({
            kind: 'alpha',
            netuid: 8,
            amount: 42.5,
        });
    });

    it('prices a move out of root as a TAO stake on the destination', () => {
        expect(crossStakeFeeLeg(0, 8, 1)).toEqual({
            kind: 'tao',
            netuid: 8,
            amount: 1,
        });
    });

    it('prices a subnet-to-subnet move on the source alpha', () => {
        expect(crossStakeFeeLeg(3, 11, 10)).toEqual({
            kind: 'alpha',
            netuid: 3,
            amount: 10,
        });
    });

    it('charges no AMM fee when the move stays on one subnet', () => {
        expect(crossStakeFeeLeg(4, 4, 10)).toEqual({ kind: 'none' });
        expect(crossStakeFeeLeg(0, 0, 1)).toEqual({ kind: 'none' });
    });

    it('charges nothing without a positive amount', () => {
        expect(crossStakeFeeLeg(8, 0, 0)).toEqual({ kind: 'none' });
    });
});

describe('formatBittensorFeeTotal', () => {
    it('sums a TAO stake fee with the network fee the way the buy tab does', () => {
        expect(
            formatBittensorFeeTotal({
                stakeTao: 0.0005,
                stakeAlpha: 0,
                networkTao: 0.001069,
                alphaSymbol: 'α',
            })
        ).toBe('0.001569 TAO');
    });

    it('shows an alpha unstake fee and the TAO network fee together', () => {
        expect(
            formatBittensorFeeTotal({
                stakeTao: 0,
                stakeAlpha: 0.012345,
                networkTao: 0.001069,
                alphaSymbol: 'γ',
            })
        ).toBe('0.012345 γ + 0.001069 TAO');
    });

    it('does not round a tiny alpha fee down to zero on the row', () => {
        expect(
            formatBittensorFeeTotal({
                stakeTao: 0,
                stakeAlpha: 0.0000004,
                networkTao: 0.001069,
                alphaSymbol: 'γ',
            })
        ).toBe('<0.000001 γ + 0.001069 TAO');
    });

    it('shows only the network fee when the AMM fee is zero', () => {
        expect(
            formatBittensorFeeTotal({
                stakeTao: 0,
                stakeAlpha: 0,
                networkTao: 0.001069369,
                alphaSymbol: 'τ',
            })
        ).toBe('0.001069 TAO');
    });
});
