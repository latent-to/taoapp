import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useSubnetDataRefresh } from '../hooks/useSubnetDataRefresh';

vi.mock('@/lib/explorer-client', () => ({
    fetchSubnetTagsClient: vi.fn(),
}));

describe('useSubnetDataRefresh', () => {
    it('calls refetchScreener, refetchSparklines, then fetches tags', async () => {
        const { fetchSubnetTagsClient } = await import('@/lib/explorer-client');

        (fetchSubnetTagsClient as ReturnType<typeof vi.fn>).mockResolvedValue([
            { netuid: 1, name: 'Alpha', tags: ['ai'] },
        ]);

        const refetchScreener = vi.fn().mockResolvedValue(undefined);
        const refetchSparklines = vi.fn().mockResolvedValue(undefined);
        const setSubnetTags = vi.fn();

        const { result } = renderHook(() =>
            useSubnetDataRefresh({
                isMounted: false,
                refetchScreener,
                refetchSparklines,
                setSubnetTags,
            })
        );

        await act(async () => {
            await result.current.refreshData();
        });

        expect(refetchScreener).toHaveBeenCalledTimes(1);
        expect(refetchSparklines).toHaveBeenCalledTimes(1);
        expect(setSubnetTags).toHaveBeenCalledTimes(1);
    });
});
