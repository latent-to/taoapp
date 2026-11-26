import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../route';

afterEach(() => {
    vi.unstubAllGlobals();
});

const request = (path: string[], search = '') =>
    GET(new NextRequest(`http://localhost/api/v1/${path.join('/')}${search}`), {
        params: Promise.resolve({ path }),
    });

describe('v1 read proxy', () => {
    it.each([
        ['analytics/subnets/holders', ['analytics', 'subnets', 'holders']],
        ['analytics/subnets/holders/summary', ['analytics', 'subnets', 'holders', 'summary']],
        ['portfolio/allocation', ['portfolio', 'allocation']],
    ])('forwards %s with its query to /api/v1', async (upstreamPath, path) => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ data: [] }));
        vi.stubGlobal('fetch', fetch);

        const response = await request(path, '?netuid=9&page=2');

        expect(response.status).toBe(200);
        const [url, init] = fetch.mock.calls[0];
        expect(url).toContain(`/api/v1/${upstreamPath}?netuid=9&page=2`);
        expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it.each([
        ['an unlisted path', ['analytics', 'subnets', 'transactions']],
        ['a sibling of holders', ['analytics', 'subnets', 'holders', 'export']],
        ['traversal', ['analytics', 'subnets', 'holders', '..', 'transactions']],
    ])('rejects %s', async (_name, path) => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);

        const response = await request(path);

        expect(response.status).toBe(403);
        expect(fetch).not.toHaveBeenCalled();
    });

    it('aborts a proxied read at 30s', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        try {
            const fetch = vi.fn().mockResolvedValue(Response.json({}));
            vi.stubGlobal('fetch', fetch);
            await request(['analytics', 'subnets', 'holders']);
            expect(timeout).toHaveBeenCalledWith(30_000);
            expect(fetch.mock.calls[0][1].signal).toBe(timeout.mock.results[0]?.value);
        } finally {
            timeout.mockRestore();
        }
    });

    it('answers 504 when the upstream does not answer in time', async () => {
        const timeoutError = new Error('timed out');
        timeoutError.name = 'TimeoutError';
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeoutError));
        const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const response = await request(['analytics', 'subnets', 'holders']);
            expect(response.status).toBe(504);
        } finally {
            errorLog.mockRestore();
        }
    });

    it('passes an upstream status through without its body', async () => {
        vi.stubGlobal(
            'fetch',
            vi
                .fn()
                .mockResolvedValue(new Response('{}', { status: 422, statusText: 'Unprocessable' }))
        );

        const response = await request(['analytics', 'subnets', 'holders']);

        expect(response.status).toBe(422);
        expect(await response.json()).toEqual({ error: 'API error: Unprocessable' });
    });
});
