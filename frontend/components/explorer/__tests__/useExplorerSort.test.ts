import { renderHook, act } from '@testing-library/react';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { useState } from 'react';

import { useExplorerSort } from '../hooks/useExplorerSort';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem } from '@/types';

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('useExplorerSort', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('initializes with default sort preferences', () => {
        const updateData = vi.fn();
        const { result } = renderHook(() => {
            const [sortColumn, setSortColumn] = useState<keyof SubnetScreenerItem>('price');
            const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
            return useExplorerSort({
                isMounted: false,
                dataLength: 0,
                updateData,
                sortColumn,
                sortDirection,
                setSortColumn,
                setSortDirection,
            });
        });

        expect(result.current.sortColumn).toBe('price');
        expect(result.current.sortDirection).toBe('desc');
    });

    it('applies initial sort on mount when data is present', () => {
        const updateData = vi.fn();

        renderHook(() => {
            const [sortColumn, setSortColumn] = useState<keyof SubnetScreenerItem>('price');
            const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
            return useExplorerSort({
                isMounted: true,
                dataLength: 2,
                updateData,
                sortColumn,
                sortDirection,
                setSortColumn,
                setSortDirection,
            });
        });

        expect(updateData).toHaveBeenCalledTimes(1);
    });

    it('sorts data when handleSort is called', () => {
        const updateData = vi.fn();
        const { result } = renderHook(() => {
            const [sortColumn, setSortColumn] = useState<keyof SubnetScreenerItem>('price');
            const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
            return useExplorerSort({
                isMounted: true,
                dataLength: 2,
                updateData,
                sortColumn,
                sortDirection,
                setSortColumn,
                setSortDirection,
            });
        });

        act(() => {
            result.current.handleSort('price');
        });

        expect(updateData).toHaveBeenCalled();
        const updater = updateData.mock.calls[updateData.mock.calls.length - 1][0] as (
            prev: SubnetScreenerItem[]
        ) => SubnetScreenerItem[];

        const data = [
            createSubnet({ netuid: 1, price: 1, alpha_in: 200 }),
            createSubnet({ netuid: 2, price: 5, alpha_in: 200 }),
        ];
        const sorted = updater(data).map(item => item.netuid);
        expect(sorted).toEqual([1, 2]);
    });
});
