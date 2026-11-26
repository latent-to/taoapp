import { memo, useMemo } from 'react';
import { TaoSymbol } from '@/components/ui/tao-symbol';
import type { SubnetScreenerItem } from '@/types';

interface SubnetMetricsBarProps {
    subnetInfo: SubnetScreenerItem;
    taoMetrics?: { price: number };
}

// Format number with K/M/B suffixes
const formatCompactNumber = (value: number): string => {
    const absValue = Math.abs(value);
    if (absValue >= 1000000000) return (value / 1000000000).toFixed(2) + 'B';
    if (absValue >= 1000000) return (value / 1000000).toFixed(2) + 'M';
    if (absValue >= 1000) return (value / 1000).toFixed(2) + 'K';
    return value.toFixed(2);
};

function SubnetMetricsBarInner({ subnetInfo, taoMetrics }: SubnetMetricsBarProps) {
    const priceUsd = useMemo(
        () => (taoMetrics ? subnetInfo.price * taoMetrics.price : null),
        [subnetInfo.price, taoMetrics]
    );

    const marketCaps = useMemo(
        () =>
            [
                {
                    label: 'CMC',
                    title: 'Circulating Market Cap: staked Alpha × Price',
                    tao: subnetInfo.circulating_market_cap_tao,
                },
                {
                    label: 'TMC',
                    title: 'Total Market Cap: (pool + staked + protocol-owned Alpha) × Price',
                    tao: subnetInfo.total_market_cap_tao,
                },
            ].map(marketCap => ({
                ...marketCap,
                usd: taoMetrics && marketCap.tao != null ? marketCap.tao * taoMetrics.price : null,
            })),
        [subnetInfo.circulating_market_cap_tao, subnetInfo.total_market_cap_tao, taoMetrics]
    );

    const volume24hUsd = useMemo(
        () => (taoMetrics ? subnetInfo.total_volume_tao_1d * taoMetrics.price : null),
        [subnetInfo.total_volume_tao_1d, taoMetrics]
    );

    const fdvUsd = useMemo(
        () => (taoMetrics ? subnetInfo.fdv_tao * taoMetrics.price : null),
        [subnetInfo.fdv_tao, taoMetrics]
    );

    if (!subnetInfo || subnetInfo.netuid === 0) {
        return null;
    }

    return (
        <div className="scrollbar-hide border-border/50 bg-muted/30 -mt-4 mb-0 flex items-center gap-3 overflow-x-auto border-b px-3 py-1 text-xs whitespace-nowrap md:gap-5">
            <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">Price</span>
                <span className="font-medium">
                    <TaoSymbol /> {subnetInfo.price.toFixed(6)}
                </span>
                <span className="text-muted-foreground">|</span>
                <span className="font-medium">${priceUsd ? priceUsd.toFixed(2) : '—'}</span>
            </div>
            {marketCaps.map(({ label, title, tao, usd }) => (
                <div key={label} className="flex items-center gap-1.5">
                    <span className="text-muted-foreground" title={title}>
                        {label}
                    </span>
                    <span className="font-medium">
                        <TaoSymbol /> {tao != null ? formatCompactNumber(tao) : '—'}
                    </span>
                    <span className="text-muted-foreground">|</span>
                    <span className="font-medium">${usd ? formatCompactNumber(usd) : '—'}</span>
                </div>
            ))}
            <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">24H Volume</span>
                <span className="font-medium">
                    <TaoSymbol /> {formatCompactNumber(subnetInfo.total_volume_tao_1d)}
                </span>
                <span className="text-muted-foreground">|</span>
                <span className="font-medium">
                    ${volume24hUsd ? formatCompactNumber(volume24hUsd) : '—'}
                </span>
            </div>
            <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">FDV</span>
                <span className="font-medium">
                    <TaoSymbol /> {formatCompactNumber(subnetInfo.fdv_tao)}
                </span>
                <span className="text-muted-foreground">|</span>
                <span className="font-medium">${fdvUsd ? formatCompactNumber(fdvUsd) : '—'}</span>
            </div>
            <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">24H %</span>
                <span
                    className={`font-medium ${
                        subnetInfo.price_1d_pct_change >= 0 ? 'text-green-500' : 'text-red-500'
                    }`}
                >
                    {subnetInfo.price_1d_pct_change >= 0 ? '+' : ''}
                    {subnetInfo.price_1d_pct_change.toFixed(2)}%
                </span>
            </div>
            <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">24H Net</span>
                <span
                    className={`font-medium ${
                        subnetInfo.net_volume_tao_24h >= 0 ? 'text-green-500' : 'text-red-500'
                    }`}
                >
                    {subnetInfo.net_volume_tao_24h >= 0 ? '+' : ''}
                    <TaoSymbol /> {formatCompactNumber(subnetInfo.net_volume_tao_24h)}
                </span>
            </div>
        </div>
    );
}

export const SubnetMetricsBar = memo(SubnetMetricsBarInner, (prev, next) => {
    return (
        prev.subnetInfo?.netuid === next.subnetInfo?.netuid &&
        prev.subnetInfo?.price === next.subnetInfo?.price &&
        prev.subnetInfo?.circulating_market_cap_tao ===
            next.subnetInfo?.circulating_market_cap_tao &&
        prev.subnetInfo?.total_market_cap_tao === next.subnetInfo?.total_market_cap_tao &&
        prev.subnetInfo?.total_volume_tao_1d === next.subnetInfo?.total_volume_tao_1d &&
        prev.subnetInfo?.fdv_tao === next.subnetInfo?.fdv_tao &&
        prev.subnetInfo?.price_1d_pct_change === next.subnetInfo?.price_1d_pct_change &&
        prev.subnetInfo?.net_volume_tao_24h === next.subnetInfo?.net_volume_tao_24h &&
        prev.taoMetrics?.price === next.taoMetrics?.price
    );
});
