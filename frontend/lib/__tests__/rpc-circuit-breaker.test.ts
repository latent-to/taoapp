import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('RPC circuit breaker (client-side)', () => {
    let originalFetch: typeof window.fetch;
    let mockFetch: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.resetModules();

        // Set up a mock window.fetch before importing the circuit breaker
        mockFetch = vi.fn<typeof fetch>();
        originalFetch = window.fetch;
        window.fetch = mockFetch as unknown as typeof window.fetch;
    });

    afterEach(() => {
        // Restore original fetch
        window.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    async function installCircuitBreaker() {
        // Import the module — its side effect installs the patched fetch
        await import('../rpc-circuit-breaker');
        // Now window.fetch is the patched version
        return window.fetch;
    }

    it('lets first /rpc/ request through and records failure on HTTP error', async () => {
        mockFetch.mockResolvedValue(new Response('Server Error', { status: 500 }));
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        const patchedFetch = await installCircuitBreaker();

        const res = await patchedFetch('/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber' }),
        });

        // Original fetch was called
        expect(mockFetch).toHaveBeenCalledTimes(1);
        // Response is passed through
        expect(res.status).toBe(500);
        // Error logged once
        expect(errorSpy).toHaveBeenCalledWith(
            expect.stringContaining('/rpc/subtensor failed (500)')
        );

        errorSpy.mockRestore();
    });

    it('short-circuits subsequent requests after first failure', async () => {
        mockFetch.mockResolvedValue(new Response('Server Error', { status: 500 }));
        vi.spyOn(console, 'error').mockImplementation(() => {});

        const patchedFetch = await installCircuitBreaker();

        // First request — goes through
        await patchedFetch('/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber' }),
        });
        expect(mockFetch).toHaveBeenCalledTimes(1);

        // Second request — short-circuited, no network call
        mockFetch.mockClear();
        const res2 = await patchedFetch('/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_chainId' }),
        });

        expect(mockFetch).not.toHaveBeenCalled();
        expect(res2.status).toBe(200);

        const json = await res2.json();
        expect(json.jsonrpc).toBe('2.0');
        expect(json.error.code).toBe(-32603);
        expect(json.error.message).toContain('RPC proxy disabled');

        vi.restoreAllMocks();
    });

    it('preserves JSON-RPC id in short-circuited response', async () => {
        mockFetch.mockResolvedValue(new Response('Error', { status: 500 }));
        vi.spyOn(console, 'error').mockImplementation(() => {});

        const patchedFetch = await installCircuitBreaker();

        // Trigger failure
        await patchedFetch('/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'test' }),
        });

        // Short-circuited request with id: 99
        const res = await patchedFetch('/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'test' }),
        });
        const json = await res.json();
        expect(json.id).toBe(99);

        vi.restoreAllMocks();
    });

    it('does not intercept non-RPC requests', async () => {
        mockFetch.mockResolvedValue(new Response('OK', { status: 200 }));

        const patchedFetch = await installCircuitBreaker();

        const res = await patchedFetch('/api/beta/subnet_screener');
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(res.status).toBe(200);
    });

    it('matches absolute URLs containing /rpc/ path', async () => {
        mockFetch.mockResolvedValue(new Response('Error', { status: 500 }));
        vi.spyOn(console, 'error').mockImplementation(() => {});

        const patchedFetch = await installCircuitBreaker();

        // Trigger failure with absolute URL
        await patchedFetch('http://localhost:3000/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'test' }),
        });

        // Subsequent request with same absolute URL is short-circuited
        mockFetch.mockClear();
        const res = await patchedFetch('http://localhost:3000/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'test' }),
        });
        expect(mockFetch).not.toHaveBeenCalled();
        expect(res.status).toBe(200);

        vi.restoreAllMocks();
    });

    it('detects server-side circuit breaker response (200 + JSON-RPC error)', async () => {
        const serverResponse = JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            error: { code: -32603, message: 'RPC proxy disabled: missing key' },
        });
        mockFetch.mockResolvedValue(
            new Response(serverResponse, {
                status: 200,
                headers: { 'content-type': 'application/json' },
            })
        );
        vi.spyOn(console, 'error').mockImplementation(() => {});

        const patchedFetch = await installCircuitBreaker();

        // First request — goes through, detects marker in body
        await patchedFetch('/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'test' }),
        });
        expect(mockFetch).toHaveBeenCalledTimes(1);

        // Second request — short-circuited
        mockFetch.mockClear();
        const res = await patchedFetch('/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'test' }),
        });
        expect(mockFetch).not.toHaveBeenCalled();
        expect(res.status).toBe(200);

        vi.restoreAllMocks();
    });

    it('tracks different /rpc/ paths independently', async () => {
        mockFetch
            .mockResolvedValueOnce(new Response('Error', { status: 500 })) // /rpc/subtensor fails
            .mockResolvedValueOnce(new Response('OK', { status: 200 })); // /rpc/ethereum succeeds
        vi.spyOn(console, 'error').mockImplementation(() => {});

        const patchedFetch = await installCircuitBreaker();

        // Fail subtensor
        await patchedFetch('/rpc/subtensor', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'test' }),
        });

        // Ethereum should still go through
        const res = await patchedFetch('/rpc/ethereum', {
            method: 'POST',
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'test' }),
        });
        expect(mockFetch).toHaveBeenCalledTimes(2);
        expect(res.status).toBe(200);

        vi.restoreAllMocks();
    });
});
