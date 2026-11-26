import { describe, expect, it } from 'vitest';
import { emissionPartsToFraction } from '@/lib/subtensor-utils';

// u64 parts of u64::MAX as SubtensorModule.SubnetEmissionWeights stores them.
const U64_MAX = '18446744073709551615';
// Mainnet default vector: owner 18 %, validator 41 %, miner 41 % (absorbs rounding).
const DEFAULT_OWNER = '3320329489486196244';
const DEFAULT_MINER = '7563207292111677686';
// SN8's 50 / 50 seed: the miner slot is 2^63, above Number.MAX_SAFE_INTEGER.
const HALF_PLUS_ONE = '9223372036854775808';

describe('emissionPartsToFraction', () => {
    it('maps the full range to [0, 1]', () => {
        expect(emissionPartsToFraction('0')).toBe(0);
        expect(emissionPartsToFraction(U64_MAX)).toBe(1);
    });

    it('keeps precision for parts above 2^53', () => {
        expect(emissionPartsToFraction(HALF_PLUS_ONE)).toBeCloseTo(0.5, 6);
        expect(emissionPartsToFraction(DEFAULT_MINER)).toBeCloseTo(0.41, 4);
        expect(emissionPartsToFraction(DEFAULT_OWNER)).toBeCloseTo(0.18, 4);
    });

    it('accepts any codec that stringifies to a decimal', () => {
        expect(emissionPartsToFraction({ toString: () => DEFAULT_OWNER })).toBeCloseTo(0.18, 4);
    });
});
