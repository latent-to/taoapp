/**
 * Data Processing Utilities
 * Helper functions for processing and transforming API data
 */

import { ChartDataPoint } from '@/types';
import { parseUtc } from '@/lib/format-date';

/**
 * Processes raw chart data to ensure timestamps are Date objects
 * and numeric values are properly formatted
 *
 * @param data - Raw data array from API
 * @returns Processed chart data with proper types
 */
export function processChartData<T extends Record<string, any>>(data: T[]): ChartDataPoint[] {
    if (!data?.length) return [];

    return data
        .map(item => ({
            timestamp: parseUtc(item.timestamp),
            ...Object.entries(item).reduce((acc: Record<string, number>, [key, value]) => {
                if (
                    key !== 'timestamp' &&
                    (typeof value === 'number' ||
                        (typeof value === 'string' && !isNaN(Number(value))))
                ) {
                    acc[key] = typeof value === 'number' ? value : Number(value) || 0;
                }
                return acc;
            }, {}),
        }))
        .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
}

/**
 * Formats a numeric value as a human-readable string with appropriate units
 * (e.g., K for thousands, M for millions, etc.)
 *
 * @param value - The numeric value to format
 * @param decimals - Number of decimal places to show (default: 2)
 * @returns Formatted string with appropriate unit suffix
 */
export function formatNumber(value: number, decimals = 2): string {
    if (value === 0) return '0';
    if (!value) return '-';

    const absValue = Math.abs(value);

    if (absValue >= 1e9) return `${(value / 1e9).toFixed(decimals)}B`;
    if (absValue >= 1e6) return `${(value / 1e6).toFixed(decimals)}M`;
    if (absValue >= 1e3) return `${(value / 1e3).toFixed(decimals)}K`;

    return value.toFixed(decimals);
}

// Function to convert fixed point numbers (U64F64) to float
export function fixedToFloat(fixed: any, fracBits: number = 64): number {
    try {
        // Extract the bits value from the fixed point number
        let data: bigint;

        // Handle different formats of the fixed point value
        if (
            typeof fixed === 'object' &&
            fixed.mantissa !== undefined &&
            fixed.exponent !== undefined
        ) {
            // Decimal form: mantissa * 10^exponent
            return Number(BigInt(fixed.mantissa.toString())) * 10 ** Number(fixed.exponent);
        } else if (typeof fixed === 'object' && fixed.bits) {
            // If it's an object with a bits property (hexadecimal string)
            const bitsHex = fixed.bits.toString();
            data = BigInt(bitsHex);
        } else if (fixed.toBigInt) {
            // If it has a toBigInt method
            data = fixed.toBigInt();
        } else {
            // Try direct conversion
            data = BigInt(fixed.toString());
        }

        // Create a mask for the fractional part (2^fracBits - 1)
        const fracMask = (BigInt(1) << BigInt(fracBits)) - BigInt(1);

        // Logical AND to get the fractional part
        const fractionalPart = data & fracMask;

        // Shift to get the integer part
        const integerPart = data >> BigInt(fracBits);

        // Convert to float
        const fracFloat = Number(fractionalPart) / Number(BigInt(1) << BigInt(fracBits));

        return Number(integerPart) + fracFloat;
    } catch (error) {
        console.log(`Error decoding fixed point value:`, fixed);
        return NaN;
    }
}

export function u64ToFloat(u64: string): number {
    return Number(BigInt(u64.replace(/,/g, ''))) / 10 ** 9;
}
