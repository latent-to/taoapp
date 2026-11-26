import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isSignerAvailable, resolveSigningSource } from '../wallet-utils';
import type { WalletAccount } from '@/types/wallet';

const getExtensionInstance = vi.fn();
const getSilentExtensionInstance = vi.fn();

vi.mock('@/lib/wallet-extensions', () => ({
    getExtensionInstance: (key: string) => getExtensionInstance(key),
    getSilentExtensionInstance: (key: string) => getSilentExtensionInstance(key),
    connectExtension: vi.fn(),
    setExtensionInstance: vi.fn(),
}));

const signer = (address: string) =>
    ({ address, meta: { name: '', source: '' } }) as unknown as WalletAccount['signer'];

function makeDirectAccount(address: string, source?: string): WalletAccount {
    return { address, source, signer: signer(address) };
}

function makeProxyAccount(
    realAddress: string,
    signerAddress: string,
    opts?: { source?: string; proxyType?: string }
): WalletAccount {
    return {
        address: realAddress,
        source: opts?.source,
        signer: signer(signerAddress),
        proxy: { forceProxyType: opts?.proxyType ?? 'Any', delay: 0 },
    };
}

describe('resolveSigningSource', () => {
    it('returns source for direct account with source', () => {
        const account = makeDirectAccount('5aaa', 'talisman');
        expect(resolveSigningSource(account)).toBe('talisman');
    });

    it('throws for direct account without source', () => {
        const account = makeDirectAccount('5aaa');
        expect(() => resolveSigningSource(account)).toThrow(
            'Wallet source is missing. Reconnect the selected wallet.'
        );
    });

    it('uses signer source from allAccounts for proxy', () => {
        const proxy = makeProxyAccount('5real', '5signer');
        const connectedSigner = makeDirectAccount('5signer', 'bittensor-wallet');
        expect(resolveSigningSource(proxy, [connectedSigner])).toBe('bittensor-wallet');
    });

    it('skips proxy accounts in allAccounts when looking for signer', () => {
        const proxy = makeProxyAccount('5real', '5signer');
        const otherProxy = makeProxyAccount('5other', '5signer', { source: 'talisman' });
        expect(() => resolveSigningSource(proxy, [otherProxy])).toThrow(
            /Connect a wallet containing/
        );
    });

    it('falls back to account.source when allAccounts not provided for proxy', () => {
        const proxy = makeProxyAccount('5real', '5signer', { source: 'polkadot-js' });
        expect(resolveSigningSource(proxy)).toBe('polkadot-js');
    });

    it('throws descriptive error for proxy without connected signer', () => {
        const proxy = makeProxyAccount('5real', '5signer');
        expect(() => resolveSigningSource(proxy, [])).toThrow(
            /Connect a wallet containing.*to use this proxy/
        );
    });

    it('throws for proxy when signer is in allAccounts but has no source', () => {
        const proxy = makeProxyAccount('5real', '5signer');
        const signerNoSource = makeDirectAccount('5signer');
        expect(() => resolveSigningSource(proxy, [signerNoSource])).toThrow(
            /Connect a wallet containing/
        );
    });

    it('picks first non-proxy signer when multiple candidates exist', () => {
        const proxy = makeProxyAccount('5real', '5signer');
        const signer1 = makeDirectAccount('5signer', 'talisman');
        const signer2 = makeDirectAccount('5signer', 'polkadot-js');
        expect(resolveSigningSource(proxy, [signer1, signer2])).toBe('talisman');
    });
});

function makeExtension(addresses: string[], opts?: { signer?: unknown }) {
    return {
        signer: 'signer' in (opts ?? {}) ? opts!.signer : {},
        accounts: { get: vi.fn().mockResolvedValue(addresses.map(address => ({ address }))) },
    };
}

describe('isSignerAvailable', () => {
    beforeEach(() => {
        getExtensionInstance.mockReset().mockReturnValue(undefined);
        getSilentExtensionInstance.mockReset().mockReturnValue(undefined);
    });

    it('returns false when no account is selected', async () => {
        await expect(isSignerAvailable(null)).resolves.toBe(false);
    });

    it('returns false when the account has no source', async () => {
        await expect(isSignerAvailable(makeDirectAccount('5aaa'))).resolves.toBe(false);
    });

    it('returns false when no extension instance is cached', async () => {
        await expect(isSignerAvailable(makeDirectAccount('5aaa', 'talisman'))).resolves.toBe(false);
    });

    it('returns true when a cached extension exposes the account', async () => {
        getExtensionInstance.mockImplementation((key: string) =>
            key === 'talisman' ? makeExtension(['5aaa']) : undefined
        );
        await expect(isSignerAvailable(makeDirectAccount('5aaa', 'talisman'))).resolves.toBe(true);
    });

    it('falls back to the silent lookup when nothing is cached', async () => {
        getSilentExtensionInstance.mockImplementation((key: string) =>
            key === 'talisman' ? makeExtension(['5aaa']) : undefined
        );
        await expect(isSignerAvailable(makeDirectAccount('5aaa', 'talisman'))).resolves.toBe(true);
    });

    it('resolves unknown: sources via the stripped key, like getSigner', async () => {
        getExtensionInstance.mockImplementation((key: string) =>
            key === 'polkadot-js' ? makeExtension(['5aaa']) : undefined
        );
        await expect(
            isSignerAvailable(makeDirectAccount('5aaa', 'unknown:polkadot-js'))
        ).resolves.toBe(true);
    });

    it('returns false when the extension no longer exposes the account', async () => {
        getExtensionInstance.mockReturnValue(makeExtension(['5other']));
        await expect(isSignerAvailable(makeDirectAccount('5aaa', 'talisman'))).resolves.toBe(false);
    });

    it('returns false when the extension has no signer', async () => {
        getExtensionInstance.mockReturnValue(makeExtension(['5aaa'], { signer: undefined }));
        await expect(isSignerAvailable(makeDirectAccount('5aaa', 'talisman'))).resolves.toBe(false);
    });

    it('returns false when the extension port is dead', async () => {
        getExtensionInstance.mockReturnValue({
            signer: {},
            accounts: { get: vi.fn().mockRejectedValue(new Error('disconnected port')) },
        });
        await expect(isSignerAvailable(makeDirectAccount('5aaa', 'talisman'))).resolves.toBe(false);
    });

    it('checks the proxy signer address against the connected signer extension', async () => {
        getExtensionInstance.mockImplementation((key: string) =>
            key === 'talisman' ? makeExtension(['5signer']) : undefined
        );
        const proxy = makeProxyAccount('5real', '5signer');
        const connectedSigner = makeDirectAccount('5signer', 'talisman');
        await expect(isSignerAvailable(proxy, [connectedSigner])).resolves.toBe(true);
    });

    it('returns false for a proxy whose signer wallet is not connected', async () => {
        getExtensionInstance.mockReturnValue(makeExtension(['5real']));
        const proxy = makeProxyAccount('5real', '5signer');
        await expect(isSignerAvailable(proxy, [])).resolves.toBe(false);
    });
});
