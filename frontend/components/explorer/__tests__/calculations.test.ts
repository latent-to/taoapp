import { describe, expect, it } from 'vitest';

import { calculateMarketStats, calculateMaxVolume } from '../utils/calculations';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem } from '@/types';

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('calculateMarketStats', () => {
    it('sums totals and optionally excludes inactive subnets', () => {
        const data = [
            createSubnet({
                netuid: 1,
                market_cap_tao: 10,
                fdv_tao: 20,
                total_volume_tao_1d: 5,
                alpha_in: 200,
            }),
            createSubnet({
                netuid: 2,
                market_cap_tao: 100,
                fdv_tao: 200,
                total_volume_tao_1d: 50,
                alpha_in: 0,
            }),
        ];

        const all = calculateMarketStats(data, false);
        expect(all.totalMarketCap).toBe(110);
        expect(all.totalFDV).toBe(220);
        expect(all.total24hVolume).toBe(55);

        const activeOnly = calculateMarketStats(data, true);
        expect(activeOnly.totalMarketCap).toBe(10);
        expect(activeOnly.totalFDV).toBe(20);
        expect(activeOnly.total24hVolume).toBe(5);
    });
});

describe('calculateMaxVolume', () => {
    it('returns maximum absolute volume', () => {
        const data = [
            createSubnet({
                netuid: 1,
                net_volume_tao_1h: -10,
                net_volume_tao_24h: 5,
                net_volume_tao_7d: 2,
            }),
            createSubnet({
                netuid: 2,
                net_volume_tao_1h: 3,
                net_volume_tao_24h: -20,
                net_volume_tao_7d: 1,
            }),
        ];

        expect(calculateMaxVolume(data)).toBe(20);
    });

    it('returns 10 when data is empty', () => {
        expect(calculateMaxVolume([])).toBe(10);
    });
});
