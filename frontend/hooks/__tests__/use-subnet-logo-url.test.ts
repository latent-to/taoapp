import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { ApiPromise } from '@polkadot/api';
import { useSubnetLogoUrl } from '@/hooks/use-subnet-logo-url';
import { useSubnetIdentities } from '@/hooks/use-subnet-identities';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';

vi.mock('@/hooks/use-subnet-identities', () => ({ useSubnetIdentities: vi.fn() }));
vi.mock('@/hooks/use-subtensor-api', () => ({ useSubtensorApi: vi.fn() }));

const useSubnetIdentitiesMock = vi.mocked(useSubnetIdentities);
const useSubtensorApiMock = vi.mocked(useSubtensorApi);
const api = {} as ApiPromise;

function mock(options: {
    cached?: { logoUrl?: string } | null;
    chain?: { logoUrl?: string } | null | undefined;
    api?: boolean;
}) {
    useSubnetIdentitiesMock.mockReturnValue({
        getCachedIdentity: vi.fn(() => options.cached ?? null),
        getIdentity: vi.fn(async () => options.chain),
        loading: false,
    });
    useSubtensorApiMock.mockReturnValue({
        api: options.api === false ? null : api,
        isConnected: options.api !== false,
        isLoading: false,
        reconnect: vi.fn(),
    });
}

describe('useSubnetLogoUrl', () => {
    beforeEach(() => vi.clearAllMocks());

    it('is undefined until something is known', () => {
        mock({ cached: null, chain: undefined, api: false });
        const { result } = renderHook(() => useSubnetLogoUrl(4));
        expect(result.current).toBeUndefined();
    });

    it('paints the cached value first, then the chain value', async () => {
        mock({ cached: { logoUrl: 'https://c/old.png' }, chain: { logoUrl: 'https://c/new.png' } });
        const { result } = renderHook(() => useSubnetLogoUrl(4));
        expect(result.current).toBe('https://c/old.png');
        await waitFor(() => expect(result.current).toBe('https://c/new.png'));
    });

    it('reports an empty string when the subnet has no identity', async () => {
        mock({ cached: null, chain: null });
        const { result } = renderHook(() => useSubnetLogoUrl(4));
        await waitFor(() => expect(result.current).toBe(''));
    });

    it('keeps the last known value when the chain read fails', async () => {
        mock({ cached: { logoUrl: 'https://c/keep.png' }, chain: undefined });
        const { result } = renderHook(() => useSubnetLogoUrl(4));
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(result.current).toBe('https://c/keep.png');
    });
});

describe('useSubnetLogoUrl across subnet changes', () => {
    it('never returns the previous subnet URL under a new netuid, not even for one render', async () => {
        const byNetuid: Record<number, { logoUrl: string }> = {
            1: { logoUrl: 'https://c/one.png' },
            2: { logoUrl: 'https://c/two.png' },
        };
        useSubnetIdentitiesMock.mockReturnValue({
            getCachedIdentity: vi.fn(() => null), // nothing cached for either subnet
            getIdentity: vi.fn(async (_api: ApiPromise, netuid: number) => byNetuid[netuid]),
            loading: false,
        });
        useSubtensorApiMock.mockReturnValue({
            api,
            isConnected: true,
            isLoading: false,
            reconnect: vi.fn(),
        });
        const renders: { netuid: number; url: string | undefined }[] = [];
        const { result, rerender } = renderHook(
            ({ netuid }) => {
                const url = useSubnetLogoUrl(netuid);
                renders.push({ netuid, url });
                return url;
            },
            { initialProps: { netuid: 1 } }
        );
        await waitFor(() => expect(result.current).toBe('https://c/one.png'));
        rerender({ netuid: 2 });
        await waitFor(() => expect(result.current).toBe('https://c/two.png'));
        expect(renders.filter(r => r.netuid === 2 && r.url === 'https://c/one.png')).toEqual([]);
        expect(renders.find(r => r.netuid === 2)?.url).toBeUndefined();
    });

    it('serves the cache for the new subnet on the very first render after a switch', () => {
        const cache: Record<number, { logoUrl: string }> = {
            2: { logoUrl: 'https://c/cached-two.png' },
        };
        useSubnetIdentitiesMock.mockReturnValue({
            getCachedIdentity: vi.fn((netuid: number) => cache[netuid] ?? null),
            getIdentity: vi.fn(async () => undefined),
            loading: false,
        });
        useSubtensorApiMock.mockReturnValue({
            api: null,
            isConnected: false,
            isLoading: true,
            reconnect: vi.fn(),
        });
        const { result, rerender } = renderHook(({ netuid }) => useSubnetLogoUrl(netuid), {
            initialProps: { netuid: 1 },
        });
        expect(result.current).toBeUndefined();
        rerender({ netuid: 2 });
        expect(result.current).toBe('https://c/cached-two.png');
    });
});
