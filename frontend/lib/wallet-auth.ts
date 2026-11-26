'use client';

import { z } from 'zod';
import type { WalletAccount } from '@/types/wallet';
import { signMessage } from './wallet-utils';
import { isValidSignInMessage } from './sign-in-message';

/** The site's own sign-in endpoints, which keep the session in a cookie. */
export const SITE_AUTH_BASE_URL = '/api/auth';

const signInStartSchema = z.object({
    message: z.string().min(1),
    token: z.string().min(1),
});

/** The error an auth endpoint gave, or `fallback` when it gave none that can be read. */
async function authErrorDetail(res: Response, fallback: string): Promise<string> {
    const body: unknown = await res.json().catch(() => null);
    const parsed = z.object({ detail: z.string().min(1) }).safeParse(body);
    return parsed.success ? parsed.data.detail : fallback;
}

/**
 * Signs in as `account`: the wallet signs the Sign-In With Substrate message the server
 * wrote for this site, unchanged, and the server accepts it once. Prompts the wallet.
 *
 * @throws {Error} if the user rejects the signature or the server refuses the sign-in
 */
export async function signInWithWallet(
    account: WalletAccount,
    authBaseUrl: string = SITE_AUTH_BASE_URL
): Promise<void> {
    const startRes = await fetch(`${authBaseUrl}/nonce/${account.address}`, {
        cache: 'no-store',
        credentials: 'include',
    });
    if (!startRes.ok) {
        throw new Error(await authErrorDetail(startRes, 'Failed to start wallet sign-in'));
    }
    const { message, token } = signInStartSchema.parse(await startRes.json());
    if (!isValidSignInMessage(message, account.address, window.location, Date.now())) {
        throw new Error('Invalid or expired sign-in message for this site and account; try again');
    }

    const signature = await signMessage(message, account);

    const verifyRes = await fetch(`${authBaseUrl}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ address: account.address, message, signature, token }),
    });
    if (!verifyRes.ok) {
        throw new Error(await authErrorDetail(verifyRes, 'Wallet authentication failed'));
    }
}

/**
 * Checks whether the current session holds a valid auth cookie for the given
 * wallet address. Passive — never prompts the user to sign anything.
 */
export async function isWalletAuthenticated(address: string): Promise<boolean> {
    try {
        const res = await fetch(`${SITE_AUTH_BASE_URL}/status`, { cache: 'no-store' });
        if (!res.ok) return false;
        const data = (await res.json()) as { authenticated?: boolean; address?: string };
        return !!data.authenticated && data.address === address;
    } catch {
        return false;
    }
}

/**
 * True when the wallet extension itself refused to sign (Cancel / reject).
 * Network and verify failures must not match — those are retryable.
 */
export function isWalletSignatureRejected(error: unknown): boolean {
    const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
    return (
        message === 'rejected' ||
        message === 'cancelled' ||
        message === 'canceled' ||
        message.includes('user rejected') ||
        message.includes('rejected by user') ||
        message.includes('rejected the request') ||
        message.includes('cancelled by user') ||
        message.includes('canceled by user') ||
        message.includes('user denied')
    );
}

/**
 * Ensures the session is authenticated as the given wallet account. If the
 * auth cookie is missing, expired, or belongs to a different address, signs in
 * with {@link signInWithWallet} (prompting the wallet for a signature).
 *
 * Call only from a user gesture (chart Save/Load, form submit, etc.).
 * Page-load and other mount effects must use {@link isWalletAuthenticated}.
 *
 * @throws {Error} if the user rejects the signature or verification fails
 */
export async function ensureWalletAuthenticated(account: WalletAccount): Promise<void> {
    if (await isWalletAuthenticated(account.address)) {
        return;
    }
    await signInWithWallet(account);
}
