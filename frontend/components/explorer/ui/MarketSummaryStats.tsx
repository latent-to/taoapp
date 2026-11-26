import { formatNumber } from '../utils/formatting';

interface MarketSummaryStatsProps {
    totalMarketCap: number;
    totalFDV: number;
    total24hVolume: number;
    taoPrice: number;
}

/**
 * Market summary statistics component.
 * Displays Total Market Cap, Total FDV, and 24H Volume.
 *
 * Replaces "Top row - summary stats" section in Explorer.tsx.
 * Benefits:
 * - Encapsulated market stats display
 * - Consistent formatting
 * - Reusable component
 */
export function MarketSummaryStats({
    totalMarketCap,
    totalFDV,
    total24hVolume,
    taoPrice,
}: MarketSummaryStatsProps) {
    return (
        <div className="grid grid-cols-3 gap-2">
            {/* Total Market Cap */}
            <div>
                <h3 className="text-muted-foreground text-xs tracking-wider uppercase">
                    <span className="hidden sm:inline">TOTAL MARKET CAP</span>
                    <span className="sm:hidden">TOTAL MC</span>
                </h3>
                <div className="mt-[-5px] flex items-baseline gap-1">
                    <p className="font-mono text-base leading-tight font-bold sm:text-2xl">
                        ${formatNumber((totalMarketCap * taoPrice) / 1000000000, 2)}B
                    </p>
                    <p className="text-muted-foreground font-mono text-[10px] sm:text-xs">
                        {formatNumber(totalMarketCap / 1000000, 2)}M T
                    </p>
                </div>
            </div>

            {/* Total FDV */}
            <div>
                <h3 className="text-muted-foreground text-xs tracking-wider uppercase">
                    TOTAL FDV
                </h3>
                <div className="mt-[-4px] flex items-baseline gap-1">
                    <p className="font-mono text-base leading-tight font-bold sm:text-2xl">
                        ${formatNumber((totalFDV * taoPrice) / 1e9, 0)}B
                    </p>
                    <p className="text-muted-foreground font-mono text-[10px] sm:text-xs">
                        {formatNumber(totalFDV / 1e6, 0)}M T
                    </p>
                </div>
            </div>

            {/* 24H Volume */}
            <div>
                <h3 className="text-muted-foreground text-xs tracking-wider uppercase">
                    <span className="hidden sm:inline">24H VOLUME</span>
                    <span className="sm:hidden">1D VOL</span>
                </h3>
                <div className="mt-[-4px] flex items-baseline gap-1">
                    <p className="font-mono text-base leading-tight font-bold sm:text-2xl">
                        ${formatNumber((total24hVolume * taoPrice) / 1000000, 0)}M
                    </p>
                    <p className="text-muted-foreground font-mono text-[10px] sm:text-xs">
                        {formatNumber(total24hVolume / 1000, 0)}k T
                    </p>
                </div>
            </div>
        </div>
    );
}
