import { describe, expect, it } from 'vitest';

import { defaultSubnetScreenerItem } from '@/lib/utils';
import type { SubnetScreenerItem, SubnetTag } from '@/types';
import {
    matchesSelectedCategory,
    resolveSubnetTags,
    uniqueCategoryChips,
} from '../utils/categories';

function createSubnet(overrides: Partial<SubnetScreenerItem>): SubnetScreenerItem {
    return { ...defaultSubnetScreenerItem(), ...overrides };
}

describe('resolveSubnetTags', () => {
    const fallback: SubnetTag[] = [
        { netuid: 1, name: 'Alpha', tags: ['Sheet A'] },
        { netuid: 2, name: 'Beta', tags: ['Sheet B', 'Sheet C'] },
        { netuid: 3, name: 'Gamma', tags: [] },
        { netuid: 9, name: 'NotInScreener', tags: ['Sheet Z'] },
    ];

    it('uses the owner preset label when the screener row has one', () => {
        const data = [createSubnet({ netuid: 1, subnet_name: 'Alpha', category: 'agents' })];
        expect(resolveSubnetTags(data, fallback)).toEqual([
            { netuid: 1, name: 'Alpha', tags: ['Agents'] },
        ]);
    });

    it('keeps a custom owner category, formatted', () => {
        const data = [createSubnet({ netuid: 1, subnet_name: 'Alpha', category: ' deSci ' })];
        expect(resolveSubnetTags(data, fallback)).toEqual([
            { netuid: 1, name: 'Alpha', tags: ['DeSci'] },
        ]);
    });

    it('falls back to the curated entry when no owner category is set', () => {
        const data = [
            createSubnet({ netuid: 2, subnet_name: 'Beta', category: '' }),
            createSubnet({ netuid: 4, subnet_name: 'Delta' }),
        ];
        expect(resolveSubnetTags(data, fallback)).toEqual([
            { netuid: 2, name: 'Beta', tags: ['Sheet B', 'Sheet C'] },
        ]);
    });

    it('treats a blank category as unset', () => {
        const data = [createSubnet({ netuid: 1, subnet_name: 'Alpha', category: '   ' })];
        expect(resolveSubnetTags(data, fallback)).toEqual([
            { netuid: 1, name: 'Alpha', tags: ['Sheet A'] },
        ]);
    });

    it('formats each row on its own, independent of data order', () => {
        const data = [
            createSubnet({ netuid: 1, subnet_name: 'A', category: 'DeFi' }),
            createSubnet({ netuid: 2, subnet_name: 'B', category: 'defi' }),
            createSubnet({ netuid: 3, subnet_name: 'C', category: 'AGENTS' }),
            createSubnet({ netuid: 4, subnet_name: 'D' }),
        ];
        const sheet: SubnetTag[] = [{ netuid: 4, name: 'D', tags: ['Agents', 'agents'] }];
        const expected = [
            { netuid: 1, name: 'A', tags: ['DeFi'] },
            { netuid: 2, name: 'B', tags: ['Defi'] },
            { netuid: 3, name: 'C', tags: ['Agents'] },
            { netuid: 4, name: 'D', tags: ['Agents'] },
        ];
        expect(resolveSubnetTags(data, sheet)).toEqual(expected);
        expect(resolveSubnetTags([...data].reverse(), sheet)).toEqual([...expected].reverse());
    });

    it('ignores owner free-text tags and empty fallback entries', () => {
        const data = [
            createSubnet({ netuid: 3, subnet_name: 'Gamma', tags: ['llm', 'gpu'] }),
            createSubnet({ netuid: 5, subnet_name: 'Epsilon', tags: ['llm'] }),
        ];
        expect(resolveSubnetTags(data, fallback)).toEqual([]);
    });

    it('only returns subnets present in the screener data', () => {
        const data = [createSubnet({ netuid: 1, subnet_name: 'Alpha' })];
        expect(resolveSubnetTags(data, fallback).map(entry => entry.netuid)).toEqual([1]);
    });
});

describe('matchesSelectedCategory', () => {
    it('compares by case-insensitive key', () => {
        expect(matchesSelectedCategory('DeFi', ['defi'])).toBe(true);
        expect(matchesSelectedCategory(' agents ', ['Agents'])).toBe(true);
        expect(matchesSelectedCategory('DeSci', ['defi'])).toBe(false);
        expect(matchesSelectedCategory('DeFi', [])).toBe(false);
    });
});

describe('uniqueCategoryChips', () => {
    const subnetTags: SubnetTag[] = [
        { netuid: 1, name: 'A', tags: ['Defi'] },
        { netuid: 2, name: 'B', tags: ['DeFi'] },
        { netuid: 3, name: 'C', tags: ['Agents'] },
        { netuid: 4, name: 'D', tags: ['Compute', 'agents'] },
    ];

    it('emits one chip per key with a stable label regardless of row order', () => {
        const forward = uniqueCategoryChips(subnetTags, []);
        const reversed = uniqueCategoryChips([...subnetTags].reverse(), []);
        expect(forward).toEqual(['Agents', 'Compute', 'DeFi']);
        expect(reversed).toEqual(forward);
    });

    it('puts selected chips first, matched by key', () => {
        expect(uniqueCategoryChips(subnetTags, ['defi'])).toEqual(['DeFi', 'Agents', 'Compute']);
    });
});
