import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../route';

afterEach(() => {
    vi.unstubAllGlobals();
});

const request = (search = '', headers: Record<string, string> = {}) =>
    GET(new NextRequest(`http://localhost/api/v1/subnets/ohlc${search}`, { headers }), {
        params: Promise.resolve({ path: ['subnets', 'ohlc'] }),
    });

describe('v1 proxy: chart candles', () => {
    it('forwards the query to the public OHLC route', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ data: [] }));
        vi.stubGlobal('fetch', fetch);

        const response = await request('?netuid=9&interval=1h&limit=500');

        expect(response.status).toBe(200);
        expect(fetch.mock.calls[0][0]).toContain(
            '/api/v1/subnets/ohlc?netuid=9&interval=1h&limit=500'
        );
    });

    it("forwards the visitor's Cloudflare address, so the API limits each visitor", async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ data: [] }));
        vi.stubGlobal('fetch', fetch);

        await request('?netuid=9', { 'cf-connecting-ip': '203.0.113.7' });

        expect(fetch.mock.calls[0][1].headers['X-Real-IP']).toBe('203.0.113.7');
    });

    it('prefers CF-Connecting-IP to a client-set X-Real-IP', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ data: [] }));
        vi.stubGlobal('fetch', fetch);

        await request('?netuid=9', {
            'cf-connecting-ip': '203.0.113.7',
            'x-real-ip': '198.51.100.1',
        });

        expect(fetch.mock.calls[0][1].headers['X-Real-IP']).toBe('203.0.113.7');
    });

    it('sends no X-Real-IP when the request carries no address', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ data: [] }));
        vi.stubGlobal('fetch', fetch);

        await request('?netuid=9');
        await request('?netuid=9', { 'cf-connecting-ip': 'not-an-address' });

        for (const [, init] of fetch.mock.calls) {
            expect(init.headers).not.toHaveProperty('X-Real-IP');
        }
    });

    it('passes a rate limit through with its status', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                new Response('{"detail":"Rate limit exceeded"}', {
                    status: 429,
                    statusText: 'Too Many Requests',
                })
            )
        );

        const response = await request('?netuid=9');

        expect(response.status).toBe(429);
        expect(await response.json()).toEqual({ error: 'API error: Too Many Requests' });
    });
});
