import { describe, expect, it } from 'vitest';
import { extrinsicSuccessByIndex } from '../subtensor-utils';

function applied(index: number, section: string, method: string) {
    return {
        phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => index } },
        event: { section, method },
    };
}

describe('extrinsicSuccessByIndex', () => {
    it('maps ExtrinsicSuccess and ExtrinsicFailed to their extrinsic index', () => {
        const map = extrinsicSuccessByIndex([
            applied(0, 'system', 'ExtrinsicSuccess'),
            applied(1, 'balances', 'Transfer'),
            applied(1, 'system', 'ExtrinsicFailed'),
            applied(2, 'system', 'ExtrinsicSuccess'),
        ]);
        expect([...map.entries()]).toEqual([
            [0, true],
            [1, false],
            [2, true],
        ]);
    });

    it('ignores events outside ApplyExtrinsic and non-system verdict look-alikes', () => {
        const map = extrinsicSuccessByIndex([
            {
                phase: { isApplyExtrinsic: false },
                event: { section: 'system', method: 'ExtrinsicSuccess' },
            },
            applied(3, 'utility', 'ExtrinsicFailed'),
            applied(3, 'system', 'NewAccount'),
        ]);
        expect(map.size).toBe(0);
    });

    it('returns an empty map for no events', () => {
        expect(extrinsicSuccessByIndex([]).size).toBe(0);
    });
});
