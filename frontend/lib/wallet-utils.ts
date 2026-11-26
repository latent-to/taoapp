'use client';

import type { ProxyOptions, WalletAccount } from '@/types/wallet';
import { decodeAddress, encodeAddress } from '@polkadot/util-crypto';
import { isHex, hexToU8a } from '@polkadot/util';
import { u8aToHex } from '@polkadot/util';

// Check if we're in a browser environment
const isBrowser = typeof window !== 'undefined';

// Connection state keys for persistence
export const CONNECTION_KEY = 'taoapp-wallet-connected';
export const WALLET_KEY = 'taoapp-selected-wallet';
export const ACCOUNTS_KEY = 'taoapp-accounts';

// Simple address formatting function that doesn't rely on polkadot libraries
export function formatAddress(address: string, length = 4): string {
    if (!address) return '';
    const start = address.substring(0, length + 2);
    const end = address.substring(address.length - length);
    return `${start}...${end}`;
}

const CONNECT_TIMEOUT_MS = 60_000;

async function withTimeout<T>(promise: Promise<T>, ms: number, errorMsg: string): Promise<T> {
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error(errorMsg)), ms));
    return Promise.race([promise, timeout]) as Promise<T>;
}

export function resolveSourceKey(source: string): string {
    return source.startsWith('unknown:') ? source.replace('unknown:', '') : source;
}

/**
 * Resolve the extension source to use for signing.
 * For proxy accounts: find the signer among allAccounts and use its source.
 * For direct accounts: use account.source as before.
 */
export function resolveSigningSource(
    account: WalletAccount,
    allAccounts?: WalletAccount[]
): string {
    const signerAddress = account.signer?.address || account.address;

    if (account.proxy && allAccounts) {
        const connectedSigner = allAccounts.find(
            a => !a.proxy && a.address === signerAddress && a.source
        );
        if (connectedSigner?.source) return connectedSigner.source;
    }

    if (account.source) return account.source;

    throw new Error(
        account.proxy
            ? `Connect a wallet containing ${formatAddress(signerAddress)} to use this proxy.`
            : 'Wallet source is missing. Reconnect the selected wallet.'
    );
}

/**
 * Find a signer for the account among already-authorized extensions.
 * Never calls enable()/connect(), so it cannot trigger a wallet popup.
 * Returns null when no live extension currently exposes the signing account.
 */
async function findAvailableSigner(
    account: WalletAccount,
    allAccounts?: WalletAccount[]
): Promise<any | null> {
    if (!isBrowser || !account) return null;

    let source: string;
    try {
        source = resolveSigningSource(account, allAccounts);
    } catch {
        return null;
    }

    const signerAddress = account.signer?.address || account.address;
    const sourceKey = resolveSourceKey(source);
    const { getExtensionInstance, getSilentExtensionInstance } =
        await import('@/lib/wallet-extensions');

    const ext =
        getExtensionInstance(source) ??
        getExtensionInstance(sourceKey) ??
        getSilentExtensionInstance(source) ??
        getSilentExtensionInstance(sourceKey);
    if (!ext?.signer) return null;

    try {
        const accounts = await ext.accounts.get();
        return accounts.some(acc => acc.address === signerAddress) ? ext.signer : null;
    } catch {
        return null;
    }
}

/**
 * Whether the account can be signed for right now, without prompting the user.
 * Lets the UI gate submission on the same lookup getSigner() performs.
 */
export async function isSignerAvailable(
    account: WalletAccount | null | undefined,
    allAccounts?: WalletAccount[]
): Promise<boolean> {
    if (!account) return false;
    return (await findAvailableSigner(account, allAccounts)) !== null;
}

