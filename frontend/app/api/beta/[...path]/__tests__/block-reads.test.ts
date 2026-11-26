import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataError } from '@/lib/data-error';
import { fetchCurrentTaoMetrics, fetchSubnetScreener } from '@/lib/tao-api-service';
import { GET, POST } from '../route';

vi.mock('@/lib/tao-api-service', () => ({
    fetchCurrentTaoMetrics: vi.fn(),
    fetchSubnetScreener: vi.fn(),
}));

afterEach(() => {
    vi.unstubAllGlobals();
});

const request = (path: string[]) =>
    GET(new NextRequest(`http://localhost/api/beta/${path.join('/')}`), {
        params: Promise.resolve({ path }),
    });

describe('beta read proxy', () => {
    it.each([
        ['block/9288537/extrinsics', ['block', '9288537', 'extrinsics']],
        ['block/9288537/info', ['block', '9288537', 'info']],
        [`block/0x${'ab'.repeat(32)}/info`, ['block', `0x${'ab'.repeat(32)}`, 'info']],
        ['validator_identities', ['validator_identities']],
        ['apy/alpha', ['apy', 'alpha']],
    ])('forwards %s', async (upstreamPath, path) => {
        const fetch = vi.fn().mockResolvedValue(Response.json([]));
        vi.stubGlobal('fetch', fetch);
        const response = await request(path);
        expect(response.status).toBe(200);
        expect(fetch.mock.calls[0][0]).toContain(`/api/beta/${upstreamPath}`);
        expect(fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    });

    it('aborts a proxied read at 30s', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        try {
            const fetch = vi.fn().mockResolvedValue(Response.json([]));
            vi.stubGlobal('fetch', fetch);
            const response = await request(['subnets', 'sparklines']);
            expect(response.status).toBe(200);
            expect(timeout).toHaveBeenCalledWith(30_000);
            expect(fetch.mock.calls[0][1].signal).toBe(timeout.mock.results[0]?.value);
        } finally {
            timeout.mockRestore();
        }
    });

    it.each([
        ['non-numeric block', ['block', 'abc', 'extrinsics']],
        ['short hash', ['block', '0xabc', 'info']],
        ['non-hex hash', ['block', `0x${'zz'.repeat(32)}`, 'info']],
        ['hash extrinsics', ['block', `0x${'ab'.repeat(32)}`, 'extrinsics']],
        ['extra segment', ['block', '1', 'extrinsics', '0']],
        ['paid events route', ['block', '1', 'events']],
        ['traversal', ['block', '1', '..', 'info']],
        // Holders are read a page at a time through /api/v1 now.
        ['full holders list', ['analytics', 'subnets', 'holders']],
        // Chart candles come from the public API, not through the site key.
        ['paid ohlc route', ['subnets', 'ohlc']],
    ])('rejects %s', async (_name, path) => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        const response = await request(path);
        expect(response.status).toBe(403);
        expect(fetch).not.toHaveBeenCalled();
    });

    it('passes an upstream 404 through with its status', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(new Response('{}', { status: 404, statusText: 'Not Found' }))
        );
        const response = await request(['block', '9288537', 'extrinsics']);
        expect(response.status).toBe(404);
        // The proxy replaces the upstream body. Callers keep the status line.
        expect(await response.json()).toEqual({ error: 'API error: Not Found' });
    });

    it.each([
        ['current', ['current'], fetchCurrentTaoMetrics, { price: 412 }],
        ['subnet_screener', ['subnet_screener'], fetchSubnetScreener, [{ netuid: 1 }]],
    ])(
        'serves %s from the shared cache instead of the site key',
        async (_name, path, read, payload) => {
            vi.mocked(fetchCurrentTaoMetrics).mockClear();
            vi.mocked(fetchSubnetScreener).mockClear();
            vi.mocked(read).mockResolvedValue(payload as never);
            const fetch = vi.fn();
            vi.stubGlobal('fetch', fetch);

            const response = await request(path);

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual(payload);
            expect(read).toHaveBeenCalledTimes(1);
            expect(fetch).not.toHaveBeenCalled();
        }
    );

    it('keeps an upstream error body off the cached read', async () => {
        vi.mocked(fetchCurrentTaoMetrics).mockRejectedValue(
            new DataError('API error 429: {"detail":"upstream body"}', {
                kind: 'http',
                source: 'TAO metrics',
                status: 429,
            })
        );
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);

        const response = await request(['current']);

        expect(response.status).toBe(429);
        expect(await response.json()).toEqual({ error: 'API error: Too Many Requests' });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('does not abort writes at the read deadline', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true }));
        vi.stubGlobal('fetch', fetch);
        const response = await POST(
            new NextRequest('http://localhost/api/beta/validator_identities', {
                method: 'POST',
                body: '{}',
            }),
            { params: Promise.resolve({ path: ['validator_identities'] }) }
        );
        expect(response.status).toBe(200);
        expect(fetch.mock.calls[0][1].signal).toBeUndefined();
    });

    it('answers a timed-out read with 504', async () => {
        // AbortSignal.timeout rejects with name TimeoutError. A DOMException
        // built in this environment does not keep that name.
        const timeout = new Error('The operation was aborted due to timeout');
        timeout.name = 'TimeoutError';
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeout));
        const response = await request(['subnets', 'sparklines']);
        expect(response.status).toBe(504);
        expect(await response.json()).toEqual({ error: 'API error: Gateway Timeout' });
    });

    it('keeps a non-timeout proxy failure as 500', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('socket hang up')));
        const response = await request(['subnets', 'sparklines']);
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: 'Internal server error' });
    });
});
