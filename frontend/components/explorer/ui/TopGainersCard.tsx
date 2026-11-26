import { useState } from 'react';
import Link from 'next/link';
import { FiCornerRightUp } from 'react-icons/fi';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { ClickableInfoTooltip } from '@/components/ui/clickable-info-tooltip';
import { formatNumber, getSubnetDisplayName } from '../utils/formatting';
import type { SubnetScreenerItem } from '@/types';

// Primary chart color for active state
const PRIMARY_CHART_COLOR = '#22d3ee';

interface TopGainersCardProps {
    topGainers: SubnetScreenerItem[];
    allData: SubnetScreenerItem[];
}

/**
 * Card displaying top gaining subnets by 24H % change.
 * Includes filter toggle between All and Top 40 by liquidity.
 *
 * Replaces "Top gainers" section in Explorer.tsx.
 * Benefits:
 * - Encapsulated filter state
 * - Self-contained component
 * - Consistent styling
 */
export function TopGainersCard({ topGainers, allData }: TopGainersCardProps) {
    const [filter, setFilter] = useState<'all' | 'top40'>('all');

    // Calculate top 40 by liquidity, then sort by % change
    const filteredGainers =
        filter === 'all'
            ? topGainers
            : [...allData]
                  .sort((a, b) => (b.tao_in || 0) - (a.tao_in || 0))
                  .slice(0, 40)
                  .sort((a, b) => (b.price_1d_pct_change || 0) - (a.price_1d_pct_change || 0))
                  .slice(0, 5);

    return (
        <div className="min-w-[210px] flex-1 rounded bg-[rgb(28,28,28)]/30 p-2 pb-1">
            <div className="mb-1 flex h-5 items-center justify-between">
                <h3 className="flex items-center gap-1 text-xs tracking-wider uppercase">
                    <FiCornerRightUp className="h-4 w-4 text-emerald-400" />
                    <span className="hidden sm:inline">Top gainers</span>
                    <span className="sm:hidden">Gainers</span>
                    {filter === 'top40' && (
                        <ClickableInfoTooltip
                            content="Shows top 5 performing subnets by 24H %, filtered to only include the top 40 subnets by liquidity."
                            iconSize={12}
                            buttonClassName="ml-0 p-0 h-auto w-auto"
                        />
                    )}
                </h3>
                <div className="flex gap-0.5 sm:gap-1">
                    {(
                        [
                            { value: 'all', label: 'All' },
                            { value: 'top40', label: 'T40' },
                        ] as const
                    ).map(({ value, label }) => {
                        const isActive = filter === value;
                        return (
                            <button
                                key={value}
                                onClick={() => setFilter(value)}
                                className={`h-5 rounded px-1.5 text-[10px] leading-none font-medium transition-colors sm:px-2 sm:text-xs ${
                                    isActive ? 'text-gray-700' : 'bg-gray-700 text-white'
                                }`}
                                style={
                                    isActive ? { backgroundColor: PRIMARY_CHART_COLOR } : undefined
                                }
                            >
                                {label}
                            </button>
                        );
                    })}
                </div>
            </div>
            <div className="space-y-1">
                {filteredGainers.map(subnet => (
                    <div key={subnet.netuid} className="flex items-center justify-between">
                        <div
                            className="flex items-center truncate pr-2"
                            style={{ maxWidth: '70%' }}
                        >
                            <SubnetLogo
                                netuid={subnet.netuid}
                                size="sm"
                                className="mr-1 flex-shrink-0"
                            />
                            <Link
                                href={`/subnets/${subnet.netuid}`}
                                prefetch={false}
                                className="text-muted-foreground hover:text-primary text-xs whitespace-nowrap hover:underline"
                            >
                                SN {subnet.netuid}
                            </Link>
                            <Link
                                href={`/subnets/${subnet.netuid}`}
                                prefetch={false}
                                className="hover:text-primary ml-2 truncate text-xs hover:underline"
                            >
                                {getSubnetDisplayName(subnet)}
                            </Link>
                        </div>
                        <span
                            className={`font-mono text-xs whitespace-nowrap ${subnet.price_1d_pct_change >= 0 ? 'text-emerald-400' : 'text-rose-400'} sm:text-sm`}
                        >
                            {formatNumber(subnet.price_1d_pct_change, 2)}%
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
}
