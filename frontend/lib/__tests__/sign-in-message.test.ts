import { describe, expect, it } from 'vitest';
import { isValidSignInMessage } from '../sign-in-message';

const address = '5Dcdnzwe316d2tnReWmta1PuiQMeyDJUvrRYnZoMCVtNUbr6';
const now = Date.parse('2026-10-10T18:01:00.000Z');
const site = { host: 'tao.app', origin: 'https://tao.app' };
// Matches build_sign_in_message, including its blank line and timestamp precision.
const message = [
    'tao.app wants you to sign in with your Substrate account:',
    address,
    '',
    'URI: https://tao.app',
    'Version: 1.0.0',
    `Nonce: ${'ab'.repeat(16)}`,
    'Issued At: 2026-10-10T18:00:00Z',
].join('\n');

describe('the SIWS message before signing', () => {
    it('accepts the backend message for this site and account', () => {
        expect(isValidSignInMessage(message, address, site, now)).toBe(true);
    });

    it.each(['tao.app', 'www.tao.app', 'localhost:3000', 'pr-1731.tao.app'])(
        'is short enough for a hardware wallet to sign in full for %s',
        host => {
            // The longest address and the real nonce are the worst case.
            const text = message.replaceAll('tao.app', host).replace(address, `5${'z'.repeat(47)}`);
            const wrapped = new TextEncoder().encode(`<Bytes>${text}</Bytes>`);
            expect(wrapped.length).toBeLessThanOrEqual(256);
        }
    );

    it.each(['www.tao.app', 'dev.tao.app', 'localhost:3000'])(
        'accepts a message for the visitor on %s',
        host => {
            const origin = `${host.startsWith('localhost') ? 'http' : 'https'}://${host}`;
            const text = message.replaceAll('tao.app', host).replace(`https://${host}`, origin);
            expect(isValidSignInMessage(text, address, { host, origin }, now)).toBe(true);
        }
    );

    it('accepts a message until five minutes after it was issued', () => {
        const justBefore = Date.parse('2026-10-10T18:04:59.000Z');
        const atExpiry = Date.parse('2026-10-10T18:05:00.000Z');
        expect(isValidSignInMessage(message, address, site, justBefore)).toBe(true);
        expect(isValidSignInMessage(message, address, site, atExpiry)).toBe(false);
    });

    it.each([
        ['host', message.replace('tao.app wants', 'evil.example wants')],
        ['address', message.replace(address, '5OtherAccount')],
        ['URI', message.replace(site.origin, 'https://evil.example')],
        ['missing nonce', message.replace(`Nonce: ${'ab'.repeat(16)}\n`, '')],
        ['empty nonce', message.replace('ab'.repeat(16), '')],
        ['short nonce', message.replace('ab'.repeat(16), 'ab'.repeat(8))],
        ['version', message.replace('Version: 1.0.0', 'Version: 2')],
        ['issued time', message.replace('Issued At: 2026', 'Issued At: invalid')],
        ['milliseconds in a new message', message.replace('18:00:00Z', '18:00:00.000Z')],
        ['calendar date', message.replaceAll('2026-10-10', '2027-02-31')],
        ['a statement', message.replace('\nURI', '\nApprove a transfer\n\nURI')],
        ['extra text', message + '\nApprove a transfer'],
    ])('refuses a wrong %s', (_, text) => {
        expect(isValidSignInMessage(text, address, site, now)).toBe(false);
    });

    it('refuses a message issued more than five minutes ago', () => {
        const later = Date.parse('2026-10-10T18:06:00.000Z');
        expect(isValidSignInMessage(message, address, site, later)).toBe(false);
    });
});
