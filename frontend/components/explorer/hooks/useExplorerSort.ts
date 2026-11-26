import { useCallback, useEffect, useRef } from 'react';
import type { SubnetScreenerItem } from '@/types';
import { createSortComparator } from '../utils/sorting';

interface UseExplorerSortParams {
    isMounted: boolean;
    dataLength: number;
    updateData: (updater: (prev: SubnetScreenerItem[]) => SubnetScreenerItem[]) => void;
    sortColumn: keyof SubnetScreenerItem;
    sortDirection: 'asc' | 'desc';
    setSortColumn: (value: keyof SubnetScreenerItem) => void;
    setSortDirection: (value: 'asc' | 'desc') => void;
}

interface UseExplorerSortResult {
    sortColumn: keyof SubnetScreenerItem;
    sortDirection: 'asc' | 'desc';
    handleSort: (column: keyof SubnetScreenerItem) => void;
}

export function useExplorerSort({
    isMounted,
    dataLength,
    updateData,
    sortColumn,
    sortDirection,
    setSortColumn,
    setSortDirection,
}: UseExplorerSortParams): UseExplorerSortResult {
    const hasAppliedInitialSort = useRef(false);

    useEffect(() => {
        if (!isMounted || dataLength === 0 || hasAppliedInitialSort.current) return;
        updateData(prev => [...prev].sort(createSortComparator(sortColumn, sortDirection)));
        hasAppliedInitialSort.current = true;
    }, [isMounted, dataLength, sortColumn, sortDirection, updateData]);

    const handleSort = useCallback(
        (column: keyof SubnetScreenerItem) => {
            const newDirection =
                sortColumn === column ? (sortDirection === 'asc' ? 'desc' : 'asc') : 'asc';
            setSortDirection(newDirection);
            setSortColumn(column);
            updateData(prev => [...prev].sort(createSortComparator(column, newDirection)));
        },
        [sortColumn, sortDirection, setSortColumn, setSortDirection, updateData]
    );

    return { sortColumn, sortDirection, handleSort };
}
