import { describe, expect, it } from 'vitest';
import { sanitizeErrorMessage } from '../utils';

describe('sanitizeErrorMessage', () => {
    describe('known error patterns', () => {
        it('maps stale Server Action errors after a deploy', () => {
            expect(
                sanitizeErrorMessage(
                    new Error(
                        "Server Action '80d6795db5aceb1704b2af16480a60910ce5fb28a7' was not found on the server."
                    )
                )
            ).toBe('The app was updated. Please refresh the page.');
        });

        it('does not map generic "was not found on the server" errors', () => {
            expect(sanitizeErrorMessage(new Error('Route was not found on the server'))).toBe(
                'Route was not found on the server'
            );
        });

        it('maps WebSocket connection errors', () => {
            expect(sanitizeErrorMessage(new Error('WebSocket is not connected'))).toBe(
                'Network connection failed. Please check your internet connection and try again.'
            );
            expect(
                sanitizeErrorMessage({ message: 'failed ws req to wss://entrypoint.example.com' })
            ).toBe(
                'Network connection failed. Please check your internet connection and try again.'
            );
        });

        it('maps RPC/network errors', () => {
            expect(sanitizeErrorMessage(new Error('RPC error: method not found'))).toBe(
                'Unable to connect to the network. Please try again in a moment.'
            );
            expect(sanitizeErrorMessage(new Error('Failed to fetch'))).toBe(
                'Unable to connect to the network. Please try again in a moment.'
            );
        });

        it('maps user rejection', () => {
            expect(sanitizeErrorMessage(new Error('User rejected the request'))).toBe(
                'Transaction was cancelled. Please try again when ready to sign.'
            );
            expect(sanitizeErrorMessage(new Error('Cancelled by user'))).toBe(
                'Transaction was cancelled. Please try again when ready to sign.'
            );
        });

        it('maps wallet not connected', () => {
            expect(sanitizeErrorMessage(new Error('Wallet not connected'))).toBe(
                'Wallet not connected. Please connect your wallet and try again.'
            );
            expect(sanitizeErrorMessage(new Error('Extension not found'))).toBe(
                'Wallet not connected. Please connect your wallet and try again.'
            );
        });

        it('maps insufficient balance', () => {
            expect(sanitizeErrorMessage(new Error('Insufficient balance for transfer'))).toBe(
                'Insufficient balance to complete this transaction.'
            );
        });

        it('maps proxy already exists', () => {
            expect(sanitizeErrorMessage(new Error('Proxy already exists for account'))).toBe(
                'Proxy account already exists for this controller account.'
            );
        });

        it('maps proxy.NotProxy errors', () => {
            expect(
                sanitizeErrorMessage(
                    new Error('proxy.NotProxy: Sender is not a proxy of the account to be proxied.')
                )
            ).toBe(
                'This proxy relationship no longer exists on-chain. The real account may have revoked access. Remove this proxy and re-add if needed.'
            );
            expect(
                sanitizeErrorMessage(new Error('Transaction failed: proxy.NotProxy: details'))
            ).toBe(
                'This proxy relationship no longer exists on-chain. The real account may have revoked access. Remove this proxy and re-add if needed.'
            );
        });

        it('maps invalid address', () => {
            expect(sanitizeErrorMessage(new Error('Invalid address format'))).toBe(
                'Invalid account address. Please check your wallet connection.'
            );
        });

        it('maps timeout', () => {
            expect(sanitizeErrorMessage(new Error('Request timed out after 30s'))).toBe(
                'Request timed out. Please try again.'
            );
        });

        it('maps dispatch/extrinsic errors', () => {
            expect(sanitizeErrorMessage(new Error('Extrinsic failed with error'))).toBe(
                'Transaction failed. Please check your account balance and try again.'
            );
        });
    });

    describe('hex and technical noise stripping', () => {
        it('removes hex codes from unmatched messages', () => {
            const result = sanitizeErrorMessage(
                new Error('Something broke with code 0xDEADBEEF in module')
            );
            expect(result).not.toContain('0xDEADBEEF');
            expect(result).toContain('Something broke');
        });

        it('removes WebSocket URLs', () => {
            const result = sanitizeErrorMessage(
                new Error('Problem at wss://node.example.com:9944 during sync')
            );
            expect(result).not.toContain('wss://');
        });

        it('removes file paths', () => {
            const result = sanitizeErrorMessage(
                new Error('Crash in /src/components/MyWidget.tsx happened')
            );
            expect(result).not.toContain('.tsx');
        });

        it('removes long hex hashes', () => {
            const hash = 'a'.repeat(64);
            const result = sanitizeErrorMessage(
                new Error(`Block hash ${hash} not found in chain storage`)
            );
            expect(result).not.toContain(hash);
        });
    });

    describe('fallback behavior', () => {
        it('returns generic message for very short cleaned output', () => {
            expect(sanitizeErrorMessage(new Error('0xABCDEF'))).toBe(
                'An error occurred. Please try again.'
            );
        });

        it('returns generic message for verbose Error: messages', () => {
            const longError = 'Error: ' + 'x'.repeat(200);
            expect(sanitizeErrorMessage(new Error(longError))).toBe(
                'An error occurred. Please try again.'
            );
        });

        it('handles null input', () => {
            expect(sanitizeErrorMessage(null)).toBe('Unknown error occurred');
        });

        it('handles undefined input', () => {
            expect(sanitizeErrorMessage(undefined)).toBe('Unknown error occurred');
        });

        it('handles plain string via toString', () => {
            expect(sanitizeErrorMessage('Request timed out')).toBe(
                'Request timed out. Please try again.'
            );
        });

        it('passes through clean unmatched messages', () => {
            const msg = 'The proxy delay is too large for this subnet';
            expect(sanitizeErrorMessage(new Error(msg))).toBe(msg);
        });
    });
});
