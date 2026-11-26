import { SubnetScreenerItem } from '@/types';

/**
 * Check if a subnet is inactive based on alpha_in threshold
 * A subnet is considered inactive if alpha_in < 100
 */
function isInactiveSubnet(subnet: SubnetScreenerItem): boolean {
    return (subnet.alpha_in || 0) < 100;
}

/**
 * Creates a sort comparator function for subnet screener items.
 *
 * Handles special cases:
 * - Price column: inactive subnets are placed at the bottom
 * - ATL/ATH columns: sorts by ratio (price/atl_60d or price/ath_60d) with null safety
 * - Sparkline column: sorts by last price value in the sparkline array (current price)
 * - String columns: uses localeCompare for proper alphabetical sorting
 * - Number columns: standard numeric comparison
 *
 * @param sortColumn - The column key to sort by
 * @param sortDirection - Sort direction ('asc' for ascending, 'desc' for descending)
 * @returns A comparator function compatible with Array.sort()
 *
 * @example
 * const sorted = data.sort(createSortComparator('price', 'desc'));
 */
export function createSortComparator(
    sortColumn: keyof SubnetScreenerItem,
    sortDirection: 'asc' | 'desc'
): (a: SubnetScreenerItem, b: SubnetScreenerItem) => number {
    return (a, b) => {
        // For price column, inactive subnets should be at the bottom
        if (sortColumn === 'price') {
            const aInactive = isInactiveSubnet(a);
            const bInactive = isInactiveSubnet(b);

            if (aInactive && !bInactive) return 1;
            if (!aInactive && bInactive) return -1;
        }

        // Special case for ATL/ATH sorting - sort by percentage change from low/high
        // Uses null-safe ratio calculation to prevent division by zero
        if (sortColumn === 'atl_60d') {
            const aRatio = a.atl_60d && a.atl_60d !== 0 ? a.price / a.atl_60d : 0;
            const bRatio = b.atl_60d && b.atl_60d !== 0 ? b.price / b.atl_60d : 0;
            return sortDirection === 'asc' ? aRatio - bRatio : bRatio - aRatio;
        }

        if (sortColumn === 'ath_60d') {
            const aRatio = a.ath_60d && a.ath_60d !== 0 ? a.price / a.ath_60d : 0;
            const bRatio = b.ath_60d && b.ath_60d !== 0 ? b.price / b.ath_60d : 0;
            return sortDirection === 'asc' ? aRatio - bRatio : bRatio - aRatio;
        }

        // Special case for sparkline_24h - sort by last price in the array (current price)
        if (sortColumn === 'sparkline_24h') {
            const aSparkline = a.sparkline_24h;
            const bSparkline = b.sparkline_24h;

            // Get last price from sparkline array, or use current price as fallback
            const aPrice =
                aSparkline && aSparkline.length > 0
                    ? aSparkline[aSparkline.length - 1].price
                    : a.price;
            const bPrice =
                bSparkline && bSparkline.length > 0
                    ? bSparkline[bSparkline.length - 1].price
                    : b.price;

            return sortDirection === 'asc' ? aPrice - bPrice : bPrice - aPrice;
        }

        // Handle different types of data
        if (typeof a[sortColumn] === 'string' && typeof b[sortColumn] === 'string') {
            return sortDirection === 'asc'
                ? (a[sortColumn] as string).localeCompare(b[sortColumn] as string)
                : (b[sortColumn] as string).localeCompare(a[sortColumn] as string);
        } else if (typeof a[sortColumn] === 'number' && typeof b[sortColumn] === 'number') {
            return sortDirection === 'asc'
                ? (a[sortColumn] as number) - (b[sortColumn] as number)
                : (b[sortColumn] as number) - (a[sortColumn] as number);
        } else {
            return 0;
        }
    };
}
