import { describe, expect, it } from 'vitest';
import { decodeIdentity } from '../use-subnet-identities';

// Encode a string as a 0x-prefixed hex string.
function toHex(value: string): string {
    return '0x' + Buffer.from(value, 'utf8').toString('hex');
}

describe('decodeIdentity', () => {
    it('returns an empty object for nullish or non-object input', () => {
        expect(decodeIdentity(null)).toEqual({});
        expect(decodeIdentity(undefined)).toEqual({});
        expect(decodeIdentity('not-an-object')).toEqual({});
    });

    it('decodes hex-encoded identity fields to UTF-8 strings', () => {
        const result = decodeIdentity({
            subnetName: toHex('Cool Subnet'),
            logoUrl: toHex('https://example.com/logo.png'),
        });

        expect(result.subnetName).toBe('Cool Subnet');
        expect(result.logoUrl).toBe('https://example.com/logo.png');
    });

    it('trims surrounding whitespace from decoded values', () => {
        // On-chain values come back with trailing whitespace/newlines,
        // breaking the subnet logo until we trimmed the decoded string.
        const result = decodeIdentity({
            logoUrl: toHex('https://example.com/logo.png\n '),
            subnetName: toHex('  Padded Name  '),
        });

        expect(result.logoUrl).toBe('https://example.com/logo.png');
        expect(result.subnetName).toBe('Padded Name');
    });

    it('leaves missing fields undefined', () => {
        const result = decodeIdentity({ subnetName: toHex('Only Name') });

        expect(result.subnetName).toBe('Only Name');
        expect(result.logoUrl).toBeUndefined();
        expect(result.githubRepo).toBeUndefined();
    });
});
