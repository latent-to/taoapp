import { useState, useCallback } from 'react';
import { ApiPromise } from '@polkadot/api';
import {
    getParentKeys,
    getTotalHotkeyAlpha,
    getValidatorTakeRate,
    checkChildKeys,
} from '@/lib/subtensor-utils';
import { ParentKeyData, ChildValidatorData } from '@/components/metagraph/ParentKeysTable';

interface UseValidatorDataReturn {
    parentKeysData: Map<string, ParentKeyData[]>;
    childValidatorData: Map<string, ChildValidatorData>;
    loadingParentKeys: Set<string>;
    hasParentKeys: Map<string, boolean>;
    fetchValidatorData: (
        api: ApiPromise,
        hotkey: string,
        netuid: number,
        forceRefresh?: boolean
    ) => Promise<void>;
    fetchValidatorsData: (
        api: ApiPromise,
        validators: Array<{ hotkey: string; uid: number }>,
        netuid: number
    ) => Promise<void>;
}

export function useValidatorData(): UseValidatorDataReturn {
    const [parentKeysData, setParentKeysData] = useState<Map<string, ParentKeyData[]>>(new Map());
    const [childValidatorData, setChildValidatorData] = useState<Map<string, ChildValidatorData>>(
        new Map()
    );
    const [loadingParentKeys, setLoadingParentKeys] = useState<Set<string>>(new Set());
    const [hasParentKeys, setHasParentKeys] = useState<Map<string, boolean>>(new Map());

    const calculateStakeWeight = (rootStake: number, alphaStake: number): number => {
        return rootStake * 0.18 + alphaStake;
    };

    const fetchChildValidatorData = async (
        api: ApiPromise,
        hotkey: string,
        netuid: number
    ): Promise<ChildValidatorData> => {
        const [rootStake, alphaStake, take] = await Promise.all([
            getTotalHotkeyAlpha(api, hotkey, 0),
            getTotalHotkeyAlpha(api, hotkey, netuid),
            getValidatorTakeRate(api, hotkey),
        ]);

        const pct =
            1 - (await checkChildKeys(api, hotkey, netuid)).reduce((sum, [p]) => sum + p, 0);

        return {
            hotkey,
            rootStake,
            alphaStake,
            stakeWeight: calculateStakeWeight(rootStake, alphaStake),
            take,
            percentage: pct,
        };
    };

    const fetchParentKeysData = async (
        api: ApiPromise,
        hotkey: string,
        netuid: number
    ): Promise<ParentKeyData[]> => {
        const parentKeys = await getParentKeys(api, hotkey, netuid);

        // Update hasParentKeys map
        setHasParentKeys(prev => new Map(prev).set(hotkey, parentKeys.length > 0));

        if (parentKeys.length === 0) {
            return [];
        }

        const parentKeysWithStake = await Promise.all(
            parentKeys.map(async ([percentage, address]) => {
                try {
                    const [rootStake, alphaStake, take] = await Promise.all([
                        getTotalHotkeyAlpha(api, address, 0),
                        getTotalHotkeyAlpha(api, address, netuid),
                        getValidatorTakeRate(api, address),
                    ]);

                    return {
                        percentage,
                        address,
                        rootStake,
                        alphaStake,
                        stakeWeight: calculateStakeWeight(rootStake, alphaStake),
                        take,
                    };
                } catch (error) {
                    console.error(`Error fetching stake for ${address}:`, error);
                    return {
                        percentage,
                        address,
                        rootStake: 0,
                        alphaStake: 0,
                        stakeWeight: 0,
                        take: 0,
                    };
                }
            })
        );

        return parentKeysWithStake;
    };

    const fetchValidatorData = useCallback(
        async (api: ApiPromise, hotkey: string, netuid: number, forceRefresh = false) => {
            // Skip if already loading, but allow refresh if forceRefresh is true
            if (loadingParentKeys.has(hotkey) || (!forceRefresh && parentKeysData.has(hotkey))) {
                return;
            }

            setLoadingParentKeys(prev => new Set(prev).add(hotkey));

            try {
                const [childData, parentData] = await Promise.all([
                    fetchChildValidatorData(api, hotkey, netuid),
                    fetchParentKeysData(api, hotkey, netuid),
                ]);

                setChildValidatorData(prev => new Map(prev).set(hotkey, childData));
                setParentKeysData(prev => new Map(prev).set(hotkey, parentData));
            } catch (error) {
                console.error('Error fetching validator data:', error);
            } finally {
                setLoadingParentKeys(prev => {
                    const newSet = new Set(prev);
                    newSet.delete(hotkey);
                    return newSet;
                });
            }
        },
        [loadingParentKeys, parentKeysData]
    );

    const fetchValidatorsData = useCallback(
        async (
            api: ApiPromise,
            validators: Array<{ hotkey: string; uid: number }>,
            netuid: number
        ) => {
            // Process validators in batches to prevent overwhelming the API and blocking rendering
            const BATCH_SIZE = 20;
            const BATCH_DELAY = 100; // 100ms delay between batches

            const processValidatorsBatch = async (
                batch: Array<{ hotkey: string; uid: number }>
            ) => {
                return Promise.allSettled(
                    batch.map(async validator => {
                        try {
                            const parentKeys = await getParentKeys(api, validator.hotkey, netuid);
                            return {
                                hotkey: validator.hotkey,
                                hasParentKeys: parentKeys.length > 0,
                            };
                        } catch (error) {
                            console.error(
                                `Error checking parent keys for ${validator.hotkey}:`,
                                error
                            );
                            return {
                                hotkey: validator.hotkey,
                                hasParentKeys: false,
                            };
                        }
                    })
                );
            };

            // Process all validators in batches
            const allResults: Array<
                PromiseSettledResult<{ hotkey: string; hasParentKeys: boolean }>
            > = [];

            for (let i = 0; i < validators.length; i += BATCH_SIZE) {
                const batch = validators.slice(i, i + BATCH_SIZE);
                const batchResults = await processValidatorsBatch(batch);
                allResults.push(...batchResults);

                // Update hasParentKeys map progressively for better UX
                const newHasParentKeys = new Map(hasParentKeys);
                batchResults.forEach(result => {
                    if (result.status === 'fulfilled') {
                        newHasParentKeys.set(result.value.hotkey, result.value.hasParentKeys);
                    }
                });
                setHasParentKeys(newHasParentKeys);

                // Small delay between batches to prevent blocking
                if (i + BATCH_SIZE < validators.length) {
                    await new Promise(resolve => setTimeout(resolve, BATCH_DELAY));
                }
            }

            const parentKeyChecks = allResults;

            // hasParentKeys map is already updated progressively above

            // Only fetch full data for validators that have parent keys
            const validatorsWithParentKeys = parentKeyChecks
                .filter(result => result.status === 'fulfilled' && result.value.hasParentKeys)
                .map(
                    result =>
                        (
                            result as PromiseFulfilledResult<{
                                hotkey: string;
                                hasParentKeys: boolean;
                            }>
                        ).value.hotkey
                );

            // Fetch full data for validators with parent keys (also in batches)
            if (validatorsWithParentKeys.length > 0) {
                const FULL_DATA_BATCH_SIZE = 5; // Smaller batches for full data fetching
                const FULL_DATA_DELAY = 200; // Longer delay for full data fetching

                // Process full data fetching in smaller batches
                for (let i = 0; i < validatorsWithParentKeys.length; i += FULL_DATA_BATCH_SIZE) {
                    const batch = validatorsWithParentKeys.slice(i, i + FULL_DATA_BATCH_SIZE);

                    // Set loading state for this batch
                    setLoadingParentKeys(prev => {
                        const newSet = new Set(prev);
                        batch.forEach(hotkey => newSet.add(hotkey));
                        return newSet;
                    });

                    try {
                        await Promise.allSettled(
                            batch.map(hotkey => fetchValidatorData(api, hotkey, netuid, false))
                        );
                    } finally {
                        // Clear loading state for this batch
                        setLoadingParentKeys(prev => {
                            const newSet = new Set(prev);
                            batch.forEach(hotkey => newSet.delete(hotkey));
                            return newSet;
                        });
                    }

                    // Delay between full data batches
                    if (i + FULL_DATA_BATCH_SIZE < validatorsWithParentKeys.length) {
                        await new Promise(resolve => setTimeout(resolve, FULL_DATA_DELAY));
                    }
                }
            }
        },
        [hasParentKeys, loadingParentKeys, fetchValidatorData]
    );

    return {
        parentKeysData,
        childValidatorData,
        loadingParentKeys,
        hasParentKeys,
        fetchValidatorData,
        fetchValidatorsData,
    };
}
