import { describe, expect, it } from 'vitest';
import { matchesSearchTerm, priceMoveSinceFill } from '../utils';

describe('matchesSearchTerm', () => {
    it('matches any haystack value case-insensitively', () => {
        expect(matchesSearchTerm('root', [64, 'Root'])).toBe(true);
        expect(matchesSearchTerm('5gt', ['5GTaP5abc'])).toBe(true);
        expect(matchesSearchTerm('missing', ['5GTaP5abc', 1])).toBe(false);
    });

    it('treats blank search as a match', () => {
        expect(matchesSearchTerm('  ', ['anything'])).toBe(true);
    });
});

describe('priceMoveSinceFill', () => {
    const current = { netuid: 4, price: 0.5, extrinsics: '5000-01' };

    it('returns the fraction the subnet price has moved since the fill', () => {
        expect(priceMoveSinceFill(current, 0.75, 1000)).toBeCloseTo(0.5);
        expect(priceMoveSinceFill(current, 0.25, 1000)).toBeCloseTo(-0.5);
    });

    it('skips root, balance, stake moves, and missing prices', () => {
        expect(priceMoveSinceFill({ netuid: 0, price: 1, extrinsics: '5000-01' }, 1, 1)).toBeNull();
        expect(
            priceMoveSinceFill({ netuid: -1, price: 1, extrinsics: '5000-01' }, 1, 1)
        ).toBeNull();
        expect(
            priceMoveSinceFill(
                { netuid: 4, price: 0.5, op_type: 'move', extrinsics: '5000-01' },
                0.75,
                1
            )
        ).toBeNull();
        expect(
            priceMoveSinceFill(
                { netuid: 4, price: 0.5, op_type: 'transfer', extrinsics: '5000-01' },
                0.75,
                1
            )
        ).toBeNull();
        expect(priceMoveSinceFill({ ...current, price: 0 }, 0.75, 1000)).toBeNull();
        expect(priceMoveSinceFill(current, null, 1000)).toBeNull();
    });

    it('hides a fill from before this netuid was registered again', () => {
        expect(priceMoveSinceFill({ ...current, extrinsics: '1000-02' }, 0.75, 5000)).toBeNull();
        expect(priceMoveSinceFill({ ...current, extrinsics: '' }, 0.75, 5000)).toBeNull();
        expect(priceMoveSinceFill(current, 0.75, null)).toBeNull();
    });

    it('keeps a fill from the block this subnet registered', () => {
        expect(priceMoveSinceFill({ ...current, extrinsics: '5000-00' }, 0.75, 5000)).toBeCloseTo(
            0.5
        );
    });
});
