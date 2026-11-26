import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { verifyAuthToken } from '@/lib/auth';

vi.mock('@/lib/auth', () => ({
    AUTH_ENV: { AUTH_COOKIE_NAME: 'auth_token' },
    verifyAuthToken: vi.fn(),
}));

const mockedVerifyAuthToken = vi.mocked(verifyAuthToken);

const CHARTS_PATH = { params: Promise.resolve({ path: ['1.1', 'charts'] }) };

function makeRequest(url: string, method: string, body?: string, cookie?: string) {
    return new NextRequest(url, {
        method,
        headers: {
            ...(body ? { 'content-type': 'application/json' } : {}),
            ...(cookie ? { cookie } : {}),
        },
        body,
    });
}

function authedRequest(url: string, method: string, body?: string) {
    mockedVerifyAuthToken.mockResolvedValue({
        address: '5FakedAddress',
        issued_at: '2026-01-01T00:00:00.000Z',
    });
    return makeRequest(url, method, body, 'auth_token=session-token');
}

describe('TradingView chart storage proxy', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        vi.resetModules();
        process.env = { ...originalEnv };
        delete process.env.TV_MOCK_CHART_STORAGE;
        process.env.API_BASE_URL = 'https://api.test';
        process.env.TAO_API_KEY = 'test-key';
        mockedVerifyAuthToken.mockReset();
        mockedVerifyAuthToken.mockResolvedValue(null);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        process.env = originalEnv;
        vi.restoreAllMocks();
    });

    async function importRoute() {
        return await import('../route');
    }

    it('returns a TradingView error (not mock ok) when save gets upstream 401', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
        );

        const route = await importRoute();
        const res = await route.POST(
            authedRequest(
                'http://localhost:3000/api/beta/1.1/charts',
                'POST',
                '{"name":"Default"}'
            ),
            CHARTS_PATH
        );

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.status).toBe('error');
        expect(json.message).toContain('401');
        expect(json.id).toBeUndefined();
    });

    it('returns a TradingView error when update gets upstream 401', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
        );

        const route = await importRoute();
        const res = await route.PUT(
            authedRequest(
                'http://localhost:3000/api/beta/1.1/charts?chart=12',
                'PUT',
                '{"name":"Default"}'
            ),
            CHARTS_PATH
        );

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.status).toBe('error');
        expect(json.message).toMatch(/401|Unauthorized/);
        expect(json.id).toBeUndefined();
    });

    it('returns a TradingView error when delete gets upstream 401', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
        );

        const route = await importRoute();
        const res = await route.DELETE(
            authedRequest('http://localhost:3000/api/beta/1.1/charts?chart=12', 'DELETE'),
            CHARTS_PATH
        );

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.status).toBe('error');
        expect(json).not.toEqual({ status: 'ok' });
    });

    it('never returns a mock id in production even if TV_MOCK_CHART_STORAGE is set', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('TV_MOCK_CHART_STORAGE', '1');

        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
        );

        const route = await importRoute();
        const res = await route.POST(
            authedRequest(
                'http://localhost:3000/api/beta/1.1/charts',
                'POST',
                '{"name":"Default"}'
            ),
            CHARTS_PATH
        );

        const json = await res.json();
        expect(json.status).toBe('error');
        expect(json.id).toBeUndefined();
        expect(String(json.id ?? '')).not.toMatch(/^mock-/);
    });

    it('allows mock write acks only when development mock storage is enabled', async () => {
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('TV_MOCK_CHART_STORAGE', '1');

        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
        );

        const route = await importRoute();
        const res = await route.POST(
            authedRequest(
                'http://localhost:3000/api/beta/1.1/charts',
                'POST',
                '{"name":"Default"}'
            ),
            CHARTS_PATH
        );

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.status).toBe('ok');
        expect(json.id).toMatch(/^mock-/);
    });

    it('does not fake a successful save when the wallet session is missing', async () => {
        const route = await importRoute();
        const res = await route.POST(
            makeRequest('http://localhost:3000/api/beta/1.1/charts', 'POST', '{"name":"Default"}'),
            CHARTS_PATH
        );

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.status).toBe('error');
        expect(json.message).toMatch(/authentication required/i);
        expect(json.id).toBeUndefined();
    });

    it('returns a TradingView error (not HTTP 500) when save gets upstream 500', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ status: 'error', message: 'Database error' }), {
                status: 500,
                statusText: 'Internal Server Error',
                headers: { 'content-type': 'application/json' },
            })
        );

        const route = await importRoute();
        const res = await route.POST(
            authedRequest(
                'http://localhost:3000/api/beta/1.1/charts',
                'POST',
                '{"name":"Default"}'
            ),
            CHARTS_PATH
        );

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.status).toBe('error');
        expect(json.message).toMatch(/Database error/);
        expect(json.id).toBeUndefined();
    });

    it('does not use a FastAPI validation detail array as the TradingView message', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(
                JSON.stringify({
                    detail: [
                        { loc: ['body', 'content'], msg: 'field required', type: 'value_error' },
                    ],
                }),
                {
                    status: 422,
                    statusText: 'Unprocessable Entity',
                    headers: { 'content-type': 'application/json' },
                }
            )
        );

        const route = await importRoute();
        const res = await route.POST(
            authedRequest(
                'http://localhost:3000/api/beta/1.1/charts',
                'POST',
                '{"name":"Default"}'
            ),
            CHARTS_PATH
        );

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.status).toBe('error');
        expect(typeof json.message).toBe('string');
        expect(json.message).toMatch(/422/);
        expect(Array.isArray(json.message)).toBe(false);
    });

    it('proxies subnet registration info instead of rejecting it', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify([{ netuid: 1, network_registered_at: 100 }]), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            })
        );

        const route = await importRoute();
        const res = await route.GET(
            makeRequest('http://localhost:3000/api/beta/analytics/subnets/info', 'GET'),
            { params: Promise.resolve({ path: ['analytics', 'subnets', 'info'] }) }
        );

        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual([{ netuid: 1, network_registered_at: 100 }]);
        expect(fetchMock).toHaveBeenCalledWith(
            'https://api.test/api/beta/analytics/subnets/info',
            expect.objectContaining({ method: 'GET' })
        );
    });

    it('forwards a real upstream save id on success', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ status: 'ok', id: '42' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            })
        );

        const route = await importRoute();
        const res = await route.POST(
            authedRequest(
                'http://localhost:3000/api/beta/1.1/charts',
                'POST',
                '{"name":"Default"}'
            ),
            CHARTS_PATH
        );

        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({ status: 'ok', id: '42' });
    });
});
