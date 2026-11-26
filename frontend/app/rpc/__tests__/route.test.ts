import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
function makeRequest(url: string, method: string, body?: string): Request {
    return new Request(url, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body,
    });
}

// Re-import module per test to reset module-level proxyDisabled state
describe('RPC proxy route — circuit breaker', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        vi.resetModules();
        // Restore clean env
        process.env = { ...originalEnv };
        // Default: no API key
        delete process.env.NODIES_API_KEY;
    });

    afterEach(() => {
        process.env = originalEnv;
        vi.restoreAllMocks();
    });

    async function importRoute() {
        // Dynamic import to get a fresh module with reset proxyDisabled state
        return await import('../[chain]/route');
    }

    it('returns 200 + JSON-RPC error when NODIES_API_KEY is missing', async () => {
        const route = await importRoute();
        const req = makeRequest(
            'http://localhost:3000/rpc/subtensor',
            'POST',
            JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'eth_blockNumber', params: [] })
        );

        const res = await route.POST(req as any, {
            params: Promise.resolve({ chain: 'subtensor' }),
        });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.jsonrpc).toBe('2.0');
        expect(json.id).toBe(42);
        expect(json.error.code).toBe(-32603);
        expect(json.error.message).toContain('Missing NODIES_API_KEY');
    });

    it('subsequent requests after missing key are instant (circuit breaker)', async () => {
        const route = await importRoute();

        // First request — triggers disableProxy
        const req1 = makeRequest(
            'http://localhost:3000/rpc/subtensor',
            'POST',
            JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] })
        );
        await route.POST(req1 as any, { params: Promise.resolve({ chain: 'subtensor' }) });

        // Second request — should hit fast path (proxyDisabled = true)
        const req2 = makeRequest(
            'http://localhost:3000/rpc/ethereum',
            'POST',
            JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] })
        );
        const res2 = await route.POST(req2 as any, {
            params: Promise.resolve({ chain: 'ethereum' }),
        });

        expect(res2.status).toBe(200);
        const json2 = await res2.json();
        expect(json2.id).toBe(2);
        expect(json2.error.message).toContain('Missing NODIES_API_KEY');
    });

    it('disables proxy on upstream 401 and returns JSON-RPC error', async () => {
        process.env.NODIES_API_KEY = 'bad-key';

        // Mock global fetch to simulate upstream 401
        const fetchSpy = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValue(new Response('Unauthorized', { status: 401 }));

        const route = await importRoute();
        const req = makeRequest(
            'http://localhost:3000/rpc/subtensor',
            'POST',
            JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'eth_chainId', params: [] })
        );

        const res = await route.POST(req as any, {
            params: Promise.resolve({ chain: 'subtensor' }),
        });

        expect(res.status).toBe(200);
        const json = await res.json();
        expect(json.id).toBe(7);
        expect(json.error.message).toContain('401');
        expect(json.error.message).toContain('invalid NODIES_API_KEY');

        // Second request should NOT call fetch again (circuit breaker active)
        fetchSpy.mockClear();
        const req2 = makeRequest(
            'http://localhost:3000/rpc/subtensor',
            'POST',
            JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'eth_chainId', params: [] })
        );
        const res2 = await route.POST(req2 as any, {
            params: Promise.resolve({ chain: 'subtensor' }),
        });
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(res2.status).toBe(200);
        const json2 = await res2.json();
        expect(json2.id).toBe(8);

        fetchSpy.mockRestore();
    });

    it('preserves JSON-RPC id on upstream 403', async () => {
        process.env.NODIES_API_KEY = 'revoked-key';

        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Forbidden', { status: 403 }));

        const route = await importRoute();
        const req = makeRequest(
            'http://localhost:3000/rpc/ethereum',
            'POST',
            JSON.stringify({ jsonrpc: '2.0', id: 55, method: 'eth_getBalance', params: [] })
        );

        const res = await route.POST(req as any, {
            params: Promise.resolve({ chain: 'ethereum' }),
        });
        const json = await res.json();

        expect(json.id).toBe(55);
        expect(json.error.code).toBe(-32603);
        expect(json.error.message).toContain('403');

        vi.restoreAllMocks();
    });

    it('returns null rpcId when body is not valid JSON', async () => {
        const route = await importRoute();
        const req = makeRequest('http://localhost:3000/rpc/subtensor', 'POST', 'this is not json');

        const res = await route.POST(req as any, {
            params: Promise.resolve({ chain: 'subtensor' }),
        });
        const json = await res.json();
        expect(json.id).toBeNull();
        expect(json.error).toBeDefined();
    });

    it('returns null rpcId when body is empty', async () => {
        const route = await importRoute();
        const req = makeRequest('http://localhost:3000/rpc/subtensor', 'POST');

        const res = await route.POST(req as any, {
            params: Promise.resolve({ chain: 'subtensor' }),
        });
        const json = await res.json();
        expect(json.id).toBeNull();
    });

    it('returns 404 for unsupported chain', async () => {
        process.env.NODIES_API_KEY = 'valid-key';

        // Mock fetch so we don't actually hit network
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('OK', { status: 200 }));

        const route = await importRoute();
        const req = makeRequest(
            'http://localhost:3000/rpc/invalidchain',
            'POST',
            JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] })
        );

        const res = await route.POST(req as any, {
            params: Promise.resolve({ chain: 'invalidchain' }),
        });

        expect(res.status).toBe(404);
        const json = await res.json();
        expect(json.error).toBe('Unsupported chain');

        vi.restoreAllMocks();
    });

    it('proxies successful upstream response', async () => {
        process.env.NODIES_API_KEY = 'valid-key';

        const upstreamBody = JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1234' });
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(upstreamBody, {
                status: 200,
                headers: { 'content-type': 'application/json' },
            })
        );

        const route = await importRoute();
        const req = makeRequest(
            'http://localhost:3000/rpc/subtensor',
            'POST',
            JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] })
        );

        const res = await route.POST(req as any, {
            params: Promise.resolve({ chain: 'subtensor' }),
        });
        expect(res.status).toBe(200);

        vi.restoreAllMocks();
    });
});
