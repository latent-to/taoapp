import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ApiPromise } from '@polkadot/api';
import {
    NO_API_SETTLE_TIMEOUT_MS,
    decodeOwnerPayloadCached,
    useOwnerPayload,
} from '@/hooks/use-owner-payload';
import { useScreenerSubnetItem } from '@/context/subnet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useSubnetIdentities } from '@/hooks/use-subnet-identities';
import { decodePayload, encodePayload } from '@/lib/subnet-identity/codec';
import type { SubnetScreenerItem } from '@/types';

vi.mock('@/context/subnet-context', () => ({ useScreenerSubnetItem: vi.fn() }));
vi.mock('@/hooks/use-subtensor-api', () => ({ useSubtensorApi: vi.fn() }));
vi.mock('@/hooks/use-subnet-identities', () => ({ useSubnetIdentities: vi.fn() }));
vi.mock('@/lib/subnet-identity/codec', async importOriginal => {
    const actual = await importOriginal<typeof import('@/lib/subnet-identity/codec')>();
    return { ...actual, decodePayload: vi.fn(actual.decodePayload) };
});

const useScreenerSubnetItemMock = vi.mocked(useScreenerSubnetItem);
const useSubtensorApiMock = vi.mocked(useSubtensorApi);
const useSubnetIdentitiesMock = vi.mocked(useSubnetIdentities);
const decodePayloadMock = vi.mocked(decodePayload);

const api = {} as ApiPromise;

/**
 * Chain identities keyed by netuid. `cached` is what getCachedIdentity reports
 * (the shared cache's current value); `hold` keeps the chain read open.
 */
function mockChain(
    additionalByNetuid: Record<number, string>,
    options: { hold?: { resolve: () => void }; cached?: Record<number, string> } = {}
) {
    const getIdentity = vi.fn(async (_api: ApiPromise, netuid: number) => {
        if (options.hold) await new Promise<void>(resolve => (options.hold!.resolve = resolve));
        return { additional: additionalByNetuid[netuid] ?? '' };
    });
    const getCachedIdentity = vi.fn((netuid: number) =>
        options.cached && netuid in options.cached ? { additional: options.cached[netuid] } : null
    );
    useSubnetIdentitiesMock.mockReturnValue({ getIdentity, getCachedIdentity, loading: false });
    return getIdentity;
}

function mockScreener(additionalByNetuid: Record<number, string | undefined>) {
    useScreenerSubnetItemMock.mockImplementation(netuid =>
        netuid === undefined || !(netuid in additionalByNetuid)
            ? undefined
            : ({ netuid, additional: additionalByNetuid[netuid] } as unknown as SubnetScreenerItem)
    );
}

