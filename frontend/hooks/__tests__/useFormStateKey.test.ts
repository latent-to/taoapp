import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useFormStateKey } from '../useFormStateKey';

describe('useFormStateKey', () => {
    it('updates the form key when netuid or direction changes', () => {
        const changeSignals: Array<{ key: string; changed: boolean; prev: string }> = [];
        const { result, rerender } = renderHook(
            ({ account, netuid, direction }) => {
                const form = useFormStateKey(account, netuid, direction);
                changeSignals.push({
                    key: form.formStateKey,
                    changed: form.hasFormStateKeyChanged,
                    prev: form.prevFormStateKey,
                });
                return form;
            },
            { initialProps: { account: '5acct', netuid: 1, direction: 'buy' } }
        );

        expect(result.current.formStateKey).toBe('5acct:1:buy');
        expect(result.current.hasFormStateKeyChanged).toBe(false);

        rerender({ account: '5acct', netuid: 2, direction: 'buy' });
        expect(result.current.formStateKey).toBe('5acct:2:buy');
        expect(changeSignals).toContainEqual({
            key: '5acct:2:buy',
            changed: true,
            prev: '5acct:1:buy',
        });

        rerender({ account: '5acct', netuid: 2, direction: 'sell' });
        expect(result.current.formStateKey).toBe('5acct:2:sell');
        expect(changeSignals).toContainEqual({
            key: '5acct:2:sell',
            changed: true,
            prev: '5acct:2:buy',
        });
    });

    it('rejects a late response after the current key changes', () => {
        const { result, rerender } = renderHook(
            ({ account, netuid, direction }) => useFormStateKey(account, netuid, direction),
            { initialProps: { account: '5acct', netuid: 1, direction: 'buy' } }
        );

        const requestKeyA = result.current.formStateKey;
        expect(result.current.shouldApply(requestKeyA)).toBe(true);

        rerender({ account: '5acct', netuid: 2, direction: 'buy' });
        expect(result.current.shouldApply(requestKeyA)).toBe(false);
        expect(result.current.shouldApply(result.current.formStateKey)).toBe(true);
        expect(result.current.shouldApply(result.current.formStateKey, true)).toBe(false);
    });
});
