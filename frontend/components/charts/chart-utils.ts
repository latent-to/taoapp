/**
 * Shared utilities for chart components
 */

/**
 * Formats a date to MM/DD format if at midnight, otherwise HH:MM
 *
 * @param date Date object to format
 * @returns Formatted date string
 */
export const dateFormatter = (date: Date | string): string => {
    const d = typeof date === 'string' ? new Date(date) : date;
    return d.getHours() === 0 && d.getMinutes() === 0
        ? `${d.getMonth() + 1}/${d.getDate()}`
        : `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
};

export const dateFormatter2 = (date: Date | string): string => {
    const d = typeof date === 'string' ? new Date(date) : date;
    return `${d.getMonth() + 1}/${d.getDate()}`;
};

/**
 * Formats a date to MM/DD HH:MM format for chart axes
 *
 * @param date Date object to format
 * @returns Formatted date string in MM/DD format
 */
export const dateTimeFormatter = (date: Date | string): string => {
    const d = typeof date === 'string' ? new Date(date) : date;
    return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${d.getMinutes()}`;
};

/**
 * Formats a number with specified decimal places
 *
 * @param value Number to format
 * @param decimals Number of decimal places (default: 2)
 * @param addPercent Whether to add % symbol (default: false)
 * @returns Formatted number string
 */
export const decimalFormatter = (
    value: number,
    decimals: number = 2,
    addPercent: boolean = false
): string => {
    // First, format the number with the specified decimal places
    const formatted = value.toFixed(decimals);

    // Split the formatted string into integer and decimal parts
    const parts = formatted.split('.');

    // Add commas to the integer part only
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');

    // Join the parts back together
    const result = parts.join('.');

    return addPercent ? `${result}%` : result;
};

/**
 * Formats large numbers with commas
 *
 * @param value Number to format
 * @param decimals Number of decimal places (default: 0)
 * @returns Formatted number string with commas
 */
export const numberWithCommas = (value: number, decimals: number = 0): string => {
    return Number(value).toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
    });
};

/**
 * Calculates a reasonable Y-axis domain based on data values
 *
 * @param data Array of data objects
 * @param key Property name to extract values from
 * @param defaultDomain Default domain to use if data is invalid
 * @returns [min, max] domain array
 */
export const calculateDomain = (
    data: Record<string, string | number | Date>[] | null | undefined,
    key: string,
    defaultDomain: [number, number] = [0, 100],
    padding_pct: number = 0.0001,
    remove_outliers: boolean = true
): [number, number] => {
    if (!data?.length) return defaultDomain;

    let values = data.map(item => Number(item[key]) || 0).sort((a, b) => a - b);

    if (remove_outliers) {
        // Calculate quartiles for outlier detection
        const q1Index = Math.floor(values.length * 0.05);
        const q3Index = Math.floor(values.length * 0.95);
        const q1 = values[q1Index];
        const q3 = values[q3Index];
        const iqr = q3 - q1;
        const lowerBound = q1 - 1.95 * iqr;
        const upperBound = q3 + 1.95 * iqr;

        // Filter out outliers
        values = values.filter(value => value >= lowerBound && value <= upperBound);
    }

    const maxValue = Math.max(...values);
    const minValue = Math.min(...values);

    if (maxValue <= 0 && minValue >= 0) return defaultDomain;
    // Create a nicely rounded upper and lower bounds
    const getBase = (value: number) => {
        const absValue = Math.abs(value);
        if (absValue < 10) return 1;
        if (absValue < 100) return 10;
        if (absValue < 1000) return 100;
        return 1000;
    };

    const upperBase = getBase(maxValue);
    const lowerBase = getBase(minValue);

    // Round up for upper bound (with 10% padding)
    const upperBoundRounded = Math.ceil((maxValue * (1 + padding_pct)) / upperBase) * upperBase;

    // Round down for lower bound (with 10% padding)
    // If minValue is positive, consider using 0 as lower bound
    let lowerBoundRounded;
    if (minValue > 0 && minValue / maxValue > 0.25) {
        // If min value is > 25% of max, start from calculated lower bound
        lowerBoundRounded = Math.floor((minValue * (1 - padding_pct)) / lowerBase) * lowerBase;
    } else if (minValue < 0) {
        // For negative values, add 10% padding
        lowerBoundRounded = Math.floor((minValue * (1 + padding_pct)) / lowerBase) * lowerBase;
    } else {
        // Otherwise start from 0
        lowerBoundRounded = 0;
    }

    return [lowerBoundRounded, upperBoundRounded];
};

/**
 * Standard chart configuration for consistent layouts
 */
export const standardChartConfig = {
    height: 230, // Standard height for all charts
    margin: { top: 0, right: 10, left: 0, bottom: 0 },
    // Y-axis settings
    yAxisWidth: 40, // Standard width for Y-axis - ensure all charts use this value
    // X-axis settings
    xAxisHeight: 32, // Standard height for X-axis
    xAxisAngle: -45, // Standard angle for x-axis labels
    // Tick settings (used by both axes)
    tickCount: 6, // Standard number of ticks on Y-axis
    tickSize: 5, // Standard tick size
    tickMargin: 5, // Standard tick margin
    fontSize: 10, // Standard font size for axis labels
};

/**
 * Creates standardized chart margins for aligning charts in a grid
 *
 * @returns Object with top, right, bottom, left margins
 */