// Functions that require polkadot libraries - dynamically imported
export async function getSigner(
    account: WalletAccount,
    allAccounts?: WalletAccount[]
): Promise<any> {
    if (!isBrowser) throw new Error('Cannot access wallet in server context');
    if (!account) throw new Error('No account provided');

    const source = resolveSigningSource(account, allAccounts);
    const signerAddress = account.signer?.address || account.address;

    try {
        const sourceKey = resolveSourceKey(source);
        const { connectExtension, setExtensionInstance } = await import('@/lib/wallet-extensions');

        const cachedSigner = await findAvailableSigner(account, allAccounts);
        if (cachedSigner) return cachedSigner;

        const ext = await withTimeout(
            connectExtension(sourceKey),
            CONNECT_TIMEOUT_MS,
            'WALLET_SOURCE_CONNECT_TIMEOUT'
        );
        setExtensionInstance(source, ext);
        if (sourceKey !== source) {
            setExtensionInstance(sourceKey, ext);
        }

        const accounts = await ext.accounts.get();
        if (!accounts.some(acc => acc.address === signerAddress)) {
            throw new Error('SELECTED_ACCOUNT_NOT_AUTHORIZED');
        }

        return ext.signer;
    } catch (error) {
        console.error('Failed to get signer:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        if (
            errorMessage.includes('disconnected port') ||
            errorMessage.includes('Extension context invalidated')
        ) {
            throw new Error('Wallet connection lost. Please reconnect your wallet.');
        }
        if (errorMessage.includes('WALLET_SOURCE_CONNECT_TIMEOUT')) {
            throw new Error('Selected wallet did not respond in time. Unlock it and try again.');
        }
        if (errorMessage.includes('SELECTED_ACCOUNT_NOT_AUTHORIZED')) {
            throw new Error('Selected account is not authorized in the active wallet extension.');
        }
        throw new Error('Failed to access the selected wallet. Reconnect it and try again.');
    }
}

// Validate a substrate address dynamically
export function isValidSS58(address: string): boolean {
    try {
        encodeAddress(decodeAddress(address));
        return true;
    } catch {
        return false;
    }
}

export async function isValidAddress(address: string): Promise<boolean> {
    if (!isBrowser) return false;

    try {
        encodeAddress(isHex(address) ? hexToU8a(address) : decodeAddress(address));
        return true;
    } catch (error) {
        return false;
    }
}

// Sign a message with a wallet
export async function signMessage(message: string, account: WalletAccount): Promise<string> {
    if (!isBrowser) throw new Error('Cannot access wallet in server context');
    if (!account) throw new Error('No account selected');

    try {
        const signer = await getSigner(account);
        const messageU8a = new TextEncoder().encode(message);

        // Use signRaw if available (signer may be unknown from raw injectedWeb3)
        const signerWithRaw = signer as {
            signRaw?: (p: {
                address: string;
                data: string;
                type: string;
            }) => Promise<{ signature: string }>;
        };
        if (signerWithRaw.signRaw) {
            const signature = await signerWithRaw.signRaw({
                address: account.address,
                data: u8aToHex(messageU8a),
                type: 'bytes',
            });

            return signature.signature;
        }

        throw new Error('Signing not supported by wallet');
    } catch (error) {
        console.error('Signing error:', error);
        if (error instanceof Error) {
            // Check for specific error messages that might indicate connection issues
            if (
                error.message.includes('disconnected port') ||
                error.message.includes('could not be sent') ||
                error.message.includes('Extension context invalidated')
            ) {
                throw new Error('Wallet connection lost. Please reconnect your wallet.');
            }
            throw error;
        }
        throw new Error('Unknown error when signing message');
    }
}

/**
 * Build a composite key for account deduplication that distinguishes
 * different proxy configurations on the same address.
 */
export function accountKey(account: WalletAccount): string {
    return `${account.address}:${account.signer?.address}:${account.proxy?.forceProxyType ?? ''}:${account.proxy?.delay ?? ''}`;
}

export function sortAccountsByName<T extends WalletAccount>(accounts: readonly T[]): T[] {
    return [...accounts].sort((a, b) =>
        (a.name || a.address).localeCompare(b.name || b.address, undefined, { numeric: true })
    );
}

/**
 * Deduplicate accounts preserving different proxy types for the same address.
 */
export function deduplicateAccounts(accounts: WalletAccount[]): WalletAccount[] {
    const seen = new Set<string>();
    return [...accounts]
        .sort((a, b) => a.address.localeCompare(b.address))
        .filter(account => {
            const key = accountKey(account);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
}
