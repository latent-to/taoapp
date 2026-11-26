import { afterEach, describe, expect, it } from 'vitest';
import {
    getAccountSelectionKey,
    matchesSelectedAccountRef,
    migrateProxiesToSeparateStorage,
    resolveSelectedAccount,
    STORAGE_ACCOUNTS,
    STORAGE_PROXIES,
    MIGRATION_FLAG,
    type SelectedAccountRef,
} from '../wallet-context-utils';
import type { WalletAccount } from '@/types/wallet';

const stubSigner = (address: string) =>
    ({ address, meta: { name: '' } }) as unknown as WalletAccount['signer'];

function makeDirectAccount(address: string, source?: string): WalletAccount {
    return { address, source, signer: stubSigner(address) };
}

function makeProxyAccount(
    realAddress: string,
    signerAddress: string,
    opts?: { proxyType?: string; delay?: number; source?: string }
): WalletAccount {
    return {
        address: realAddress,
        source: opts?.source,
        signer: stubSigner(signerAddress),
        proxy: { forceProxyType: opts?.proxyType ?? 'Any', delay: opts?.delay ?? 0 },
    };
}

// ─── getAccountSelectionKey ───

describe('getAccountSelectionKey', () => {
    it('proxy key includes address, signerAddress, proxyType, delay', () => {
        const acc = makeProxyAccount('5real', '5signer', { proxyType: 'Staking', delay: 5 });
        expect(getAccountSelectionKey(acc)).toBe('5real::5signer:Staking:5');
    });

    it('direct key includes address, source, signerAddress', () => {
        const acc = makeDirectAccount('5abc', 'talisman');
        expect(getAccountSelectionKey(acc)).toBe('5abc:talisman:5abc::');
    });

    it('two proxies with different proxyType produce different keys', () => {
        const staking = makeProxyAccount('5real', '5signer', { proxyType: 'Staking' });
        const any = makeProxyAccount('5real', '5signer', { proxyType: 'Any' });
        expect(getAccountSelectionKey(staking)).not.toBe(getAccountSelectionKey(any));
    });

    it('two direct accounts with different source produce different keys', () => {
        const a = makeDirectAccount('5abc', 'talisman');
        const b = makeDirectAccount('5abc', 'polkadot-js');
        expect(getAccountSelectionKey(a)).not.toBe(getAccountSelectionKey(b));
    });

    it('direct and proxy with same address produce different keys', () => {
        const direct = makeDirectAccount('5abc', 'talisman');
        const proxy = makeProxyAccount('5abc', '5signer');
        expect(getAccountSelectionKey(direct)).not.toBe(getAccountSelectionKey(proxy));
    });
});

// ─── matchesSelectedAccountRef ───

describe('matchesSelectedAccountRef', () => {
    it('matches proxy account to proxy ref with identical fields', () => {
        const acc = makeProxyAccount('5real', '5signer', { proxyType: 'Staking', delay: 3 });
        const ref: SelectedAccountRef = {
            address: '5real',
            name: '',
            signerAddress: '5signer',
            proxy: { forceProxyType: 'Staking', delay: 3 },
        };
        expect(matchesSelectedAccountRef(acc, ref)).toBe(true);
    });

    it('rejects proxy when proxyType differs', () => {
        const acc = makeProxyAccount('5real', '5signer', { proxyType: 'Staking' });
        const ref: SelectedAccountRef = {
            address: '5real',
            name: '',
            signerAddress: '5signer',
            proxy: { forceProxyType: 'Any', delay: 0 },
        };
        expect(matchesSelectedAccountRef(acc, ref)).toBe(false);
    });

    it('rejects proxy when delay differs', () => {
        const acc = makeProxyAccount('5real', '5signer', { proxyType: 'Any', delay: 0 });
        const ref: SelectedAccountRef = {
            address: '5real',
            name: '',
            signerAddress: '5signer',
            proxy: { forceProxyType: 'Any', delay: 5 },
        };
        expect(matchesSelectedAccountRef(acc, ref)).toBe(false);
    });

    it('rejects proxy when signerAddress differs', () => {
        const acc = makeProxyAccount('5real', '5signer1', { proxyType: 'Any' });
        const ref: SelectedAccountRef = {
            address: '5real',
            name: '',
            signerAddress: '5signer2',
            proxy: { forceProxyType: 'Any', delay: 0 },
        };
        expect(matchesSelectedAccountRef(acc, ref)).toBe(false);
    });

    it('matches direct account when address, signer, and source match', () => {
        const acc = makeDirectAccount('5abc', 'talisman');
        const ref: SelectedAccountRef = {
            address: '5abc',
            name: '',
            signerAddress: '5abc',
            source: 'talisman',
        };
        expect(matchesSelectedAccountRef(acc, ref)).toBe(true);
    });

    it('rejects direct account when source differs', () => {
        const acc = makeDirectAccount('5abc', 'talisman');
        const ref: SelectedAccountRef = {
            address: '5abc',
            name: '',
            signerAddress: '5abc',
            source: 'polkadot-js',
        };
        expect(matchesSelectedAccountRef(acc, ref)).toBe(false);
    });

    it('matches direct account when ref has no source (ignores source)', () => {
        const acc = makeDirectAccount('5abc', 'talisman');
        const ref: SelectedAccountRef = {
            address: '5abc',
            name: '',
            signerAddress: '5abc',
        };
        expect(matchesSelectedAccountRef(acc, ref)).toBe(true);
    });

    it('rejects when direct account matched against proxy ref', () => {
        const acc = makeDirectAccount('5abc', 'talisman');
        const ref: SelectedAccountRef = {
            address: '5abc',
            name: '',
            signerAddress: '5abc',
            proxy: { forceProxyType: 'Any', delay: 0 },
        };
        expect(matchesSelectedAccountRef(acc, ref)).toBe(false);
    });

    it('rejects when proxy account matched against direct ref', () => {
        const acc = makeProxyAccount('5abc', '5signer');
        const ref: SelectedAccountRef = {
            address: '5abc',
            name: '',
            signerAddress: '5signer',
        };
        expect(matchesSelectedAccountRef(acc, ref)).toBe(false);
    });
});

