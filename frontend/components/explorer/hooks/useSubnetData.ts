import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type Dispatch,
    type SetStateAction,
} from 'react';

import type { SparklineDataPoint, SubnetScreenerItem } from '@/types';
import { createSortComparator } from '../utils/sorting';

type UseSubnetDataParams = {
    subnetScreenerData: SubnetScreenerItem[];
    sortColumn: keyof SubnetScreenerItem;
    sortDirection: 'asc' | 'desc';
};

type UseSubnetDataResult = {
    data: SubnetScreenerItem[];
    setData: Dispatch<SetStateAction<SubnetScreenerItem[]>>;
    dataRef: { current: SubnetScreenerItem[] };
    updateData: (updater: (prev: SubnetScreenerItem[]) => SubnetScreenerItem[]) => void;
    mergeSparklines: (sparklines: Map<number, SparklineDataPoint[]>) => void;
    mergeEmaFlows: (emaFlows: Record<number, { value: number; excessTao: number }>) => void;
};

export function useSubnetData({
    subnetScreenerData,
    sortColumn,
    sortDirection,
}: UseSubnetDataParams): UseSubnetDataResult {
    // Initialize data from props; sorting is handled by useExplorerSort
    const [data, setData] = useState<SubnetScreenerItem[]>(() => {
        if (subnetScreenerData.length === 0) return [];
        return [...subnetScreenerData];
    });

    // Ref to track latest data for use in callbacks without stale closures
    const dataRef = useRef<SubnetScreenerItem[]>([]);
    useEffect(() => {
        dataRef.current = data;
    }, [data]);

    // Ref to track previous subnetScreenerData to detect actual changes
    const prevSubnetScreenerDataRef = useRef<SubnetScreenerItem[]>(subnetScreenerData);

    // Sync with new screener data, preserving client-only fields (sparklines, ema, chain_buys)
    useEffect(() => {
        if (prevSubnetScreenerDataRef.current === subnetScreenerData) {
            return;
        }

        prevSubnetScreenerDataRef.current = subnetScreenerData;

        if (subnetScreenerData.length === 0) {
            setData([]);
            return;
        }

        const current = dataRef.current;
        const currentNetuids = new Set(current.map(item => item.netuid));
        const newNetuids = new Set(subnetScreenerData.map(item => item.netuid));
        const netuidsChanged =
            currentNetuids.size !== newNetuids.size ||
            Array.from(newNetuids).some(netuid => !currentNetuids.has(netuid));

        const byNetuid = new Map(current.map(item => [item.netuid, item]));

        // Merge fresh data with preserved client fields per netuid
        const merged = subnetScreenerData.map(item => {
            const existing = byNetuid.get(item.netuid);
            return {
                ...item,
                sparkline_24h: existing?.sparkline_24h ?? item.sparkline_24h ?? [],
                ema_tao_flow: existing?.ema_tao_flow ?? item.ema_tao_flow,
                chain_buys: existing?.chain_buys ?? item.chain_buys,
            };
        });

        const sorted = [...merged].sort(
            createSortComparator(sortColumn || 'price', sortDirection || 'desc')
        );
        setData(sorted);
    }, [subnetScreenerData, sortColumn, sortDirection]);

    const updateData = useCallback(
        (updater: (prev: SubnetScreenerItem[]) => SubnetScreenerItem[]) => {
            setData(updater);
        },
        []
    );

    const mergeSparklines = useCallback((sparklines: Map<number, SparklineDataPoint[]>) => {
        setData(prev =>
            prev.map(item => ({
                ...item,
                sparkline_24h: sparklines.get(item.netuid) || [],
            }))
        );
    }, []);

    const mergeEmaFlows = useCallback(
        (emaFlows: Record<number, { value: number; excessTao: number }>) => {
            setData(prev =>
                prev.map(item => ({
                    ...item,
                    ema_tao_flow: emaFlows[item.netuid]?.value,
                    chain_buys: (emaFlows[item.netuid]?.excessTao || 0) * 7200,
                }))
            );
        },
        []
    );

    return { data, setData, dataRef, updateData, mergeSparklines, mergeEmaFlows };
}
