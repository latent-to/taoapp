import { SubnetScreenerItem, SparklineDataPoint } from '@/types';
import Link from 'next/link';
import React from 'react';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import {
    formatNumber,
    formatPercentage,
    getSubnetDisplayName,
    type ColumnFormatter,
} from './formatting';

/**
 * Dependencies required for creating column formatters.
 */
export interface FormatterDependencies {
    showInUSD: boolean;
    taoMetricsPrice: number | null;
    sparklineData: Map<number, SparklineDataPoint[]>;
    sparklineLoading: boolean;
    emaFlowLoading: boolean;
    isConnected: boolean;
    maxVolumeValue: number;
}

/**
 * Creates a volume bar formatter for net volume columns.
 * Displays a colored bar with the volume value.
 */
function createVolumeBarFormatter(
    showInUSD: boolean,
    taoMetricsPrice: number | null,
    maxVolumeValue: number
): ColumnFormatter {
    return (value: number): React.ReactNode => {
        // Determine if volume is positive or negative
        const isPositive = value >= 0;

        // Calculate percentage width (use absolute value for sizing)
        const absValue = Math.abs(value);
        const percentWidth = Math.min(100, (absValue / maxVolumeValue) * 100);

        return (
            <div className="relative flex h-full w-full items-center justify-end">
                {/* Background bar — full row height, grows from right */}
                <div
                    className={`absolute top-0 right-0 bottom-0 ${isPositive ? 'bg-emerald-500' : 'bg-rose-500'}`}
                    style={{
                        width: `${percentWidth}%`,
                        opacity: 0.2,
                        borderRadius: '2px',
                    }}
                />
                {/* Text — vertically centered, right-aligned */}
                <span
                    className="relative z-10 font-medium"
                    style={{ textShadow: '0px 0px 2px rgba(0,0,0,0.8)' }}
                >
                    {showInUSD
                        ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e3, 0) + 'k'
                        : formatNumber(value, 0)}
                </span>
            </div>
        );
    };
}

/**
 * Creates a formatter for EMA flow and chain buys columns.
 * Handles loading states and USD/TAO display.
 */
function createEmaFlowFormatter(
    showInUSD: boolean,
    taoMetricsPrice: number | null,
    emaFlowLoading: boolean,
    isConnected: boolean
): ColumnFormatter {
    return (value: number): React.ReactNode =>
        value != null && value !== 0 ? (
            showInUSD ? (
                '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e3, 2) + 'k'
            ) : (
                formatNumber(value, 4)
            )
        ) : value === 0 ? (
            <span className="text-gray-500">0</span>
        ) : emaFlowLoading || !isConnected ? (
            <span className="bg-muted inline-block h-4 w-8 animate-pulse rounded" />
        ) : (
            <span className="text-gray-500">0</span>
        );
}

/**
 * Creates a complete set of column formatters based on provided dependencies.
 * Each formatter handles the display logic for a specific column type.
 *
 * @param deps - Dependencies including display preferences and data state
 * @returns Object mapping column keys to their formatter functions
 */
