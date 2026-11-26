import { useCallback, useMemo, useState } from 'react';

import { useLocalStorage } from '@/hooks/use-local-storage';
import type { SubnetScreenerItem, SubnetTag } from '@/types';
import { filterSubnets } from '../utils/filtering';

interface UseSubnetFiltersParams {
    data: SubnetScreenerItem[];
    subnetTags: SubnetTag[];
}

interface UseSubnetFiltersResult {
    activeTab: 'all' | 'watchlist';
    setActiveTab: (value: 'all' | 'watchlist') => void;
    searchTerm: string;
    setSearchTerm: (value: string) => void;
    selectedTags: string[];
    setSelectedTags: (value: string[]) => void;
    showActiveOnly: boolean;
    setShowActiveOnly: (value: boolean) => void;
    watchlist: Set<number>;
    setWatchlist: (value: Set<number>) => void;
    toggleWatchlist: (netuid: number) => void;
    filteredData: SubnetScreenerItem[];
}

const WATCHLIST_SERIALIZER = {
    serializer: (value: Set<number>) => JSON.stringify(Array.from(value)),
    deserializer: (value: string) => {
        const parsedValue = JSON.parse(value);
        if (!Array.isArray(parsedValue)) {
            return new Set<number>();
        }

        return new Set<number>(
            parsedValue.reduce((acc: number[], item: number) => {
                if (Number.isFinite(item)) {
                    acc.push(item);
                }
                return acc;
            }, [])
        );
    },
};

export function useSubnetFilters({
    data,
    subnetTags,
}: UseSubnetFiltersParams): UseSubnetFiltersResult {
    const [activeTab, setActiveTab] = useState<'all' | 'watchlist'>('all');
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedTags, setSelectedTags] = useState<string[]>([]);
    const [showActiveOnly, setShowActiveOnly] = useLocalStorage<boolean>(
        'show-active-only-v0',
        true
    );
    const [watchlist, setWatchlist] = useLocalStorage<Set<number>>(
        'subnet-watchlist-v0',
        new Set(),
        WATCHLIST_SERIALIZER
    );

    const toggleWatchlist = useCallback(
        (netuid: number) => {
            setWatchlist(prev => {
                const next = new Set(prev);
                if (next.has(netuid)) {
                    next.delete(netuid);
                } else {
                    next.add(netuid);
                }
                return next;
            });
        },
        [setWatchlist]
    );

    const filteredData = useMemo(() => {
        return filterSubnets(data, {
            activeTab,
            watchlist,
            searchTerm,
            selectedTags,
            subnetTags,
            showActiveOnly,
        });
    }, [data, activeTab, watchlist, searchTerm, selectedTags, subnetTags, showActiveOnly]);

    return {
        activeTab,
        setActiveTab,
        searchTerm,
        setSearchTerm,
        selectedTags,
        setSelectedTags,
        showActiveOnly,
        setShowActiveOnly,
        watchlist,
        setWatchlist,
        toggleWatchlist,
        filteredData,
    };
}
