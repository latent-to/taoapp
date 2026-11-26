import { renderHook, act } from '@testing-library/react';
import { describe, expect, it, beforeEach } from 'vitest';

import { useSubnetFilters } from '../hooks/useSubnetFilters';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem, SubnetTag } from '@/types';

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('useSubnetFilters', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    const subnets = [
        createSubnet({ netuid: 1, subnet_name: 'Alpha', alpha_in: 200 }),
        createSubnet({ netuid: 2, subnet_name: 'Beta', alpha_in: 0 }),
        createSubnet({ netuid: 3, subnet_name: 'Gamma', alpha_in: 200 }),
    ];

    const tags: SubnetTag[] = [
        { netuid: 1, name: 'Alpha', tags: ['ai', 'infra'] },
        { netuid: 3, name: 'Gamma', tags: ['defi'] },
    ];

    it('filters by watchlist when activeTab is watchlist', () => {
        const { result } = renderHook(() => useSubnetFilters({ data: subnets, subnetTags: tags }));

        act(() => {
            result.current.setActiveTab('watchlist');
            result.current.toggleWatchlist(3);
        });

        expect(result.current.filteredData.map(item => item.netuid)).toEqual([3]);
    });

    it('filters by search term and selected tags', () => {
        const { result } = renderHook(() => useSubnetFilters({ data: subnets, subnetTags: tags }));

        act(() => {
            result.current.setSearchTerm('alp');
            result.current.setSelectedTags(['ai']);
        });

        expect(result.current.filteredData.map(item => item.netuid)).toEqual([1]);
    });

    it('filters inactive subnets when showActiveOnly is true', () => {
        const { result } = renderHook(() => useSubnetFilters({ data: subnets, subnetTags: tags }));

        act(() => {
            result.current.setShowActiveOnly(true);
        });

        expect(result.current.filteredData.map(item => item.netuid)).toEqual([1, 3]);
    });
});
