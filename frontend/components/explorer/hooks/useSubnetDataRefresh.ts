import { useCallback, useEffect, type Dispatch, type SetStateAction } from 'react';

import type { SubnetTag } from '@/types';
import { fetchSubnetTagsClient } from '@/lib/explorer-client';

interface UseSubnetDataRefreshParams {
    isMounted: boolean;
    refetchScreener: () => Promise<unknown>;
    refetchSparklines: () => Promise<unknown>;
    setSubnetTags: Dispatch<SetStateAction<SubnetTag[]>>;
}

interface UseSubnetDataRefreshResult {
    refreshData: () => Promise<void>;
}

export function useSubnetDataRefresh({
    isMounted,
    refetchScreener,
    refetchSparklines,
    setSubnetTags,
}: UseSubnetDataRefreshParams): UseSubnetDataRefreshResult {
    const refreshData = useCallback(async () => {
        try {
            await Promise.all([refetchScreener(), refetchSparklines()]);
            const tags = await fetchSubnetTagsClient();
            setSubnetTags(tags);
        } catch (error) {
            console.error('Error refreshing subnet screener data:', error);
        }
    }, [refetchScreener, refetchSparklines, setSubnetTags]);

    // Screener already polls every 60s via useExplorerScreener. This timer
    // only refreshes sparklines and tags.
    const refreshAuxiliaryData = useCallback(async () => {
        try {
            await refetchSparklines();
            const tags = await fetchSubnetTagsClient();
            setSubnetTags(tags);
        } catch (error) {
            console.error('Error refreshing explorer auxiliary data:', error);
        }
    }, [refetchSparklines, setSubnetTags]);

    useEffect(() => {
        if (!isMounted) return;
        const refreshInterval = setInterval(
            () => {
                void refreshAuxiliaryData();
            },
            5 * 60 * 1000
        );

        return () => clearInterval(refreshInterval);
    }, [isMounted, refreshAuxiliaryData]);

    return { refreshData };
}
