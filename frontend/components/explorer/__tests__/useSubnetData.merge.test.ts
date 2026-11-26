import { renderHook, act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useSubnetData } from '../hooks/useSubnetData';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem, SparklineDataPoint } from '@/types';

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('useSubnetData — merge behaviour', () => {
    it('preserves sparkline_24h when screener data refreshes', () => {
        const initial = [
            createSubnet({ netuid: 1, price: 1.0 }),
            createSubnet({ netuid: 2, price: 2.0 }),
        ];

        const { result, rerender } = renderHook(
            ({ subnetScreenerData }) =>
                useSubnetData({
                    subnetScreenerData,
                    sortColumn: 'netuid',
                    sortDirection: 'asc',
                }),
            { initialProps: { subnetScreenerData: initial } }
        );

        const sparklines = new Map<number, SparklineDataPoint[]>([
            [1, [{ timestamp: 1767225600, price: 10 }]],
            [2, [{ timestamp: 1767225600, price: 20 }]],
        ]);
        act(() => {
            result.current.mergeSparklines(sparklines);
        });

        const item1Before = result.current.data.find(d => d.netuid === 1)!;
        expect(item1Before.sparkline_24h).toHaveLength(1);
        expect(item1Before.sparkline_24h![0].price).toBe(10);

        const refreshed = [
            createSubnet({ netuid: 1, price: 1.5 }),
            createSubnet({ netuid: 2, price: 2.5 }),
        ];
        act(() => {
            rerender({ subnetScreenerData: refreshed });
        });

        const item1After = result.current.data.find(d => d.netuid === 1)!;
        expect(item1After.price).toBe(1.5);
        expect(item1After.sparkline_24h).toHaveLength(1);
        expect(item1After.sparkline_24h![0].price).toBe(10);

        const item2After = result.current.data.find(d => d.netuid === 2)!;
        expect(item2After.price).toBe(2.5);
        expect(item2After.sparkline_24h).toHaveLength(1);
        expect(item2After.sparkline_24h![0].price).toBe(20);
    });

    it('preserves ema_tao_flow and chain_buys on refresh', () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];

        const { result, rerender } = renderHook(
            ({ subnetScreenerData }) =>
                useSubnetData({
                    subnetScreenerData,
                    sortColumn: 'netuid',
                    sortDirection: 'asc',
                }),
            { initialProps: { subnetScreenerData: initial } }
        );

        act(() => {
            result.current.mergeEmaFlows({ 1: { value: 42, excessTao: 0.001 } });
        });

        const before = result.current.data.find(d => d.netuid === 1)!;
        expect(before.ema_tao_flow).toBe(42);
        expect(before.chain_buys).toBeCloseTo(0.001 * 7200);

        const refreshed = [createSubnet({ netuid: 1, price: 1.5 })];
        act(() => {
            rerender({ subnetScreenerData: refreshed });
        });

        const after = result.current.data.find(d => d.netuid === 1)!;
        expect(after.price).toBe(1.5);
        expect(after.ema_tao_flow).toBe(42);
    });

    it('handles new subnets appearing in refreshed data', () => {
        const initial = [createSubnet({ netuid: 1, price: 1.0 })];

        const { result, rerender } = renderHook(
            ({ subnetScreenerData }) =>
                useSubnetData({
                    subnetScreenerData,
                    sortColumn: 'netuid',
                    sortDirection: 'asc',
                }),
            { initialProps: { subnetScreenerData: initial } }
        );

        const refreshed = [
            createSubnet({ netuid: 1, price: 1.5 }),
            createSubnet({ netuid: 3, price: 3.0 }),
        ];
        act(() => {
            rerender({ subnetScreenerData: refreshed });
        });

        expect(result.current.data).toHaveLength(2);
        expect(result.current.data.map(d => d.netuid).sort()).toEqual([1, 3]);
    });

    it('does not re-sort when same reference is passed', () => {
        const initial = [
            createSubnet({ netuid: 2, price: 5 }),
            createSubnet({ netuid: 1, price: 10 }),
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

        const dataBefore = result.current.data;

        act(() => {
            rerender({ subnetScreenerData: initial });
        });

        expect(result.current.data).toBe(dataBefore);
    });
});
