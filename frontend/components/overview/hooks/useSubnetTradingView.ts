import { useState, useEffect, useMemo } from 'react';
import type { ChartingLibraryWidgetOptions, LanguageCode } from '@/lib/advanced-chart-types';
import type { SubnetScreenerItem } from '@/types';

interface UseSubnetTradingViewParams {
    subnetInfo?: SubnetScreenerItem;
    isMounted: boolean;
}

interface UseSubnetTradingViewResult {
    shouldRenderTradingView: boolean;
    defaultWidgetProps: Partial<ChartingLibraryWidgetOptions>;
}

export function useSubnetTradingView({
    subnetInfo,
    isMounted,
}: UseSubnetTradingViewParams): UseSubnetTradingViewResult {
    const [shouldRenderTradingView, setShouldRenderTradingView] = useState(false);

    useEffect(() => {
        if (isMounted && subnetInfo && subnetInfo.netuid !== 0) {
            import('@/components/tradingview/CustomTradingViewChart').catch(error => {
                console.error('Error preloading TradingView:', error);
            });

            const timer = setTimeout(() => {
                setShouldRenderTradingView(true);
            }, 150);

            return () => clearTimeout(timer);
        }
    }, [isMounted, subnetInfo]);

    const defaultWidgetProps = useMemo(
        (): Partial<ChartingLibraryWidgetOptions> => ({
            symbol: `${subnetInfo?.netuid}`,
            library_path: '/static/charting_library/',
            locale: 'en' as LanguageCode,
            client_id: 'tao.app',
            fullscreen: false,
            autosize: true,
        }),
        [subnetInfo?.netuid]
    );

    return {
        shouldRenderTradingView,
        defaultWidgetProps,
    };
}
