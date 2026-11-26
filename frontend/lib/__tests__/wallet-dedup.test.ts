import { describe, expect, it } from 'vitest';
import { accountKey, deduplicateAccounts, sortAccountsByName } from '../wallet-utils';
import type { WalletAccount } from '@/types/wallet';

// Minimal signer stub — only address matters for dedup
const signer = (address: string) =>
    ({ address, meta: { name: '', source: '' } }) as unknown as WalletAccount['signer'];

const makeAccount = (
    address: string,
    signerAddr: string,
    proxy?: { forceProxyType?: string; delay?: number }
): WalletAccount => ({
    address,
    signer: signer(signerAddr),
    ...(proxy ? { proxy } : {}),
});

describe('accountKey', () => {
    it('includes address, signer, proxyType and delay', () => {
        const acc = makeAccount('5abc', '5signer', { forceProxyType: 'Staking', delay: 0 });
        expect(accountKey(acc)).toBe('5abc:5signer:Staking:0');
    });

    it('handles missing proxy gracefully', () => {
        const acc = makeAccount('5abc', '5signer');
        expect(accountKey(acc)).toBe('5abc:5signer::');
    });

    it('differentiates proxy types for the same address', () => {
        const staking = makeAccount('5abc', '5signer', { forceProxyType: 'Staking' });
        const any = makeAccount('5abc', '5signer', { forceProxyType: 'Any' });
        expect(accountKey(staking)).not.toBe(accountKey(any));
    });
});

describe('deduplicateAccounts', () => {
    it('keeps both proxy types for the same address', () => {
        const accounts = [
            makeAccount('5abc', '5signer', { forceProxyType: 'Staking', delay: 0 }),
            makeAccount('5abc', '5signer', { forceProxyType: 'Any', delay: 0 }),
        ];
        const result = deduplicateAccounts(accounts);
        expect(result).toHaveLength(2);
    });

    it('removes exact duplicates', () => {
        const acc = makeAccount('5abc', '5signer', { forceProxyType: 'Staking', delay: 0 });
        const result = deduplicateAccounts([acc, { ...acc }]);
        expect(result).toHaveLength(1);
    });

    it('removes duplicates when proxy is undefined on both', () => {
        const a = makeAccount('5abc', '5signer');
        const b = makeAccount('5abc', '5signer');
        const result = deduplicateAccounts([a, b]);
        expect(result).toHaveLength(1);
    });

    it('preserves different addresses', () => {
        const a = makeAccount('5aaa', '5signer');
        const b = makeAccount('5bbb', '5signer');
        const result = deduplicateAccounts([a, b]);
        expect(result).toHaveLength(2);
    });

    it('sorts output by address', () => {
        const z = makeAccount('5zzz', '5signer');
        const a = makeAccount('5aaa', '5signer');
        const result = deduplicateAccounts([z, a]);
        expect(result[0].address).toBe('5aaa');
        expect(result[1].address).toBe('5zzz');
    });

    it('differentiates by signer address', () => {
        const a = makeAccount('5abc', '5signer1');
        const b = makeAccount('5abc', '5signer2');
        const result = deduplicateAccounts([a, b]);
        expect(result).toHaveLength(2);
    });

    it('differentiates by delay value', () => {
        const a = makeAccount('5abc', '5signer', { forceProxyType: 'Staking', delay: 0 });
        const b = makeAccount('5abc', '5signer', { forceProxyType: 'Staking', delay: 10 });
        const result = deduplicateAccounts([a, b]);
        expect(result).toHaveLength(2);
    });

    it('handles empty input', () => {
        expect(deduplicateAccounts([])).toEqual([]);
    });

    it('does not mutate the original array', () => {
        const accounts = [makeAccount('5bbb', '5signer'), makeAccount('5aaa', '5signer')];
        const copy = [...accounts];
        deduplicateAccounts(accounts);
        expect(accounts[0].address).toBe(copy[0].address);
        expect(accounts[1].address).toBe(copy[1].address);
    });
});

describe('sortAccountsByName', () => {
    it('sorts by display name with numeric ordering', () => {
        const accounts = [
            { ...makeAccount('5c', '5signer'), name: 'MS 10' },
            { ...makeAccount('5a', '5signer'), name: 'Alpha' },
            { ...makeAccount('5b', '5signer'), name: 'MS 2' },
        ];

        expect(sortAccountsByName(accounts).map(account => account.name)).toEqual([
            'Alpha',
            'MS 2',
            'MS 10',
        ]);
    });

    it('uses the address when the name is empty without mutating input', () => {
        const unnamed = { ...makeAccount('5aaa', '5signer'), name: '' };
        const named = { ...makeAccount('5zzz', '5signer'), name: 'Roman' };
        const accounts = [named, unnamed];

        expect(sortAccountsByName(accounts)).toEqual([unnamed, named]);
        expect(accounts).toEqual([named, unnamed]);
    });
});
