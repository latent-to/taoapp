import type { SubnetScreenerItem, SubnetTag } from '@/types';
import { matchesSelectedCategory } from './categories';
import { isInactiveSubnet } from './formatting';

export interface SubnetFilters {
    activeTab: 'all' | 'watchlist';
    watchlist: Set<number>;
    searchTerm: string;
    selectedTags: string[];
    subnetTags: SubnetTag[];
    showActiveOnly: boolean;
}

export function filterSubnets(
    data: SubnetScreenerItem[],
    { activeTab, watchlist, searchTerm, selectedTags, subnetTags, showActiveOnly }: SubnetFilters
): SubnetScreenerItem[] {
    return data.filter(item => {
        if (activeTab === 'watchlist' && !watchlist.has(item.netuid)) {
            return false;
        }

        if (searchTerm.trim() !== '') {
            const term = searchTerm.toLowerCase().trim();
            const matchesName = item.subnet_name?.toLowerCase().includes(term) ?? false;
            const matchesNetuid = String(item.netuid) === term;
            if (!matchesName && !matchesNetuid) {
                return false;
            }
        }

        if (selectedTags.length > 0) {
            const subnetTag = subnetTags.find(tag => tag.netuid === item.netuid);
            if (
                !subnetTag ||
                !subnetTag.tags.some(tag => matchesSelectedCategory(tag, selectedTags))
            ) {
                return false;
            }
        }

        return !(showActiveOnly && isInactiveSubnet(item));
    });
}
