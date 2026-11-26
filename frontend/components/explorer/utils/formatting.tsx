import { SubnetScreenerItem } from '@/types';
import React from 'react';

/**
 * Formats a number with specified decimal places and adds thousand separators.
 * Only adds separators for numbers greater than 1000.
 *
 * @param value - The number to format
 * @param d - Number of decimal places
 * @returns Formatted string with thousand separators
 *
 * @example
 * formatNumber(1234.56, 2) // "1,234.56"
 * formatNumber(99.99, 2) // "99.99"
 */
export function formatNumber(value: number, d: number): string {
    const s = value.toFixed(d);
    if (value > 1000) {
        const parts = s.split('.');
        parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        return parts.join('.');
    }
    return s;
}

/**
 * Formats a percentage value with color coding.
 * Flat values that round to 0.00% are gray; gains are green and losses are red.
 *
 * @param value - The percentage value to format
 * @param noColor - If true, omits green and red. A value that rounds to 0.00% stays gray.
 * @returns React node with formatted percentage and optional color styling
 *
 * @example
 * formatPercentage(5.5) // <span className="text-emerald-400">5.50%</span>
 * formatPercentage(-2.3) // <span className="text-rose-400">-2.30%</span>
 * formatPercentage(0.004) // <span className="text-gray-500">0.00%</span>
 */
export function formatPercentage(value: number, noColor: boolean = false): React.ReactNode {
    const rounded = Number(value.toFixed(2));
    const formatted = `${rounded.toFixed(2)}%`;
    const colorClass =
        rounded === 0
            ? 'text-gray-500'
            : noColor
              ? ''
              : value > 0
                ? 'text-emerald-400'
                : 'text-rose-400';
    return <span className={colorClass}>{formatted}</span>;
}

/**
 * Checks if a subnet is considered inactive based on alpha_in threshold.
 * A subnet is inactive if alpha_in < 100.
 *
 * @param subnet - The subnet screener item to check
 * @returns True if subnet is inactive, false otherwise
 */
export function isInactiveSubnet(subnet: SubnetScreenerItem): boolean {
    return (subnet.alpha_in || 0) < 100;
}

/**
 * Gets the display name for a subnet, falling back to "Subnet {netuid}" if name is missing.
 *
 * @param subnet - The subnet screener item
 * @returns The subnet name or a default formatted name
 */
export function getSubnetDisplayName(subnet: SubnetScreenerItem): string {
    const name = subnet.subnet_name?.trim();
    return name ? name : `Subnet ${subnet.netuid}`;
}

/**
 * Type definition for column formatter functions.
 */
export type ColumnFormatter = (value: any, item?: SubnetScreenerItem) => React.ReactNode;

/**
 * Wraps a column formatter with an empty-state check.
 * Null, undefined, and exact zero render as a gray placeholder.
 * The label comes from the column definition and defaults to "0".
 *
 * @param formatter - Optional formatter function to wrap
 * @param emptyLabel - Gray placeholder for null or zero values
 * @param zeroIsValue - Exact 0 is a real value (e.g. a 0% owner share) and is formatted, not replaced
 * @returns Wrapped formatter function or undefined
 */
export function wrapFormatter(
    formatter?: ColumnFormatter,
    emptyLabel: string = '0',
    zeroIsValue: boolean = false
): ColumnFormatter | undefined {
    if (!formatter) return undefined;
    return (value: any, item?: SubnetScreenerItem) => {
        if (value == null || (!zeroIsValue && typeof value === 'number' && value === 0)) {
            return <span className="text-gray-500">{emptyLabel}</span>;
        }
        return formatter(value, item);
    };
}
