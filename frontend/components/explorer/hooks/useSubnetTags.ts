import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import type { SubnetTag } from '@/types';
import { fetchSubnetTags } from '@/lib/tao-api-service';

const CACHE_KEY = 'subnet-tags-cache';
const CACHE_TTL = 1000 * 60 * 60 * 24; // 1 day

interface CachedTags {
    data: SubnetTag[];
    timestamp: number;
}

interface UseSubnetTagsParams {
    isMounted: boolean;
    /** Server-side prefetched data */
    initialData?: SubnetTag[];
}

interface UseSubnetTagsResult {
    subnetTags: SubnetTag[];
    setSubnetTags: Dispatch<SetStateAction<SubnetTag[]>>;
}

/**
 * Hook for managing subnet tags with server-side prefetch + localStorage cache.
 *
 * Priority:
 * 1. initialData from server (SSR) - shown immediately, no CLS
 * 2. localStorage cache - for SPA navigation
 * 3. Client fetch - fallback if no data available
 */
export function useSubnetTags({
    isMounted,
    initialData = [],
}: UseSubnetTagsParams): UseSubnetTagsResult {
    // Initialize with server data or cached data
    const [subnetTags, setSubnetTags] = useState<SubnetTag[]>(() => {
        // If we have server-side data, use it
        if (initialData.length > 0) {
            return initialData;
        }

        // Try to load from cache (for SPA navigation)
        if (typeof window !== 'undefined') {
            try {
                const cached = localStorage.getItem(CACHE_KEY);
                if (cached) {
                    const parsed: CachedTags = JSON.parse(cached);
                    // Check if cache is still valid
                    if (Date.now() - parsed.timestamp < CACHE_TTL) {
                        return parsed.data;
                    }
                }
            } catch {
                // Ignore cache errors
            }
        }

        return [];
    });

    // Save to cache when data changes
    useEffect(() => {
        if (subnetTags.length > 0 && typeof window !== 'undefined') {
            try {
                const cacheData: CachedTags = {
                    data: subnetTags,
                    timestamp: Date.now(),
                };
                localStorage.setItem(CACHE_KEY, JSON.stringify(cacheData));
            } catch {
                // Ignore storage errors
            }
        }
    }, [subnetTags]);

    // Sync with initialData when it changes (SSR hydration)
    useEffect(() => {
        if (initialData.length > 0 && subnetTags.length === 0) {
            setSubnetTags(initialData);
        }
    }, [initialData, subnetTags.length]);

    // Fetch fresh data only if we don't have any
    useEffect(() => {
        async function getSubnetTags() {
            // Skip if we already have data (from SSR or cache)
            if (subnetTags.length > 0) {
                return;
            }

            try {
                const tags = await fetchSubnetTags();
                setSubnetTags(tags);
            } catch (error) {
                console.error('Error fetching subnet tags:', error);
            }
        }

        if (isMounted) {
            getSubnetTags().catch(error => {
                console.error('Error fetching subnet tags:', error);
            });
        }
    }, [isMounted, subnetTags.length]);

    return { subnetTags, setSubnetTags };
}
