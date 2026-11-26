import { describe, expect, it } from 'vitest';
import {
    formatApy,
    formatBeta,
    formatUtcDay,
    formatUtcDateTime,
    toBeta,
} from '@/lib/basket-format';

describe('formatBeta', () => {
    it('keeps significant digits for dust positions instead of collapsing to 0', () => {
        expect(formatBeta(0.00004)).toBe('0.00004 β');
        expect(formatBeta(0.0069)).toBe('0.0069 β');
        expect(formatBeta(0.003524)).toBe('0.003524 β');
    });
    it('rounds larger amounts sensibly', () => {
        expect(formatBeta(292.0311)).toBe('292 β');
        expect(formatBeta(12.3456)).toBe('12.35 β');
        expect(formatBeta(6100)).toBe('6.10K β');
    });
    it('handles zero and unknown', () => {
        expect(formatBeta(0)).toBe('0 β');
        expect(formatBeta(null)).toBe('—');
        expect(formatBeta(Number.NaN)).toBe('—');
    });
    it('converts chain display units to β', () => {
        expect(formatBeta(toBeta(292_031_088_505.87))).toBe('292 β');
        expect(formatBeta(toBeta(5_000_000_000))).toBe('5 β');
    });
});

describe('UTC snapshot labels', () => {
    it('labels a midnight-UTC snapshot with its UTC day regardless of local zone', () => {
        // naive UTC timestamp as the API emits it
        expect(formatUtcDay('2026-09-18T00:00:00')).toBe('9/18');
        expect(formatUtcDay('2026-12-31T23:00:00')).toBe('12/31');
    });
    it('marks full timestamps as UTC', () => {
        expect(formatUtcDateTime('2026-09-18T00:00:00')).toMatch(/UTC$/);
    });
});

describe('formatApy', () => {
    it('keeps normal rates readable and compacts absurd ones', () => {
        expect(formatApy(12.345)).toBe('12.35%');
        expect(formatApy(4756.64)).toBe('4.8K%');
        expect(formatApy(2112875633271.5)).toBe('2.1T%');
        expect(formatApy(null)).toBe('—');
    });
});
