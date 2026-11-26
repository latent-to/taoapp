import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ApiPromise } from '@polkadot/api';
import { getSubnetsInfoV2 } from '@/lib/subtensor-utils';
import { resetSubnetIdentitiesCache, useSubnetIdentities } from '@/hooks/use-subnet-identities';

vi.mock('@/lib/subtensor-utils', () => ({ getSubnetsInfoV2: vi.fn() }));

const getSubnetsInfoV2Mock = vi.mocked(getSubnetsInfoV2);
const api = {} as ApiPromise;

function toHex(value: string): string {
    return '0x' + Buffer.from(value, 'utf8').toString('hex');
}

function chainResponse(additionalByNetuid: Record<number, string>) {
    return Object.entries(additionalByNetuid).map(([netuid, additional]) => ({
        netuid: Number(netuid),
        identity: { subnetName: toHex(`SN${netuid}`), additional: toHex(additional) },
    }));
}

describe('useSubnetIdentities cache', () => {
    beforeEach(() => {
        resetSubnetIdentitiesCache();
        getSubnetsInfoV2Mock.mockReset();
    });

    it('fetches once and serves every netuid from the shared result', async () => {
        getSubnetsInfoV2Mock.mockResolvedValue(chainResponse({ 1: 'one', 2: 'two' }));
        const { result } = renderHook(() => useSubnetIdentities());
        let first, second, missing;
        await act(async () => {
            [first, second, missing] = await Promise.all([
                result.current.getIdentity(api, 1),
                result.current.getIdentity(api, 2),
                result.current.getIdentity(api, 3),
            ]);
        });
        expect(first).toMatchObject({ additional: 'one' });
        expect(second).toMatchObject({ additional: 'two' });
        expect(missing).toBeNull(); // fresh all-subnets result: absent = no identity
        expect(getSubnetsInfoV2Mock).toHaveBeenCalledTimes(1);

        await act(async () => {
            await result.current.getIdentity(api, 1);
        });
        expect(getSubnetsInfoV2Mock).toHaveBeenCalledTimes(1);
    });

    it('forceRefresh bypasses a fresh cache', async () => {
        getSubnetsInfoV2Mock
            .mockResolvedValueOnce(chainResponse({ 1: 'old' }))
            .mockResolvedValueOnce(chainResponse({ 1: 'new' }));
        const { result } = renderHook(() => useSubnetIdentities());
        await act(async () => {
            expect(await result.current.getIdentity(api, 1)).toMatchObject({ additional: 'old' });
            expect(await result.current.getIdentity(api, 1, { forceRefresh: true })).toMatchObject({
                additional: 'new',
            });
        });
        expect(getSubnetsInfoV2Mock).toHaveBeenCalledTimes(2);
    });

    it('discards a fetch that was in flight when the cache was reset, then refetches', async () => {
        let releaseFirst: (value: unknown) => void = () => undefined;
        getSubnetsInfoV2Mock
            .mockImplementationOnce(
                () =>
                    new Promise(resolve => {
                        releaseFirst = () => resolve(chainResponse({ 1: 'pre-tx' }));
                    })
            )
            .mockResolvedValueOnce(chainResponse({ 1: 'post-tx' }));
        const { result } = renderHook(() => useSubnetIdentities());

        let identity: unknown;
        await act(async () => {
            const pending = result.current.getIdentity(api, 1);
            resetSubnetIdentitiesCache(); // transaction finalized mid-flight
            releaseFirst(undefined);
            identity = await pending;
        });
        expect(identity).toMatchObject({ additional: 'post-tx' });
        expect(getSubnetsInfoV2Mock).toHaveBeenCalledTimes(2);
    });

    it('returns undefined when the chain read fails and keeps nothing cached', async () => {
        getSubnetsInfoV2Mock.mockResolvedValue(null);
        const { result } = renderHook(() => useSubnetIdentities());
        let identity: unknown = 'unset';
        await act(async () => {
            identity = await result.current.getIdentity(api, 1);
        });
        expect(identity).toBeUndefined();
        expect(result.current.getCachedIdentity(1)).toBeNull();
    });
});
