'use client';

import { useSubnetContext } from '@/context/subnet-context';
import { useWallet } from '@/context/wallet-context';
import { useSubnetDatafeed, useTradingViewWidget, useTradeShapes } from '@/hooks';
import { ChartConnectionStatus } from './ChartConnectionStatus';
import { TradeMarkerTooltip } from './TradeMarkerTooltip';
import type { ChartingLibraryWidgetOptions } from '@/lib/advanced-chart-types';
import type { SubnetScreenerItem } from '@/types';

interface CustomTradingViewChartProps {
    subnetInfo: SubnetScreenerItem;
    widgetProps?: Partial<ChartingLibraryWidgetOptions>;
}

export default function CustomTradingViewChart({
    subnetInfo,
    widgetProps = {},
}: CustomTradingViewChartProps) {
    const { updateSubnetField } = useSubnetContext();
    const { selectedAccount } = useWallet();

    const datafeed = useSubnetDatafeed({
        subnetInfo,
        updateSubnetField,
    });

    const { chartContainerRef, chartWidget, chartUnavailable } = useTradingViewWidget({
        netuid: subnetInfo.netuid,
        datafeed,
        widgetProps,
    });

    const { tooltip } = useTradeShapes({
        chartWidget,
        netuid: subnetInfo.netuid,
        selectedAccount,
    });

    return (
        <div className="relative h-full w-full">
            <div ref={chartContainerRef} className="h-full w-full" />
            {chartUnavailable && (
                <div
                    role="status"
                    className="text-muted-foreground absolute inset-0 flex items-center justify-center p-6 text-center text-sm"
                >
                    Advanced charts are not available on this installation.
                </div>
            )}
            {tooltip && (
                <TradeMarkerTooltip
                    tooltip={tooltip}
                    containerWidth={chartContainerRef.current?.clientWidth ?? 0}
                />
            )}
            {!chartUnavailable && (
                <ChartConnectionStatus connectionStatus={datafeed.connectionStatus} />
            )}
        </div>
    );
}
