'use client';

import { useMemo, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SparklineDataPoint } from '@/types';
import { fetchSubnetSparklinesClient } from '@/lib/explorer-client';

const SPARKLINES_QUERY_KEY = ['sparklines'] as const;

function responseToMap(
    response: { sparklines: { netuid: number; data: SparklineDataPoint[] }[] } | undefined
): Map<number, SparklineDataPoint[]> {
    const map = new Map<number, SparklineDataPoint[]>();
    if (!response?.sparklines) return map;
    for (const s of response.sparklines) {
        map.set(s.netuid, s.data);
    }
    return map;
}

export function useExplorerSparklines(
    isMounted: boolean,
    mergeSparklines: (sparklines: Map<number, SparklineDataPoint[]>) => void
) {
    const query = useQuery({
        queryKey: SPARKLINES_QUERY_KEY,
        queryFn: () => fetchSubnetSparklinesClient({ hours: 24, points: 24 }),
        enabled: isMounted,
        staleTime: 60 * 1000,
    });

    const sparklineData = useMemo(() => responseToMap(query.data), [query.data]);

    useEffect(() => {
        if (sparklineData.size > 0) {
            mergeSparklines(sparklineData);
        }
    }, [sparklineData, mergeSparklines]);

    return {
        sparklineData,
        sparklineLoading: query.isLoading,
        refetch: query.refetch,
    };
}