describe('useOwnerPayload', () => {
    let encodedA: string;
    let encodedB: string;

    beforeEach(async () => {
        useSubtensorApiMock.mockReturnValue({
            api,
            isConnected: true,
            isLoading: false,
            reconnect: vi.fn(),
        });
        encodedA = (await encodePayload({ tagline: 'Subnet A' })).encoded;
        encodedB = (await encodePayload({ tagline: 'Subnet B' })).encoded;
        decodePayloadMock.mockClear();
    });

    it('is settled and empty for the root subnet and for no subnet', () => {
        mockScreener({});
        mockChain({});
        const { result } = renderHook(({ netuid }) => useOwnerPayload(netuid), {
            initialProps: { netuid: 0 as number | undefined },
        });
        expect(result.current).toMatchObject({ payload: null, loading: false, settled: true });
    });

    it('resolves from the chain and reports settled', async () => {
        mockScreener({ 1: encodedA });
        mockChain({ 1: encodedA });
        const { result } = renderHook(() => useOwnerPayload(1));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current).toMatchObject({
            netuid: 1,
            payload: { tagline: 'Subnet A' },
            source: 'chain',
            loading: false,
        });
    });

    it('drops the previous subnet payload the moment the netuid changes', async () => {
        mockScreener({ 1: encodedA, 2: undefined });
        mockChain({ 1: encodedA, 2: encodedB });
        const { result, rerender } = renderHook(({ netuid }) => useOwnerPayload(netuid), {
            initialProps: { netuid: 1 },
        });
        await waitFor(() => expect(result.current.payload?.tagline).toBe('Subnet A'));

        const hold = { resolve: () => undefined };
        mockChain({ 1: encodedA, 2: encodedB }, { hold });
        rerender({ netuid: 2 });
        expect(result.current).toMatchObject({
            netuid: 2,
            payload: null,
            source: null,
            loading: true,
            settled: false,
        });

        await act(async () => hold.resolve());
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current.payload?.tagline).toBe('Subnet B');
    });

    it('never renders the previous subnet payload under a new netuid, not even once', async () => {
        mockScreener({ 1: encodedA, 2: undefined });
        mockChain({ 1: encodedA, 2: encodedB });
        const renders: { netuid: number; payload: string | undefined; settled: boolean }[] = [];
        const { result, rerender } = renderHook(
            ({ netuid }) => {
                const s = useOwnerPayload(netuid);
                renders.push({ netuid, payload: s.payload?.tagline, settled: s.settled });
                return s;
            },
            { initialProps: { netuid: 1 } }
        );
        await waitFor(() => expect(result.current.payload?.tagline).toBe('Subnet A'));
        rerender({ netuid: 2 });
        await waitFor(() => expect(result.current.payload?.tagline).toBe('Subnet B'));
        const leaked = renders.filter(r => r.netuid === 2 && r.payload === 'Subnet A');
        expect(leaked).toEqual([]);
        const firstForTwo = renders.find(r => r.netuid === 2);
        expect(firstForTwo).toMatchObject({ payload: undefined, settled: false });
    });

    it('keeps the current payload while the same subnet refreshes', async () => {
        mockScreener({ 1: encodedA });
        mockChain({ 1: encodedA });
        const { result, rerender } = renderHook(({ netuid }) => useOwnerPayload(netuid), {
            initialProps: { netuid: 1 },
        });
        await waitFor(() => expect(result.current.settled).toBe(true));

        const hold = { resolve: () => undefined };
        mockChain({ 1: encodedA }, { hold });
        rerender({ netuid: 1 });
        expect(result.current).toMatchObject({ payload: { tagline: 'Subnet A' }, settled: true });
        await act(async () => hold.resolve());
        await waitFor(() => expect(result.current.loading).toBe(false));
    });

    it('settles with no payload when the subnet has none', async () => {
        mockScreener({ 5: 'plain prose' });
        mockChain({ 5: 'plain prose' });
        const { result } = renderHook(() => useOwnerPayload(5));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current.payload).toBeNull();
    });

    it('chain wins over an empty screener string (first publish, screener not caught up)', async () => {
        mockScreener({ 9: '' });
        mockChain({ 9: encodedB }, { cached: { 9: encodedB } });
        const { result } = renderHook(() => useOwnerPayload(9));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current).toMatchObject({ payload: { tagline: 'Subnet B' }, source: 'chain' });
    });

    it('bypasses the identity cache when it disagrees with the screener', async () => {
        // Screener has a new payload; the shared cache still holds ''.
        mockScreener({ 3: encodedA });
        const getIdentity = mockChain({ 3: encodedA }, { cached: { 3: '' } });
        const { result } = renderHook(() => useOwnerPayload(3));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(getIdentity).toHaveBeenCalledWith(api, 3, { forceRefresh: true });
        expect(result.current).toMatchObject({ payload: { tagline: 'Subnet A' }, source: 'chain' });
    });

    it('refreshes when the cache has no entry for the subnet but the screener has a payload', async () => {
        // Fresh all-subnets cache from before this identity existed: no entry.
        mockScreener({ 7: encodedA });
        const getIdentity = mockChain({ 7: encodedA }, { cached: {} });
        const { result } = renderHook(() => useOwnerPayload(7));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(getIdentity).toHaveBeenCalledWith(api, 7, { forceRefresh: true });
        expect(result.current).toMatchObject({ payload: { tagline: 'Subnet A' }, source: 'chain' });
    });

    it('ignores trailing whitespace when comparing the cache with the screener', async () => {
        // ETL keeps the chain bytes as-is (trailing newline); the identity decoder trims.
        mockScreener({ 3: `${encodedA}\n` });
        const getIdentity = mockChain({ 3: encodedA }, { cached: { 3: encodedA } });
        const { result } = renderHook(() => useOwnerPayload(3));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(getIdentity).toHaveBeenCalledWith(api, 3, { forceRefresh: false });
        expect(result.current.additional).toBe(encodedA);
    });

    it('serves the cache when it agrees with the screener', async () => {
        mockScreener({ 3: encodedA });
        const getIdentity = mockChain({ 3: encodedA }, { cached: { 3: encodedA } });
        const { result } = renderHook(() => useOwnerPayload(3));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(getIdentity).toHaveBeenCalledWith(api, 3, { forceRefresh: false });
    });

    it('keeps the chain value when the screener lags behind it', async () => {
        // Chain (and cache) already carry B; the screener still says A.
        mockScreener({ 4: encodedA });
        mockChain({ 4: encodedB }, { cached: { 4: encodedB } });
        const { result, rerender } = renderHook(() => useOwnerPayload(4));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current.payload?.tagline).toBe('Subnet B');
        rerender();
        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current).toMatchObject({ payload: { tagline: 'Subnet B' }, source: 'chain' });
    });

    it('uses the chain when the screener has no row for the subnet', async () => {
        mockScreener({});
        mockChain({ 9: encodedB });
        const { result } = renderHook(() => useOwnerPayload(9));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current).toMatchObject({ payload: { tagline: 'Subnet B' }, source: 'chain' });
    });

    it('keeps the screener value when the chain read fails', async () => {
        mockScreener({ 6: encodedA });
        useSubnetIdentitiesMock.mockReturnValue({
            getIdentity: vi.fn(async () => undefined),
            getCachedIdentity: vi.fn(() => null),
            loading: false,
        });
        const { result } = renderHook(() => useOwnerPayload(6));
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current).toMatchObject({
            payload: { tagline: 'Subnet A' },
            source: 'screener',
        });
    });
});