// ─── resolveSelectedAccount ───

describe('resolveSelectedAccount', () => {
    it('returns null when no connected (non-proxy) accounts', () => {
        const proxy = makeProxyAccount('5real', '5signer');
        expect(resolveSelectedAccount([proxy], null)).toBeNull();
    });

    it('returns first connected account when ref is null', () => {
        const a = makeDirectAccount('5aaa', 'talisman');
        const b = makeDirectAccount('5bbb', 'polkadot-js');
        expect(resolveSelectedAccount([a, b], null)?.address).toBe('5aaa');
    });

    it('returns matching direct account when ref points to it', () => {
        const a = makeDirectAccount('5aaa', 'talisman');
        const b = makeDirectAccount('5bbb', 'polkadot-js');
        const ref: SelectedAccountRef = {
            address: '5bbb',
            name: '',
            signerAddress: '5bbb',
            source: 'polkadot-js',
        };
        expect(resolveSelectedAccount([a, b], ref)?.address).toBe('5bbb');
    });

    it('preserves a selected TAOApp account saved with the legacy unknown source key', () => {
        const fallback = makeDirectAccount('5aaa', 'polkadot-js');
        const selected = makeDirectAccount('5bbb', 'taoapp-wallet');
        const ref: SelectedAccountRef = {
            address: '5bbb',
            name: '',
            signerAddress: '5bbb',
            source: 'unknown:wallet.tao.app',
        };

        expect(resolveSelectedAccount([fallback, selected], ref)).toBe(selected);
    });

    it('returns proxy when ref matches and signer is connected', () => {
        const connected = makeDirectAccount('5signer', 'talisman');
        const proxy = makeProxyAccount('5real', '5signer', { proxyType: 'Staking', delay: 3 });
        const ref: SelectedAccountRef = {
            address: '5real',
            name: '',
            signerAddress: '5signer',
            proxy: { forceProxyType: 'Staking', delay: 3 },
        };
        expect(resolveSelectedAccount([connected, proxy], ref)?.address).toBe('5real');
        expect(resolveSelectedAccount([connected, proxy], ref)?.proxy?.forceProxyType).toBe(
            'Staking'
        );
    });

    it('falls back to first connected when proxy signer is disconnected', () => {
        const connected = makeDirectAccount('5other', 'talisman');
        const proxy = makeProxyAccount('5real', '5disconnected');
        const ref: SelectedAccountRef = {
            address: '5real',
            name: '',
            signerAddress: '5disconnected',
            proxy: { forceProxyType: 'Any', delay: 0 },
        };
        expect(resolveSelectedAccount([connected, proxy], ref)?.address).toBe('5other');
    });

    it('falls back to first connected when ref does not match any account', () => {
        const a = makeDirectAccount('5aaa', 'talisman');
        const ref: SelectedAccountRef = {
            address: '5nonexistent',
            name: '',
            signerAddress: '5nonexistent',
        };
        expect(resolveSelectedAccount([a], ref)?.address).toBe('5aaa');
    });

    it('falls back to first visible account when ref matches a hidden direct account', () => {
        const hidden = { ...makeDirectAccount('5bbb', 'polkadot-js'), visible: false };
        const visible = makeDirectAccount('5aaa', 'talisman');
        const ref: SelectedAccountRef = {
            address: '5bbb',
            name: '',
            signerAddress: '5bbb',
            source: 'polkadot-js',
        };
        expect(resolveSelectedAccount([hidden, visible], ref)?.address).toBe('5aaa');
    });

    it('falls back to first visible account when ref matches a hidden proxy', () => {
        const connected = makeDirectAccount('5signer', 'talisman');
        const proxy = { ...makeProxyAccount('5real', '5signer'), visible: false };
        const ref: SelectedAccountRef = {
            address: '5real',
            name: '',
            signerAddress: '5signer',
            proxy: { forceProxyType: 'Any', delay: 0 },
        };
        expect(resolveSelectedAccount([connected, proxy], ref)?.address).toBe('5signer');
    });

    it('fallback never returns a proxy account', () => {
        const connected = makeDirectAccount('5conn', 'talisman');
        const proxy1 = makeProxyAccount('5real1', '5disconnected1');
        const proxy2 = makeProxyAccount('5real2', '5disconnected2');
        const ref: SelectedAccountRef = {
            address: '5real1',
            name: '',
            signerAddress: '5disconnected1',
            proxy: { forceProxyType: 'Any', delay: 0 },
        };
        const result = resolveSelectedAccount([proxy1, proxy2, connected], ref);
        expect(result?.proxy).toBeUndefined();
        expect(result?.address).toBe('5conn');
    });

    it('returns null when only stub proxies exist (no real connections)', () => {
        const proxy = makeProxyAccount('5real', '5stub');
        const ref: SelectedAccountRef = {
            address: '5real',
            name: '',
            signerAddress: '5stub',
            proxy: { forceProxyType: 'Any', delay: 0 },
        };
        expect(resolveSelectedAccount([proxy], ref)).toBeNull();
    });
});

