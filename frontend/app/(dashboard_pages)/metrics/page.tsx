// This is a Server Component (No 'use client' directive)

import { Suspense } from 'react';
import {
    fetchBasketStats,
    fetchEstimatedApy,
    fetchOverviewAnalytics,
    fetchFearGreedIndex,
} from '@/lib/tao-api-service';

import { processChartData } from '@/lib/data-utils';

import { TaoMarketOverview } from '@/components/overview/TaoMarketOverview';
import { Skeleton } from '@/components/ui/skeleton';
import { pageMetadata } from '@/lib/site-metadata';

export const metadata = pageMetadata({
    title: 'Metrics',
    description:
        'dTAO market overview: trading volume, TAO in subnets versus wallets, fear and greed index, estimated APY and basket stats for Bittensor.',
    path: '/metrics',
});

type PageProps = {
    searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

function calculateMacroInterval(start: string, end?: string): string {
    const startDate = new Date(start);
    const endDate = end ? new Date(end) : new Date();
    const diffInHours = (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60);
    if (diffInHours <= 72) return '5min';
    if (diffInHours <= 168) return '15min';
    if (diffInHours <= 360) return '30min';
    if (diffInHours <= 720) return '1hour';
    return '2hour';
}

function calculateApyInterval(start: string, end?: string): string {
    const startDate = new Date(start);
    const endDate = end ? new Date(end) : new Date();
    const diffInHours = (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60);
    if (diffInHours <= 360) return '1hour';
    if (diffInHours <= 720) return '2hour';
    return '4hour';
}

function MetricsChartsSkeleton() {
    return (
        <div className="space-y-4">
            <Skeleton className="h-[300px] w-full rounded-lg" />
            <Skeleton className="h-[300px] w-full rounded-lg" />
        </div>
    );
}

async function MetricsChartsSection({
    searchParams,
}: {
    searchParams: { [key: string]: string | string[] | undefined };
}) {
    const twoWeeksAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    twoWeeksAgo.setHours(0, 0, 0, 0);

    let startDateStr = twoWeeksAgo.toISOString().slice(0, 19).replace('T', ' ');
    let endDateStr: string | undefined = undefined;

    if (searchParams.start_date && typeof searchParams.start_date === 'string') {
        startDateStr = `${searchParams.start_date} 00:00`;
    }
    if (searchParams.end_date && typeof searchParams.end_date === 'string') {
        endDateStr = `${searchParams.end_date} 00:00`;
    }

    const [estimatedApyData, analyticsData, fearGreedIndexData, basketStatsData] =
        await Promise.all([
            fetchEstimatedApy({
                start: startDateStr,
                ...(endDateStr && { end: endDateStr }),
                page_size: 1000,
                interval: calculateApyInterval(startDateStr, endDateStr),
            }),
            fetchOverviewAnalytics({
                start: startDateStr,
                ...(endDateStr && { end: endDateStr }),
                page_size: 1000,
                interval: calculateMacroInterval(startDateStr, endDateStr),
            }),
            fetchFearGreedIndex(),
            fetchBasketStats({ start: startDateStr, end: endDateStr }),
        ]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chartData = processChartData(analyticsData as any[]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const estimatedApyChartData = processChartData(estimatedApyData as any[]);

    return (
        <TaoMarketOverview
            initialChartData={chartData}
            initialEstimatedApyData={estimatedApyChartData}
            initialBasketStatsData={basketStatsData}
            initialStartDate={startDateStr}
            initialFearGreedIndexData={fearGreedIndexData}
        />
    );
}

export default async function MetricsPage({ searchParams }: PageProps) {
    const params = await searchParams;

    return (
        <>
            <Suspense fallback={<MetricsChartsSkeleton />}>
                <MetricsChartsSection searchParams={params} />
            </Suspense>
        </>
    );
}
