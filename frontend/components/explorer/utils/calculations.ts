import { SubnetScreenerItem, HistoricalTaoUsdPrice } from '@/types';
import { isInactiveSubnet } from './formatting';

/**
 * Market statistics calculated from subnet data.
 */
export interface MarketStats {
    totalMarketCap: number;
    totalFDV: number;
    total24hVolume: number;
}

/**
 * Calculates total market cap, FDV, and 24h volume from subnet data.
 * Optionally filters out inactive subnets.
 *
 * @param data - Array of subnet screener items
 * @param showActiveOnly - If true, excludes inactive subnets from calculations
 * @returns Object containing totalMarketCap, totalFDV, and total24hVolume
 */
export function calculateMarketStats(
    data: SubnetScreenerItem[],
    showActiveOnly: boolean
): MarketStats {
    let marketCap = 0;
    let fdv = 0;
    let volume = 0;

    // Single iteration through data instead of three separate filter/reduce operations
    for (const item of data) {
        // Skip inactive subnets if showActiveOnly is true
        if (showActiveOnly && isInactiveSubnet(item)) {
            continue;
        }

        marketCap += item.market_cap_tao || 0;
        fdv += item.fdv_tao || 0;
        volume += item.total_volume_tao_1d || 0;
    }

    return {
        totalMarketCap: marketCap,
        totalFDV: fdv,
        total24hVolume: volume,
    };
}

/**
 * Calculates the maximum absolute volume value from subnet data.
 * Used for scaling volume bars in the UI.
 *
 * @param data - Array of subnet screener items
 * @returns Maximum absolute volume value, or 10 if no data
 */
export function calculateMaxVolume(data: SubnetScreenerItem[]): number {
    if (!data || data.length === 0) return 10;

    const allVolumes = data.flatMap(item => [
        Math.abs(item.net_volume_tao_1h || 0),
        Math.abs(item.net_volume_tao_24h || 0),
        Math.abs(item.net_volume_tao_7d || 0),
    ]);

    return Math.max(...allVolumes, 1);
}

/**
 * Calculates custom tick marks for chart display.
 * Filters timestamps to show approximately 10 evenly spaced ticks.
 *
 * @param chartData - Array of historical TAO price data points
 * @returns Array of timestamp strings for chart ticks
 */
export function calculateCustomTicks(chartData: HistoricalTaoUsdPrice[]): string[] {
    if (!chartData?.length) return [];
    const seen = new Set<string>();
    const timestamps = chartData
        .map(d => {
            const date = new Date(d.timestamp);
            if (isNaN(date.getTime())) return null;
            const key = date.toISOString().split('T')[0];
            if (!seen.has(key)) {
                seen.add(key);
                return d.timestamp;
            }
            return null;
        })
        .filter(Boolean) as string[];

    if (timestamps.length <= 10) return timestamps;
    const step = Math.ceil(timestamps.length / 10);
    return timestamps.filter((_, i) => i % step === 0);
}