describe('useOwnerPayload without a chain API', () => {
    function mockNoApi() {
        useSubtensorApiMock.mockReturnValue({
            api: null,
            isConnected: false,
            isLoading: true,
            reconnect: vi.fn(),
        });
    }

    it('stays unsettled while the API is connecting, then resolves when it arrives', async () => {
        const encodedA = (await encodePayload({ tagline: 'Subnet A' })).encoded;
        mockScreener({ 1: '' });
        mockChain({ 1: encodedA });
        mockNoApi();
        const { result, rerender } = renderHook(() => useOwnerPayload(1));
        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current.settled).toBe(false);
        expect(result.current.payload).toBeNull();

        useSubtensorApiMock.mockReturnValue({
            api,
            isConnected: true,
            isLoading: false,
            reconnect: vi.fn(),
        });
        rerender();
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current.payload?.tagline).toBe('Subnet A');
    });

    it('settles on the screener value after the bounded wait when no API ever comes', async () => {
        vi.useFakeTimers();
        try {
            const encodedA = (await encodePayload({ tagline: 'Subnet A' })).encoded;
            mockScreener({ 1: encodedA });
            mockChain({ 1: encodedA });
            mockNoApi();
            const { result } = renderHook(() => useOwnerPayload(1));
            await act(async () => {
                await Promise.resolve();
            });
            expect(result.current.settled).toBe(false);
            await act(async () => {
                vi.advanceTimersByTime(NO_API_SETTLE_TIMEOUT_MS + 1);
            });
            expect(result.current.settled).toBe(true);
            expect(result.current.payload?.tagline).toBe('Subnet A');
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('useOwnerPayload after the chain answered "no payload"', () => {
    it('stays settled on a same-subnet refresh and the screener does not paint over the chain answer', async () => {
        useSubtensorApiMock.mockReturnValue({
            api,
            isConnected: true,
            isLoading: false,
            reconnect: vi.fn(),
        });
        const encodedA = (await encodePayload({ tagline: 'Subnet A' })).encoded;
        // Chain says: no payload. Screener lags with an old payload.
        mockScreener({ 1: encodedA });
        mockChain({ 1: '' }, { cached: { 1: '' } });
        const { result, rerender } = renderHook(() => useOwnerPayload(1));
        await waitFor(() => expect(result.current.source).toBe('chain'));
        expect(result.current).toMatchObject({ payload: null, settled: true });

        const renders: { payload: string | undefined; settled: boolean }[] = [];
        const hold = { resolve: () => undefined };
        mockChain({ 1: '' }, { cached: { 1: '' }, hold });
        rerender();
        renders.push({ payload: result.current.payload?.tagline, settled: result.current.settled });
        // Let the screener step run while the chain read is held open.
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        renders.push({ payload: result.current.payload?.tagline, settled: result.current.settled });
        expect(renders.every(r => r.settled)).toBe(true);
        expect(renders.every(r => r.payload === undefined)).toBe(true);

        await act(async () => hold.resolve());
        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current).toMatchObject({ payload: null, source: 'chain', settled: true });
    });
});

describe('decodeOwnerPayloadCached', () => {
    it('retries after a failed decode instead of caching the null', async () => {
        const encoded = (await encodePayload({ tagline: 'Retry me' })).encoded;
        decodePayloadMock.mockResolvedValueOnce(null); // e.g. pako chunk failed to load
        expect(await decodeOwnerPayloadCached(encoded)).toBeNull();
        expect(await decodeOwnerPayloadCached(encoded)).toEqual({ tagline: 'Retry me' });
        // Now cached: a third call does not decode again.
        const calls = decodePayloadMock.mock.calls.length;
        expect(await decodeOwnerPayloadCached(encoded)).toEqual({ tagline: 'Retry me' });
        expect(decodePayloadMock.mock.calls.length).toBe(calls);
    });

    it('shares one in-flight decode between concurrent callers', async () => {
        const encoded = (await encodePayload({ tagline: 'Shared' })).encoded;
        const before = decodePayloadMock.mock.calls.length;
        const results = await Promise.all([
            decodeOwnerPayloadCached(encoded),
            decodeOwnerPayloadCached(encoded),
            decodeOwnerPayloadCached(encoded),
        ]);
        expect(results).toEqual([
            { tagline: 'Shared' },
            { tagline: 'Shared' },
            { tagline: 'Shared' },
        ]);
        expect(decodePayloadMock.mock.calls.length - before).toBe(1);
    });
});

describe('useOwnerPayload after a no-API settle', () => {
    it('unsettles again when the chain API arrives so fallbacks wait for the chain value', async () => {
        vi.useFakeTimers();
        try {
            const encodedA = (await encodePayload({ tagline: 'Subnet A' })).encoded;
            mockScreener({ 1: encodedA });
            mockChain({ 1: '' }); // chain says: no payload
            useSubtensorApiMock.mockReturnValue({
                api: null,
                isConnected: false,
                isLoading: true,
                reconnect: vi.fn(),
            });
            const { result, rerender } = renderHook(() => useOwnerPayload(1));
            await act(async () => {
                await Promise.resolve();
                vi.advanceTimersByTime(NO_API_SETTLE_TIMEOUT_MS + 1);
            });
            expect(result.current).toMatchObject({ settled: true, source: 'screener' });

            useSubtensorApiMock.mockReturnValue({
                api,
                isConnected: true,
                isLoading: false,
                reconnect: vi.fn(),
            });
            rerender();
            // First render after connect: back to waiting, old value kept.
            expect(result.current.settled).toBe(false);
            await act(async () => {
                await Promise.resolve();
                await Promise.resolve();
            });
            vi.useRealTimers();
            await waitFor(() => expect(result.current.settled).toBe(true));
            expect(result.current).toMatchObject({ payload: null, source: 'chain' });
        } finally {
            vi.useRealTimers();
        }
    });
});
