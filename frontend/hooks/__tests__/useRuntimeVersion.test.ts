import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ApiPromise } from '@polkadot/api';
import { useRuntimeVersion } from '@/hooks/useRuntimeVersion';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';

vi.mock('@/hooks/use-subtensor-api', () => ({ useSubtensorApi: vi.fn() }));

const useSubtensorApiMock = vi.mocked(useSubtensorApi);

function version(spec: number, name = 'node-subtensor') {
    return { specVersion: { toNumber: () => spec }, specName: { toString: () => name } };
}

describe('useRuntimeVersion', () => {
    beforeEach(() => vi.clearAllMocks());

    it('is null until the node is connected', () => {
        useSubtensorApiMock.mockReturnValue({
            api: null,
            isConnected: false,
            isLoading: false,
            reconnect: vi.fn(),
        });
        const { result } = renderHook(() => useRuntimeVersion());
        expect(result.current).toBeNull();
    });

    it('reads the connected node spec and follows upgrades', async () => {
        let onUpgrade: ((v: ReturnType<typeof version>) => void) | undefined;
        const unsub = vi.fn();
        const api = {
            runtimeVersion: version(472),
            rpc: {
                state: {
                    subscribeRuntimeVersion: vi.fn(
                        async (cb: (v: ReturnType<typeof version>) => void) => {
                            onUpgrade = cb;
                            return unsub;
                        }
                    ),
                },
            },
        } as unknown as ApiPromise;

        useSubtensorApiMock.mockReturnValue({
            api,
            isConnected: true,
            isLoading: false,
            reconnect: vi.fn(),
        });

        const { result, unmount } = renderHook(() => useRuntimeVersion());
        await waitFor(() =>
            expect(result.current).toEqual({ specVersion: 472, specName: 'node-subtensor' })
        );

        act(() => onUpgrade?.(version(473)));
        expect(result.current).toEqual({ specVersion: 473, specName: 'node-subtensor' });

        unmount();
        expect(unsub).toHaveBeenCalledOnce();
    });

    it('closes the subscription if the component unmounts before it opens', async () => {
        let resolveSub: (stop: () => void) => void = () => {};
        const unsub = vi.fn();
        const pending = new Promise<() => void>(resolve => {
            resolveSub = resolve;
        });
        const api = {
            runtimeVersion: version(472),
            rpc: {
                state: {
                    subscribeRuntimeVersion: vi.fn(() => pending),
                },
            },
        } as unknown as ApiPromise;

        useSubtensorApiMock.mockReturnValue({
            api,
            isConnected: true,
            isLoading: false,
            reconnect: vi.fn(),
        });

        const { unmount } = renderHook(() => useRuntimeVersion());
        unmount();

        await act(async () => {
            resolveSub(unsub);
            await pending;
        });
        expect(unsub).toHaveBeenCalledOnce();
    });

    it('keeps the last spec when the socket drops', async () => {
        const api = {
            runtimeVersion: version(472),
            rpc: { state: {} },
        } as unknown as ApiPromise;

        useSubtensorApiMock.mockReturnValue({
            api,
            isConnected: true,
            isLoading: false,
            reconnect: vi.fn(),
        });

        const { result, rerender } = renderHook(() => useRuntimeVersion());
        await waitFor(() => expect(result.current?.specVersion).toBe(472));

        useSubtensorApiMock.mockReturnValue({
            api: null,
            isConnected: false,
            isLoading: false,
            reconnect: vi.fn(),
        });
        rerender();
        expect(result.current).toEqual({ specVersion: 472, specName: 'node-subtensor' });
    });
});
