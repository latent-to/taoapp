import { describe, expect, it } from 'vitest';
import { normalizeSigningErrorMessage } from '../subtensor-utils';

describe('normalizeSigningErrorMessage', () => {
    it.each([
        ['User cancelled the request', 'Transaction cancelled by user'],
        ['Request rejected by user', 'Transaction cancelled by user'],
        ['Transaction denied', 'Transaction cancelled by user'],
        ['User declined to sign', 'Transaction cancelled by user'],
        ['Popup window closed', 'Transaction cancelled by user'],
    ])('maps "%s" to cancellation message', (input, expected) => {
        expect(normalizeSigningErrorMessage(new Error(input))).toBe(expected);
    });

    it('maps signing timeout error', () => {
        expect(normalizeSigningErrorMessage(new Error('Signing request timed out'))).toBe(
            'Signing request timed out. Please open your wallet and try again.'
        );
    });

    it('passes through unknown error messages', () => {
        expect(normalizeSigningErrorMessage(new Error('Some random failure'))).toBe(
            'Some random failure'
        );
    });

    it('handles non-Error input (string)', () => {
        expect(normalizeSigningErrorMessage('User cancelled')).toBe(
            'Transaction cancelled by user'
        );
    });

    it('returns fallback for null/undefined', () => {
        expect(normalizeSigningErrorMessage(null)).toBe('Signing failed. Please try again.');
        expect(normalizeSigningErrorMessage(undefined)).toBe('Signing failed. Please try again.');
    });

    it('returns fallback for empty error message', () => {
        expect(normalizeSigningErrorMessage(new Error(''))).toBe(
            'Signing failed. Please try again.'
        );
    });

    it('is case-insensitive', () => {
        expect(normalizeSigningErrorMessage(new Error('REQUEST REJECTED'))).toBe(
            'Transaction cancelled by user'
        );
    });
});
