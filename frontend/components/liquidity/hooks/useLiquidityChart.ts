/**
 * Hook for managing liquidity chart data and state
 * Handles OHLC data fetching, time range selection, and price bounds calculation
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { logDataError } from '@/lib/data-error';
import { fetchSubnetOhlcClient } from '@/lib/explorer-client';
import type { OhlcInterval } from '@/lib/subnet-ohlc';
import type { TimeRange, ChartDataPoint, PriceBounds } from '../liquidity-dialog-types';

/** Candles ending with the open one: 3 days at 15m, 2 weeks at 1h, 30 days at 4h. */
export const LIQUIDITY_CHART_CANDLES: Record<TimeRange, { interval: OhlcInterval; limit: number }> =
    {
        '3d': { interval: '15m', limit: 288 },
        '2w': { interval: '1h', limit: 336 },
        '1m': { interval: '4h', limit: 180 },
    };

interface UseLiquidityChartProps {
    netuid: number;
    currentPrice: number;
    isOpen: boolean;
}

export function useLiquidityChart({ netuid, currentPrice, isOpen }: UseLiquidityChartProps) {
    const [timeRange, setTimeRange] = useState<TimeRange>('2w');
    const [chartData, setChartData] = useState<ChartDataPoint[]>([]);
    const [isLoadingChart, setIsLoadingChart] = useState(false);
    const requestIdRef = useRef(0);

    // Fetch chart data when time range or subnet changes. Only the latest request may write state.
    useEffect(() => {
        if (!isOpen) return;

        const requestId = ++requestIdRef.current;

        async function loadChartData() {
            setIsLoadingChart(true);
            try {
                const response = await fetchSubnetOhlcClient({
                    netuid,
                    ...LIQUIDITY_CHART_CANDLES[timeRange],
                });

                if (requestId !== requestIdRef.current) return;

                const processedData: ChartDataPoint[] = response.data.map(point => ({
                    time: point.time_window_unix_ms,
                    price: point.close,
                    timestamp: new Date(point.time_window_unix_ms).toLocaleDateString(),
                }));

                setChartData(processedData);
            } catch (error) {
                if (requestId !== requestIdRef.current) return;
                logDataError(error, 'liquidity chart');
                setChartData([]);
            } finally {
                if (requestId === requestIdRef.current) {
                    setIsLoadingChart(false);
                }
            }
        }

        loadChartData();

        return () => {
            requestIdRef.current += 1;
        };
    }, [timeRange, netuid, isOpen]);

    // Calculate price bounds for the chart
    const priceBounds: PriceBounds = useMemo(() => {
        if (chartData.length === 0) {
            return { min: 0, max: currentPrice * 2 };
        }
        const prices = chartData.map(d => d.price);
        const chartMin = Math.min(...prices);
        const chartMax = Math.max(...prices);
        const range = chartMax - chartMin;
        return {
            min: Math.max(0, chartMin - range * 0.1),
            max: chartMax + range * 0.1,
        };
    }, [chartData, currentPrice]);

    return {
        timeRange,
        setTimeRange,
        chartData,
        isLoadingChart,
        priceBounds,
    };
}