export function createColumnFormatters(
    deps: FormatterDependencies
): Partial<Record<keyof SubnetScreenerItem, ColumnFormatter>> {
    const {
        showInUSD,
        taoMetricsPrice,
        sparklineData,
        sparklineLoading,
        emaFlowLoading,
        isConnected,
        maxVolumeValue,
    } = deps;

    // Create reusable formatters
    const volumeBarFormatter = createVolumeBarFormatter(showInUSD, taoMetricsPrice, maxVolumeValue);
    const emaFlowFormatter = createEmaFlowFormatter(
        showInUSD,
        taoMetricsPrice,
        emaFlowLoading,
        isConnected
    );

    const priceFormatter = (value: number): React.ReactNode =>
        showInUSD ? '$' + formatNumber(value * (taoMetricsPrice || 1), 2) : formatNumber(value, 6);

    return {
        netuid: (value: number, item?: SubnetScreenerItem): React.ReactNode => {
            return item ? (
                <Link
                    href={`/subnets/${item.netuid}`}
                    prefetch={false}
                    className="text-primary hover:underline"
                >
                    {value}
                </Link>
            ) : (
                value
            );
        },
        subnet_name: (value: string, item?: SubnetScreenerItem): React.ReactNode =>
            item ? (
                <div className="flex items-center gap-2">
                    <SubnetLogo netuid={item.netuid} size="sm" />
                    <Link
                        href={`/subnets/${item.netuid}`}
                        prefetch={false}
                        className="text-primary truncate hover:underline"
                    >
                        {getSubnetDisplayName(item)}
                    </Link>
                </div>
            ) : (
                value
            ),
        price: priceFormatter,
        price_1h_pct_change: (value: number): React.ReactNode => formatPercentage(value),
        price_1d_pct_change: (value: number): React.ReactNode => formatPercentage(value),
        price_7d_pct_change: (value: number): React.ReactNode => formatPercentage(value),
        price_1m_pct_change: (value: number): React.ReactNode => formatPercentage(value),
        circulating_market_cap_tao: (value: number): React.ReactNode =>
            showInUSD
                ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e6, 2) + 'M'
                : formatNumber(value, 0),
        total_market_cap_tao: (value: number): React.ReactNode =>
            showInUSD
                ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e6, 2) + 'M'
                : formatNumber(value, 0),
        fdv_tao: (value: number): React.ReactNode =>
            showInUSD
                ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e6, 0) + 'M'
                : formatNumber(value, 0),
        emission_pct: (value: number): React.ReactNode => formatPercentage(value, true),
        tao_in: (value: number): React.ReactNode =>
            showInUSD
                ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e3, 0) + 'k'
                : formatNumber(value, 0),
        alpha_in: (value: number, item?: SubnetScreenerItem): React.ReactNode =>
            showInUSD
                ? '$' +
                  formatNumber((value / 1e3) * (taoMetricsPrice || 1) * (item?.price || 1), 0) +
                  'k'
                : formatNumber(value, 0),
        alpha_circ: (value: number, item?: SubnetScreenerItem): React.ReactNode =>
            showInUSD
                ? '$' +
                  formatNumber((value / 1e3) * (taoMetricsPrice || 1) * (item?.price || 1), 0) +
                  'k'
                : formatNumber(value, 0),
        adr: (value: number): React.ReactNode => formatNumber(value, 2),
        liquidation_price: priceFormatter,
        alpha_issued: (value: number, item?: SubnetScreenerItem): React.ReactNode =>
            showInUSD
                ? '$' +
                  formatNumber((value / 1e3) * (taoMetricsPrice || 1) * (item?.price || 1), 0) +
                  'k'
                : formatNumber(value, 0),
        buy_volume_tao_1d: (value: number): React.ReactNode =>
            showInUSD
                ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e3, 0) + 'k'
                : formatNumber(value, 0),
        sell_volume_tao_1d: (value: number): React.ReactNode =>
            showInUSD
                ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e3, 0) + 'k'
                : formatNumber(value, 0),
        total_volume_tao_1d: (value: number): React.ReactNode =>
            showInUSD
                ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e3, 0) + 'k'
                : formatNumber(value, 0),
        buy_volume_pct_change: (value: number): React.ReactNode => formatPercentage(value),
        sell_volume_pct_change: (value: number): React.ReactNode => formatPercentage(value),
        total_volume_pct_change: (value: number): React.ReactNode => formatPercentage(value),
        root_prop: (value: number): React.ReactNode => formatNumber(value * 100, 2) + '%',
        alpha_prop: (value: number): React.ReactNode => formatNumber(value * 100, 2) + '%',
        owner_emission: (value: number): React.ReactNode => formatNumber(value * 100, 2) + '%',
        validator_emission: (value: number): React.ReactNode => formatNumber(value * 100, 2) + '%',
        miner_emission: (value: number): React.ReactNode => formatNumber(value * 100, 2) + '%',
        root_share: (value: number): React.ReactNode => formatNumber(value * 100, 2) + '%',
        alpha_emitted_pct: (value: number): React.ReactNode => formatPercentage(value, true),
        net_volume_tao_1h: volumeBarFormatter,
        net_volume_tao_24h: volumeBarFormatter,
        net_volume_tao_7d: volumeBarFormatter,
        realized_pnl_tao: (value: number): React.ReactNode =>
            showInUSD
                ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e3, 0) + 'k'
                : formatNumber(value, 0),
        unrealized_pnl_tao: (value: number): React.ReactNode =>
            showInUSD
                ? '$' + formatNumber((value * (taoMetricsPrice || 1)) / 1e3, 0) + 'k'
                : formatNumber(value, 0),
        atl_60d: (value: number, item?: SubnetScreenerItem): React.ReactNode =>
            formatPercentage(((item?.price || 1) / value - 1) * 100),
        ath_60d: (value: number, item?: SubnetScreenerItem): React.ReactNode =>
            formatPercentage(((item?.price || 1) / value - 1) * 100),
        gini_coeff_top_100: (value: number): React.ReactNode => value.toFixed(4),
        hhi: (value: number): React.ReactNode => value.toFixed(4),
        ema_tao_flow: emaFlowFormatter,
        chain_buys: emaFlowFormatter,
        sparkline_24h: (
            value: SparklineDataPoint[] | undefined,
            item?: SubnetScreenerItem
        ): React.ReactNode => {
            const sparklinePoints = value || (item ? sparklineData.get(item.netuid) : undefined);
            if (!sparklinePoints || sparklinePoints.length < 2) {
                return sparklineLoading ? (
                    <span className="bg-muted inline-block h-6 w-20 animate-pulse rounded" />
                ) : (
                    <span className="text-muted-foreground">-</span>
                );
            }

            const prices = sparklinePoints.map(p => p.price);
            const minPrice = Math.min(...prices);
            const maxPrice = Math.max(...prices);
            const priceRange = maxPrice - minPrice || 1;

            const width = 80;
            const height = 24;
            const padding = 2;

            // Generate SVG path
            const points = sparklinePoints.map((point, i) => {
                const x = padding + (i / (sparklinePoints.length - 1)) * (width - 2 * padding);
                const y =
                    height -
                    padding -
                    ((point.price - minPrice) / priceRange) * (height - 2 * padding);
                return `${x},${y}`;
            });

            const pathD = `M ${points.join(' L ')}`;

            // Determine color based on price change
            const firstPrice = sparklinePoints[0].price;
            const lastPrice = sparklinePoints[sparklinePoints.length - 1].price;
            const isPositive = lastPrice >= firstPrice;
            const strokeColor = isPositive ? '#34d399' : '#f87171';

            return (
                <svg width={width} height={height} className="inline-block">
                    <path d={pathD} fill="none" stroke={strokeColor} strokeWidth={1.5} />
                </svg>
            );
        },
    };
}
