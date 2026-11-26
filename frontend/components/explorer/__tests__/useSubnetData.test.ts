import { renderHook, act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useSubnetData } from '../hooks/useSubnetData';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem } from '@/types';

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('useSubnetData', () => {
    it('initializes data in the provided order', () => {
        const data = [
            createSubnet({ netuid: 1, price: 1, alpha_in: 200 }),
            createSubnet({ netuid: 2, price: 5, alpha_in: 200 }),
        ];

        const { result } = renderHook(() =>
            useSubnetData({
                subnetScreenerData: data,
                sortColumn: 'price',
                sortDirection: 'desc',
            })
        );

        expect(result.current.data.map(item => item.netuid)).toEqual([1, 2]);
    });

    it('syncs data when new netuids are introduced', () => {
        const initial = [createSubnet({ netuid: 1, price: 1, alpha_in: 200 })];
        const updated = [
            createSubnet({ netuid: 1, price: 1, alpha_in: 200 }),
            createSubnet({ netuid: 2, price: 2, alpha_in: 200 }),
        ];

        const { result, rerender } = renderHook(
            ({ subnetScreenerData }) =>
                useSubnetData({
                    subnetScreenerData,
                    sortColumn: 'price',
                    sortDirection: 'desc',
                }),
            { initialProps: { subnetScreenerData: initial } }
        );

        act(() => {
            rerender({ subnetScreenerData: updated });
        });

        expect(result.current.data.length).toBe(2);
        expect(result.current.data.map(item => item.netuid)).toEqual([2, 1]);
    });
});
