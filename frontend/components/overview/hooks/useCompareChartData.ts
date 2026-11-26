import { useCallback, useEffect, useRef, useState } from 'react';
import { format } from 'date-fns';
import { fetchDynamicInfoAnalytics } from '@/lib/tao-api-service';
import { processChartData } from '@/lib/data-utils';
import type { ChartDataPoint } from '@/types';

function formatDateForForm(date: Date | undefined): string {
    if (!date) return '';
    return format(date, 'yyyy-MM-dd');
}

function calculateInterval(start: Date, end?: Date): string {
    const endDate = end || new Date();
    const diffInHours = (endDate.getTime() - start.getTime()) / (1000 * 60 * 60);

    if (diffInHours < 84) return '15min';
    if (diffInHours < 168) return '30min';
    if (diffInHours < 252) return '45min';
    if (diffInHours < 336) return '1hour';
    if (diffInHours < 504) return '90min';
    if (diffInHours < 672) return '2hour';
    if (diffInHours < 1000) return '3hour';
    if (diffInHours < 1344) return '4hour';
    if (diffInHours < 1680) return '6hour';
    if (diffInHours < 3000) return '12hour';
    return '1day';
}

interface UseCompareChartDataProps {
    startDate?: Date;
    endDate?: Date;
    selectedNetuids: number[];
}

export function useCompareChartData({
    startDate,
    endDate,
    selectedNetuids,
}: UseCompareChartDataProps) {
    const [chartData, setChartData] = useState<ChartDataPoint[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);
    const requestIdRef = useRef(0);
    const selectedNetuidsKey = selectedNetuids.join(',');

    const fetchChart = useCallback(
        async (netuidsOverride?: number[]) => {
            const requestId = ++requestIdRef.current;
            setIsLoading(true);
            setError(null);

            try {
                const interval = startDate
                    ? calculateInterval(startDate, endDate || undefined)
                    : '1hour';
                const ids =
                    netuidsOverride ??
                    (selectedNetuidsKey ? selectedNetuidsKey.split(',').map(Number) : []);
                const netuids = ids.length > 0 ? ids.join(',') : '5,14';

                const params: {
                    interval: string;
                    netuid: string;
                    page_size: number;
                    start?: string;
                    end?: string;
                } = {
                    interval,
                    netuid: netuids,
                    page_size: 1000,
                };
                if (startDate) params.start = formatDateForForm(startDate);
                if (endDate) params.end = formatDateForForm(endDate);

                const data = await fetchDynamicInfoAnalytics(params);
                if (requestId !== requestIdRef.current) return;

                setChartData(processChartData(data));
            } catch (err) {
                if (requestId !== requestIdRef.current) return;
                setChartData([]);
                setError(err as Error);
            } finally {
                if (requestId === requestIdRef.current) {
                    setIsLoading(false);
                }
            }
        },
        [startDate, endDate, selectedNetuidsKey]
    );

    const fetchChartRef = useRef(fetchChart);
    fetchChartRef.current = fetchChart;

    const startKey = startDate ? formatDateForForm(startDate) : '';
    const endKey = endDate ? formatDateForForm(endDate) : '';

    // Refetch when the date range changes. Subnet changes go through fetchChart (submit/watchlist).
    useEffect(() => {
        void fetchChartRef.current();

        return () => {
            requestIdRef.current += 1;
        };
    }, [startKey, endKey]);

    return { chartData, isLoading, error, fetchChart };
}
