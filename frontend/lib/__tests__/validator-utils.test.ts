import { describe, expect, it } from 'vitest';
import { pickTopApyValidator, sortValidators, SortableValidator } from '../validator-utils';

const v = (name: string, hotkey: string, apy: number, stake?: number): SortableValidator => ({
    name,
    hotkey,
    apy,
    stake,
});

const names = (list: SortableValidator[]) => list.map(v => v.name);

describe('sortValidators', () => {
    it('returns empty array for empty input', () => {
        expect(sortValidators([])).toEqual([]);
    });

    it('does not mutate the original array', () => {
        const original = [v('Bravo', 'hk2', 5), v('Alpha', 'hk1', 10)];
        const copy = [...original];
        sortValidators(original);
        expect(original).toEqual(copy);
    });

    it('sorts by APY descending', () => {
        const list = [v('Val A', 'hk1', 5), v('Val C', 'hk3', 20), v('Val B', 'hk2', 10)];
        const result = names(sortValidators(list));
        expect(result).toEqual(['Val C', 'Val B', 'Val A']);
    });

    it('breaks APY ties by total stake descending', () => {
        const list = [
            v('Val A', 'hk1', 10, 100),
            v('Val B', 'hk2', 10, 500),
            v('Val C', 'hk3', 10, 300),
        ];
        const result = names(sortValidators(list));
        expect(result).toEqual(['Val B', 'Val C', 'Val A']);
    });

    it('treats undefined stake as 0 when breaking ties', () => {
        const list = [v('Val A', 'hk1', 10), v('Val B', 'hk2', 10, 200)];
        const result = names(sortValidators(list));
        expect(result).toEqual(['Val B', 'Val A']);
    });

    it('pushes fallback names (containing "...") to the end', () => {
        const list = [
            v('5Abc12...xYz789', 'hk1', 50),
            v('Normal Validator', 'hk2', 30),
            v('Another...name', 'hk3', 60),
        ];
        const result = names(sortValidators(list));
        expect(result[0]).toBe('Normal Validator');
        expect(result.slice(1)).toEqual(
            expect.arrayContaining(['5Abc12...xYz789', 'Another...name'])
        );
    });

    it('sorts fallback names among themselves by APY desc', () => {
        const list = [v('5Abc...low', 'hk1', 10), v('5Def...high', 'hk2', 50)];
        const result = names(sortValidators(list));
        expect(result).toEqual(['5Def...high', '5Abc...low']);
    });

    it('does not give special treatment to preferred names — they sort by APY like everyone else', () => {
        const list = [
            v('Latent Holdings', 'hk1', 5),
            v('TAO.app', 'hk2', 3),
            v('Random Validator', 'hk3', 20),
        ];
        const result = names(sortValidators(list));
        expect(result).toEqual(['Random Validator', 'Latent Holdings', 'TAO.app']);
    });

    it('single element returns the same', () => {
        const list = [v('Solo', 'hk1', 42)];
        const result = sortValidators(list);
        expect(result).toHaveLength(1);
        expect(result[0].name).toBe('Solo');
    });

    it('handles all fallback names', () => {
        const list = [v('5a...b', 'hk1', 10), v('5c...d', 'hk2', 20)];
        const result = names(sortValidators(list));
        expect(result).toEqual(['5c...d', '5a...b']);
    });

    it('mixed named and fallback validators sort correctly', () => {
        const list = [
            v('5x...y', 'hk1', 100), // fallback, high APY
            v('Alpha', 'hk2', 50), // named, mid APY
            v('Beta', 'hk3', 80), // named, high APY
            v('5a...b', 'hk4', 5), // fallback, low APY
        ];
        const result = names(sortValidators(list));
        // Named first (by APY desc), then fallback (by APY desc)
        expect(result).toEqual(['Beta', 'Alpha', '5x...y', '5a...b']);
    });
});

const T1 = '2026-10-12T10:00:00';
const T2 = '2026-10-12T11:00:00';

function obs(hotkey: string, alpha_apy: number | null, nominated_stake: number, timestamp = T2) {
    return { hotkey, validator_name: hotkey, alpha_apy, nominated_stake, timestamp };
}

describe('pickTopApyValidator', () => {
    it('ignores a dust pool with an absurd APY (issue #1710)', () => {
        const rows = [
            obs('big', 25, 60_000),
            obs('mid', 40, 39_000),
            // 0.000028 ALPHA on SN125 showed 2.4e11 %
            obs('dust', 2.4e11, 0.000028),
        ];
        expect(pickTopApyValidator(rows)?.hotkey).toBe('mid');
    });

    it('requires at least 1 % of the snapshot stake, not only the dust floor', () => {
        const rows = [obs('big', 25, 1_000_000), obs('small', 900, 5_000)];
        expect(pickTopApyValidator(rows)?.hotkey).toBe('big');
        // at 1 % of the snapshot total (1,010,200) it qualifies
        expect(
            pickTopApyValidator([obs('big', 25, 1_000_000), obs('ok', 900, 10_200)])?.hotkey
        ).toBe('ok');
    });

    it('only looks at the latest snapshot and at finite rates', () => {
        const rows = [
            obs('stale', 999, 50_000, T1),
            obs('a', 20, 50_000),
            obs('b', 30, 50_000),
            obs('inf', Number.POSITIVE_INFINITY, 50_000),
            obs('none', null, 50_000),
        ];
        expect(pickTopApyValidator(rows)?.hotkey).toBe('b');
    });

    it('uses the latest row of a hotkey that appears twice', () => {
        const rows = [obs('a', 50, 50_000, T1), obs('a', 10, 50_000), obs('b', 20, 50_000)];
        expect(pickTopApyValidator(rows)?.hotkey).toBe('b');
    });

    it('falls back to every pool when none clears the floor, and to null without rows', () => {
        expect(pickTopApyValidator([obs('x', 5, 1), obs('y', 7, 2)])?.hotkey).toBe('y');
        expect(pickTopApyValidator([])).toBeNull();
        expect(pickTopApyValidator([{ hotkey: 'x', alpha_apy: 5, timestamp: 'nope' }])).toBeNull();
    });
});
