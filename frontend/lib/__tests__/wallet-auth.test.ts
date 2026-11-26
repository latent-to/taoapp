import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const signMessage = vi.fn();
// Issued just now, as the API writes it: whole seconds, valid for five minutes.
const issuedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const message = [
    `${window.location.host} wants you to sign in with your Substrate account:`,
    '5Account',
    '',
    `URI: ${window.location.origin}`,
    'Version: 1.0.0',
    `Nonce: ${'ab'.repeat(16)}`,
    `Issued At: ${issuedAt}`,
].join('\n');

afterEach(() => vi.unstubAllGlobals());

vi.mock('../wallet-utils', () => ({
    signMessage: (...args: unknown[]) => signMessage(...args),
}));

describe('wallet-auth', () => {
    beforeEach(() => {
        vi.resetModules();
        signMessage.mockReset();
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({ authenticated: false }),
                text: async () => '',
            })
        );
    });

    it('isWalletAuthenticated does not request a signature', async () => {
        const { isWalletAuthenticated } = await import('../wallet-auth');
        await isWalletAuthenticated('5FakedAddress');
        expect(signMessage).not.toHaveBeenCalled();
        expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain('/api/auth/status');
    });

    it('signs the sign-in message the server wrote, unchanged, and sends it back', async () => {
        const fetch = vi
            .fn()
            .mockResolvedValueOnce(Response.json({ message, token: 'nonce-token' }))
            .mockResolvedValueOnce(Response.json({ success: true }));
        vi.stubGlobal('fetch', fetch);
        signMessage.mockResolvedValue('0xsignature');
        const account = { address: '5Account' } as never;

        const { signInWithWallet } = await import('../wallet-auth');
        await signInWithWallet(account);

        expect(signMessage).toHaveBeenCalledWith(message, account);
        expect(String(fetch.mock.calls[0][0])).toBe('/api/auth/nonce/5Account');
        expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
            address: '5Account',
            message,
            signature: '0xsignature',
            token: 'nonce-token',
        });
    });

    it.each([
        ['host', message.replace(window.location.host, 'evil.example')],
        ['address', message.replace('5Account', '5OtherAccount')],
        ['URI', message.replace(`URI: ${window.location.origin}`, 'URI: https://evil.example')],
        ['expired', message.replace(`Issued At: ${issuedAt}`, 'Issued At: 2020-10-10T18:00:00Z')],
        ['nonce', message.replace(`Nonce: ${'ab'.repeat(16)}`, 'Nonce: ')],
    ])('refuses a wrong %s before prompting the wallet', async (_, invalidMessage) => {
        const fetch = vi
            .fn()
            .mockResolvedValue(Response.json({ message: invalidMessage, token: 't' }));
        vi.stubGlobal('fetch', fetch);
        const { signInWithWallet } = await import('../wallet-auth');

        await expect(signInWithWallet({ address: '5Account' } as never)).rejects.toThrow(
            'Invalid or expired sign-in message'
        );
        expect(signMessage).not.toHaveBeenCalled();
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('says why the server refused a sign-in', async () => {
        vi.stubGlobal(
            'fetch',
            vi
                .fn()
                .mockResolvedValueOnce(Response.json({ message, token: 't' }))
                .mockResolvedValueOnce(
                    Response.json({ detail: 'Sign-in already used' }, { status: 401 })
                )
        );
        signMessage.mockResolvedValue('0xsignature');

        const { signInWithWallet } = await import('../wallet-auth');
        await expect(signInWithWallet({ address: '5Account' } as never)).rejects.toThrow(
            'Sign-in already used'
        );
    });

    it('treats extension cancel as a signature rejection, not a network failure', async () => {
        const { isWalletSignatureRejected } = await import('../wallet-auth');
        expect(isWalletSignatureRejected(new Error('User rejected the request'))).toBe(true);
        expect(isWalletSignatureRejected(new Error('Cancelled'))).toBe(true);
        expect(
            isWalletSignatureRejected(new Error('Failed to get nonce for wallet authentication'))
        ).toBe(false);
        expect(isWalletSignatureRejected(new Error('Wallet authentication failed'))).toBe(false);
    });
});
