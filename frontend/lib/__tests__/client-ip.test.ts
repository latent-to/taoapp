import { describe, expect, it } from 'vitest';
import { clientIp } from '@/lib/client-ip';

const headers = (init: Record<string, string>) => new Headers(init);

describe('clientIp', () => {
    it('reads the Cloudflare address', () => {
        expect(clientIp(headers({ 'cf-connecting-ip': '203.0.113.7' }))).toBe('203.0.113.7');
    });

    it('prefers CF-Connecting-IP to X-Real-IP, as the gateway does', () => {
        expect(
            clientIp(headers({ 'cf-connecting-ip': '203.0.113.7', 'x-real-ip': '198.51.100.1' }))
        ).toBe('203.0.113.7');
    });

    it('falls back to X-Real-IP', () => {
        expect(clientIp(headers({ 'x-real-ip': '198.51.100.1' }))).toBe('198.51.100.1');
    });

    it('falls back to X-Real-IP when the Cloudflare header is not an address', () => {
        expect(clientIp(headers({ 'cf-connecting-ip': 'nope', 'x-real-ip': '198.51.100.1' }))).toBe(
            '198.51.100.1'
        );
    });

    it('accepts IPv6, and strips a port', () => {
        expect(clientIp(headers({ 'cf-connecting-ip': '2001:db8::1' }))).toBe('2001:db8::1');
        expect(clientIp(headers({ 'cf-connecting-ip': '203.0.113.7:4433' }))).toBe('203.0.113.7');
        expect(clientIp(headers({ 'cf-connecting-ip': '[2001:db8::1]:4433' }))).toBe('2001:db8::1');
    });

    it.each(['', ' ', 'unknown', '999.1.1.1', '1.2.3', '1.2.3.4, 5.6.7.8', 'a.b.c.d:80'])(
        'ignores %j',
        value => {
            expect(clientIp(headers({ 'cf-connecting-ip': value }))).toBeNull();
        }
    );

    it('is null without either header, so the caller sends none', () => {
        expect(clientIp(headers({}))).toBeNull();
    });
});
