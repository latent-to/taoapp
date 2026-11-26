import { describe, expect, it } from 'vitest';

import { createSortComparator } from '../utils/sorting';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem } from '@/types';

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('createSortComparator', () => {
    it('pushes inactive subnets to the bottom when sorting by price', () => {
        const active = createSubnet({ netuid: 1, price: 10, alpha_in: 200 });
        const inactive = createSubnet({ netuid: 2, price: 1000, alpha_in: 0 });

        const result = [inactive, active].sort(createSortComparator('price', 'desc'));
        expect(result[0].netuid).toBe(active.netuid);
        expect(result[1].netuid).toBe(inactive.netuid);
    });

    it('sorts by atl_60d ratio', () => {
        const a = createSubnet({ netuid: 1, price: 10, atl_60d: 5 });
        const b = createSubnet({ netuid: 2, price: 10, atl_60d: 10 });

        const asc = [a, b].sort(createSortComparator('atl_60d', 'asc'));
        expect(asc[0].netuid).toBe(b.netuid); // 10/10 = 1, 10/5 = 2

        const desc = [a, b].sort(createSortComparator('atl_60d', 'desc'));
        expect(desc[0].netuid).toBe(a.netuid);
    });

    it('sorts by sparkline_24h last price with fallback to price', () => {
        const withSparkline = createSubnet({
            netuid: 1,
            price: 1,
            sparkline_24h: [
                { timestamp: 1, price: 1 },
                { timestamp: 2, price: 5 },
            ],
        });
        const fallback = createSubnet({ netuid: 2, price: 3, sparkline_24h: [] });

        const desc = [withSparkline, fallback].sort(createSortComparator('sparkline_24h', 'desc'));
        expect(desc[0].netuid).toBe(withSparkline.netuid);
    });

    it('sorts strings with localeCompare', () => {
        const a = createSubnet({ netuid: 1, subnet_name: 'Alpha' });
        const b = createSubnet({ netuid: 2, subnet_name: 'Beta' });

        const asc = [b, a].sort(createSortComparator('subnet_name', 'asc'));
        expect(asc[0].netuid).toBe(a.netuid);
    });
});
