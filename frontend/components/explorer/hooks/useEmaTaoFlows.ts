import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { SubnetScreenerItem } from '@/types';
import { subnetEmaTaoFlows } from '@/lib/subtensor-utils';
import type { ApiPromise } from '@polkadot/api';

type EmaFlowRecord = Record<
    number,
    {
        blockNumber: number;
        value: number;
        excessTao: number;
    }
>;

interface UseEmaTaoFlowsParams {
    api: ApiPromise | null;
    isConnected: boolean;
    data: SubnetScreenerItem[];
    mergeEmaFlows: (emaFlows: Record<number, { value: number; excessTao: number }>) => void;
}

interface UseEmaTaoFlowsResult {
    emaFlowLoading: boolean;
}

export function useEmaTaoFlows({
    api,
    isConnected,
    data,
    mergeEmaFlows,
}: UseEmaTaoFlowsParams): UseEmaTaoFlowsResult {
    const [emaFlowLoading, setEmaFlowLoading] = useState(true);
    const isFetchingRef = useRef(false);
    const isActiveRef = useRef(true);
    const netuidSignature = useMemo(() => {
        if (data.length === 0) return '';
        return data
            .map(item => item.netuid)
            .sort((a, b) => a - b)
            .join(',');
    }, [data]);

    useEffect(() => {
        isActiveRef.current = true;
        return () => {
            isActiveRef.current = false;
        };
    }, []);

    const fetchEmaTaoFlows = useCallback(async () => {
        if (!api || !isConnected || data.length === 0) return;
        if (isFetchingRef.current) return;

        isFetchingRef.current = true;
        if (isActiveRef.current) setEmaFlowLoading(true);

        try {
            const emaFlows = (await subnetEmaTaoFlows(api)) as EmaFlowRecord | null;
            if (emaFlows && isActiveRef.current) {
                mergeEmaFlows(emaFlows);
            }
        } catch (error) {
            console.error('Error fetching EMA TAO flows:', error);
        } finally {
            if (isActiveRef.current) {
                setEmaFlowLoading(false);
            }
            isFetchingRef.current = false;
        }
    }, [api, isConnected, data.length, mergeEmaFlows]);

    useEffect(() => {
        void fetchEmaTaoFlows();
    }, [fetchEmaTaoFlows, netuidSignature]);

    useEffect(() => {
        if (!api || !isConnected || data.length === 0) return;
        const refreshInterval = setInterval(
            () => {
                void fetchEmaTaoFlows();
            },
            5 * 60 * 1000
        );

        return () => clearInterval(refreshInterval);
    }, [api, isConnected, data.length, fetchEmaTaoFlows]);

    return { emaFlowLoading };
}
