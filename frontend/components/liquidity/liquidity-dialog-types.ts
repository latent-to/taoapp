/**
 * Shared types for liquidity position dialogs
 * Centralizes common types used across Add/Modify liquidity dialogs
 */

export type TimeRange = '3d' | '2w' | '1m';

export interface ChartDataPoint {
    time: number;
    price: number;
    timestamp: string;
}

export interface Alert {
    id: string;
    type: 'success' | 'error' | 'warning';
    title: string;
    message: string;
    isVisible: boolean;
}

export interface PriceBounds {
    min: number;
    max: number;
}
