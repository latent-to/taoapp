import { describe, expect, it } from 'vitest';

import { filterSubnets } from '../utils/filtering';
import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem, SubnetTag } from '@/types';

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('filterSubnets', () => {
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
        const result = filterSubnets(subnets, {
            activeTab: 'watchlist',
            watchlist: new Set([3]),
            searchTerm: '',
            selectedTags: [],
            subnetTags: tags,
            showActiveOnly: false,
        });

        expect(result.map(item => item.netuid)).toEqual([3]);
    });

    it('filters by search term (name and netuid)', () => {
        const byName = filterSubnets(subnets, {
            activeTab: 'all',
            watchlist: new Set(),
            searchTerm: 'alp',
            selectedTags: [],
            subnetTags: tags,
            showActiveOnly: false,
        });
        expect(byName.map(item => item.netuid)).toEqual([1]);

        const byNetuid = filterSubnets(subnets, {
            activeTab: 'all',
            watchlist: new Set(),
            searchTerm: '2',
            selectedTags: [],
            subnetTags: tags,
            showActiveOnly: false,
        });
        expect(byNetuid.map(item => item.netuid)).toEqual([2]);
    });

    it('filters by selected tags', () => {
        const result = filterSubnets(subnets, {
            activeTab: 'all',
            watchlist: new Set(),
            searchTerm: '',
            selectedTags: ['defi'],
            subnetTags: tags,
            showActiveOnly: false,
        });

        expect(result.map(item => item.netuid)).toEqual([3]);
    });

    it('matches selected tags case-insensitively', () => {
        const result = filterSubnets(subnets, {
            activeTab: 'all',
            watchlist: new Set(),
            searchTerm: '',
            selectedTags: ['DeFi'],
            subnetTags: tags,
            showActiveOnly: false,
        });

        expect(result.map(item => item.netuid)).toEqual([3]);
    });

    it('filters out inactive subnets when showActiveOnly is true', () => {
        const result = filterSubnets(subnets, {
            activeTab: 'all',
            watchlist: new Set(),
            searchTerm: '',
            selectedTags: [],
            subnetTags: tags,
            showActiveOnly: true,
        });

        expect(result.map(item => item.netuid)).toEqual([1, 3]);
    });
});
