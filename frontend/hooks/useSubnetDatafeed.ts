import { useMemo, useRef } from 'react';
import createDatafeed, { SubnetDatafeed } from '@/datafeed/datafeed';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { SubnetScreenerItem } from '@/types';

interface UseSubnetDatafeedProps {
    subnetInfo: SubnetScreenerItem;
    updateSubnetField?: (netuid: number, field: keyof SubnetScreenerItem, value: any) => void;
}

/**
 * Custom hook for creating and memoizing TradingView datafeed
 * Only recreates when subnet ID changes to prevent widget reloading
 */
export function useSubnetDatafeed({
    subnetInfo,
    updateSubnetField,
}: UseSubnetDatafeedProps): SubnetDatafeed {
    const subtensor = useSubtensorApi();
    // Outside the provider the context is an empty object; fall back to the OHLC stream there.
    const hasChainApi = 'api' in subtensor;

    // The datafeed outlives API (re)connections, so it reads the current instance through a
    // ref instead of being recreated, which would reload the widget.
    const apiRef = useRef(subtensor.api ?? null);
    apiRef.current = subtensor.api ?? null;

    const datafeed = useMemo(() => {
        return createDatafeed(
            subnetInfo,
            updateSubnetField,
            hasChainApi ? { getChainApi: () => apiRef.current } : {}
        );
        // Only depend on netuid to prevent unnecessary datafeed recreation
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [subnetInfo.netuid, updateSubnetField, hasChainApi]);

    return datafeed;
}