export const getStandardChartMargins = () => ({
    top: 0,
    right: 10,
    left: 0,
    bottom: 0,
});

/**
 * Standardizes YAxis configuration for all charts in a dashboard
 * to ensure consistent alignment and scale
 *
 * @param dataKey The key to use for calculating domain
 * @param chartData The chart data array
 * @param width Standard width for all chart y-axes
 * @returns YAxis configuration object with standardized props
 */
export const standardizeYAxis = (
    dataKey: string,
    chartData: Record<string, string | number | Date>[],
    width: number = 40,
    tickCount: number = 6,
    decimals: number = 0
) => {
    return {
        className: 'text-xs text-muted-foreground',
        domain: calculateDomain(chartData, dataKey),
        allowDataOverflow: true,
        scale: 'linear' as const,
        tickCount: tickCount,
        tickSize: 5,
        tickMargin: 5,
        width: width,
        tick: { fontSize: 10 },
        tickFormatter: (value: number) => value.toFixed(decimals),
    };
};

/**
 * Standardizes XAxis configuration for all charts in a dashboard
 * to ensure consistent alignment and formatting
 *
 * @param height Standard height for all chart x-axes
 * @param tickSize Standard tick size
 * @param tickMargin Standard tick margin
 * @param fontSize Standard font size for x-axis labels
 * @returns XAxis configuration object with standardized props
 */
export const standardizeXAxis = (
    height: number = standardChartConfig.xAxisHeight,
    tickSize: number = standardChartConfig.tickSize,
    tickMargin: number = standardChartConfig.tickMargin,
    fontSize: number = standardChartConfig.fontSize,
    angle: number = standardChartConfig.xAxisAngle
) => {
    return {
        dataKey: 'timestamp',
        // textAnchor: "end",
        height: height,
        tick: { fontSize: fontSize },
        // tickSize: tickSize,
        // tickMargin: tickMargin,
        className: 'text-xs text-muted-foreground',
        tickFormatter: dateFormatter2,
        // minTickGap: 15
    };
};

/**
 * Splits data into above zero and below zero values
 *
 * @param data Array of data objects
 * @param key The key to use for determining if value is above/below zero
 * @returns Array of data objects with added above/below properties
 */
export const splitDataByZero = (
    data: Record<string, string | number | Date>[],
    key: string
): Record<string, string | number | Date | undefined>[] => {
    if (!data?.length) return [];

    // Create a combined dataset with both above and below properties
    const enhancedData = data.map(item => {
        const value = item[key];
        const numValue =
            typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : 0;

        return {
            ...item,
            above: numValue > 0 ? numValue : undefined,
            below: numValue < 0 ? numValue : undefined,
        };
    });

    return enhancedData;
};

/**
 * Formats numbers for chart ticks based on their magnitude
 *
 * @param value Number to format
 * @returns Formatted string with appropriate suffix (B, M, K)
 */
export const tickFormatter = (value: number): string => {
    // Intelligently format based on the magnitude of the value
    if (isNaN(value)) return '0';

    const absValue = Math.abs(value);

    if (absValue >= 1000000000) {
        // Billions
        return (value / 1000000000).toFixed(1) + 'B';
    } else if (absValue >= 1000000) {
        // Millions
        return (value / 1000000).toFixed(1) + 'M';
    } else if (absValue >= 1000) {
        // Thousands
        return (value / 1000).toFixed(0) + 'K';
    } else {
        // Small numbers
        return value.toFixed(0);
    }
};

// Primary chart color used across dashboard charts
export const PRIMARY_CHART_COLOR = '#8884d8';

// Pre-defined colors for validator lines
export const LINE_COLORS = [
    // Blues
    '#3b82f6', // blue
    '#6366f1', // indigo
    '#4f46e5', // indigo-600
    '#0ea5e9', // sky blue
    '#0369a1', // sky-700
    '#0891b2', // cyan

    // Greens
    '#4ade80', // green
    '#10b981', // emerald
    '#14b8a6', // teal
    '#0d9488', // teal-600
    '#65a30d', // lime

    // Purples
    '#8b5cf6', // violet
    '#7c3aed', // violet-600
    '#a855f7', // purple
    '#c026d3', // fuchsia

    // Reds and Oranges
    '#f43f5e', // red
    '#ef4444', // rose
    '#dc2626', // red-600
    '#ec4899', // pink
    '#f97316', // orange
    '#f59e0b', // amber
];

/**
 * Generates a consistent color for a validator name by hashing the string
 * This ensures the same validator gets the same color across different charts
 *
 * @param validatorName String identifier for the validator
 * @returns A color from the LINE_COLORS array
 */
export const getConsistentColor = (validatorName: string): string => {
    // Simple string hash function
    let hash = 0;
    for (let i = 0; i < validatorName.length; i++) {
        // Add character code and shift left by 5 bits for better distribution
        hash = (hash << 5) - hash + validatorName.charCodeAt(i);
        // Convert to 32-bit integer
        hash = hash & hash;
    }

    // Use absolute value to ensure positive index
    hash = Math.abs(hash);
    // Return color from array using modulo
    return LINE_COLORS[hash % LINE_COLORS.length];
};

export interface ProcessedDataPoint {
    timestamp: Date;
    [validatorName: string]: number | Date;
}