// ─── migrateProxiesToSeparateStorage ───

describe('migrateProxiesToSeparateStorage', () => {
    afterEach(() => {
        localStorage.clear();
    });

    it('moves proxy records from accounts to proxy storage', () => {
        const saved = [
            { address: '5direct', name: 'Direct', signer: '5direct', source: 'talisman' },
            {
                address: '5real',
                name: 'Proxy',
                signer: '5signer',
                source: 'talisman',
                proxy: { forceProxyType: 'Staking', delay: 3 },
            },
        ];
        localStorage.setItem(STORAGE_ACCOUNTS, JSON.stringify(saved));

        migrateProxiesToSeparateStorage();

        const accounts = JSON.parse(localStorage.getItem(STORAGE_ACCOUNTS)!);
        expect(accounts).toHaveLength(1);
        expect(accounts[0].address).toBe('5direct');

        const proxies = JSON.parse(localStorage.getItem(STORAGE_PROXIES)!);
        expect(proxies).toHaveLength(1);
        expect(proxies[0]).toEqual({
            address: '5real',
            signerAddress: '5signer',
            name: 'Proxy',
            proxyType: 'Staking',
            delay: 3,
        });

        expect(localStorage.getItem(MIGRATION_FLAG)).toBe('1');
    });

    it('does nothing when migration flag is already set', () => {
        localStorage.setItem(MIGRATION_FLAG, '1');
        const saved = [
            {
                address: '5real',
                name: 'Proxy',
                signer: '5s',
                proxy: { forceProxyType: 'Any', delay: 0 },
            },
        ];
        localStorage.setItem(STORAGE_ACCOUNTS, JSON.stringify(saved));

        migrateProxiesToSeparateStorage();

        const accounts = JSON.parse(localStorage.getItem(STORAGE_ACCOUNTS)!);
        expect(accounts).toHaveLength(1);
        expect(accounts[0].proxy).toBeDefined();
    });

    it('sets flag and does not crash when accounts storage is empty', () => {
        migrateProxiesToSeparateStorage();
        expect(localStorage.getItem(MIGRATION_FLAG)).toBe('1');
        expect(localStorage.getItem(STORAGE_PROXIES)).toBeNull();
    });

    it('deduplicates when proxy already exists in target storage', () => {
        const existingProxy = [
            {
                address: '5real',
                signerAddress: '5signer',
                name: 'P',
                proxyType: 'Staking',
                delay: 3,
            },
        ];
        localStorage.setItem(STORAGE_PROXIES, JSON.stringify(existingProxy));

        const saved = [
            {
                address: '5real',
                name: 'P',
                signer: '5signer',
                proxy: { forceProxyType: 'Staking', delay: 3 },
            },
            {
                address: '5real',
                name: 'P2',
                signer: '5signer',
                proxy: { forceProxyType: 'Any', delay: 0 },
            },
        ];
        localStorage.setItem(STORAGE_ACCOUNTS, JSON.stringify(saved));

        migrateProxiesToSeparateStorage();

        const proxies = JSON.parse(localStorage.getItem(STORAGE_PROXIES)!);
        expect(proxies).toHaveLength(2);
    });

    it('handles invalid JSON gracefully', () => {
        localStorage.setItem(STORAGE_ACCOUNTS, 'not-json{{{');
        migrateProxiesToSeparateStorage();
        expect(localStorage.getItem(MIGRATION_FLAG)).toBe('1');
    });

    it('sets flag when accounts storage contains no proxies', () => {
        const saved = [{ address: '5direct', name: 'D', signer: '5direct', source: 'talisman' }];
        localStorage.setItem(STORAGE_ACCOUNTS, JSON.stringify(saved));

        migrateProxiesToSeparateStorage();

        expect(localStorage.getItem(MIGRATION_FLAG)).toBe('1');
        expect(localStorage.getItem(STORAGE_PROXIES)).toBeNull();
    });
});
