import { describe, expect, it } from 'vitest';
import { createFormStateKey, shouldApplyFormRequest } from '../form-state-key';

describe('createFormStateKey', () => {
    it('includes account, netuid, and direction', () => {
        expect(createFormStateKey('5acct', 1, 'buy')).toBe('5acct:1:buy');
        expect(createFormStateKey('5acct', 2, 'sell')).toBe('5acct:2:sell');
    });

    it('treats a missing account, netuid, or direction as empty', () => {
        expect(createFormStateKey(undefined, 1, 'buy')).toBe(':1:buy');
        expect(createFormStateKey('5acct', null, 'transfer')).toBe('5acct::transfer');
        expect(createFormStateKey('5acct', 1)).toBe('5acct:1:');
    });
});

describe('shouldApplyFormRequest', () => {
    it('applies a response only for the current form key', () => {
        expect(shouldApplyFormRequest('5acct:1:buy', '5acct:1:buy')).toBe(true);
    });

    it('rejects a late response after the form key changes from A to B', () => {
        expect(shouldApplyFormRequest('5acct:1:buy', '5acct:2:buy')).toBe(false);
        expect(shouldApplyFormRequest('5acct:1:sell', '5acct:1:buy')).toBe(false);
        expect(shouldApplyFormRequest('acctA:1:transfer', 'acctB:1:transfer')).toBe(false);
    });

    it('rejects a cancelled request even if the key still matches', () => {
        expect(shouldApplyFormRequest('5acct:1:buy', '5acct:1:buy', true)).toBe(false);
    });
});
