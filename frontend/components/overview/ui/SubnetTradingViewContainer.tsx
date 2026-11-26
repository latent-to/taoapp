import { memo, Suspense } from 'react';
import dynamic from 'next/dynamic';
import type { ChartingLibraryWidgetOptions } from '@/lib/advanced-chart-types';
import type { SubnetScreenerItem } from '@/types';
import { FiLoader } from 'react-icons/fi';

interface SubnetTradingViewContainerProps {
    subnetInfo?: SubnetScreenerItem;
    isMobile: boolean;
    shouldRender: boolean;
    widgetProps: Partial<ChartingLibraryWidgetOptions>;
}

const ChartSkeleton = () => (
    <div className="bg-muted/20 flex h-full w-full animate-pulse items-center justify-center rounded-lg">
        <FiLoader className="text-muted-foreground h-6 w-6 animate-spin" />
    </div>
);

const CustomTradingViewChart = dynamic(
    () => import('@/components/tradingview/CustomTradingViewChart'),
    {
        ssr: false,
        loading: () => <ChartSkeleton />,
    }
);

function SubnetTradingViewContainerInner({
    subnetInfo,
    isMobile,
    shouldRender,
    widgetProps,
}: SubnetTradingViewContainerProps) {
    if (!subnetInfo || subnetInfo.netuid === 0) {
        return null;
    }

    if (!shouldRender) {
        return (
            <div className={`${isMobile ? 'mx-0 h-[400px]' : 'h-full w-full'}`}>
                <ChartSkeleton />
            </div>
        );
    }

    return (
        <div className={`${isMobile ? 'mx-0 h-[400px]' : 'h-full w-full'}`}>
            <Suspense fallback={<ChartSkeleton />}>
                <CustomTradingViewChart subnetInfo={subnetInfo} widgetProps={widgetProps} />
            </Suspense>
        </div>
    );
}

export const SubnetTradingViewContainer = memo(SubnetTradingViewContainerInner, (prev, next) => {
    return (
        prev.subnetInfo?.netuid === next.subnetInfo?.netuid &&
        prev.isMobile === next.isMobile &&
        prev.shouldRender === next.shouldRender &&
        prev.widgetProps.symbol === next.widgetProps.symbol
    );
});
