'use client';

import { useState, useEffect, useMemo } from 'react';
import { PieChart, Pie, Cell, ResponsiveContainer, Label, Tooltip } from 'recharts';
import { FiPieChart } from 'react-icons/fi';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { decimalFormatter } from '@/components/charts/chart-utils';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { cn } from '@/lib/utils';
import { usePortfolioData, usePortfolioSelection } from '@/context/portfolio-context';
import { getAggregatedStakeInfoForColdkey } from '@/lib/subtensor-utils';
import { useSubnetContext } from '@/context/subnet-context';
import { useSubtensorApi } from '@/hooks/use-subtensor-api';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';

const MAX_SLICES = 10;

// Crypto-aesthetic color palette
const COLORS = [
    '#8884d8',
    '#82ca9d',
    '#ffc658',
    '#ff8042',
    '#8dd1e1',
    '#a4de6c',
    '#ff6b6b',
    '#36a2eb',
    '#4bc0c0',
    '#9ca3af', // Gray for "Others"
];

interface AllocationDataPoint {
    name: string;
    netuid: number | null;
    tao_staked: number;
    usd_staked: number;
}

const CustomTooltip = ({
    active,
    payload,
    allocationData,
    showInUSD,
    hideValues,
}: {
    active?: boolean;
    payload?: any[];
    allocationData: AllocationDataPoint[];
    showInUSD: boolean;
    hideValues?: boolean;
}) => {
    if (active && payload && payload.length) {
        const data = payload[0].payload;
        const name = data.name;
        const value = showInUSD ? data.usd_staked : data.tao_staked;

        const totalValue = allocationData.reduce(
            (sum: number, item: AllocationDataPoint) =>
                sum + (showInUSD ? item.usd_staked : item.tao_staked),
            0
        );

        const percent = totalValue > 0 ? value / totalValue : 0;
        const formattedValue = showInUSD
            ? `$${decimalFormatter(value, 0)}`
            : `${decimalFormatter(value, 2)} τ`;
        const formattedPercent = `${(percent * 100).toFixed(1)}%`;

        return (
            <div className="rounded-lg border border-zinc-700 bg-zinc-900/95 px-3 py-2 text-xs shadow-xl backdrop-blur-sm">
                <p className="font-semibold text-white">{name}</p>
                <p className="text-zinc-300">{hideValues ? '*****' : formattedValue}</p>
                <p className="text-zinc-400">{formattedPercent}</p>
            </div>
        );
    }

    return null;
};

const renderLargestSliceLabel = (
    props: any,
    largestSliceName: string | undefined,
    showInUSD: boolean,
    hideValues?: boolean
) => {
    const { cx, cy, midAngle, outerRadius, percent, name, tao_staked, usd_staked } = props;

    if (name !== largestSliceName || percent < 0.01) {
        return null;
    }

    const radius = outerRadius * 1.25;
    const x = cx + radius * Math.cos((-midAngle * Math.PI) / 180);
    const y = cy + radius * Math.sin((-midAngle * Math.PI) / 180);

    const displayValue = showInUSD ? usd_staked : tao_staked;
    const formattedValue = hideValues
        ? HIDDEN_VALUE
        : showInUSD
          ? `$${decimalFormatter(displayValue, 0)}`
          : `${decimalFormatter(displayValue, 2)}`;
    const formattedPercent = `${(percent * 100).toFixed(1)}%`;

    return (
        <text
            x={x}
            y={y}
            fill="var(--foreground)"
            textAnchor={x > cx ? 'start' : 'end'}
            dominantBaseline="central"
            fontSize="11"
            className="pointer-events-none transition-opacity duration-300"
        >
            {`${name}: ${formattedValue}`}
            <tspan x={x} dy="1.2em" fill="#a1a1aa">
                {formattedPercent}
            </tspan>
        </text>
    );
};

const HIDDEN_VALUE = '*****';

export function ColdkeyPieChart() {
    const { data: taoMetrics } = useTaoMetricsQuery();
    const { showInUSD: displayInUSD, setShowInUSD: setDisplayInUSD } = useGlobalSettings();
    const { subnetScreenerItems } = useSubnetContext();
    const { coldkey, hideValues } = usePortfolioSelection();
    const { coldkeyBalance } = usePortfolioData();
    const { api, isConnected: isSubtensorApiConnected } = useSubtensorApi();

    const [allocationData, setAllocationData] = useState<AllocationDataPoint[] | null>(null);
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<Error | null>(null);

    const subnetPriceData = useMemo(() => {
        return subnetScreenerItems.map(subnet => ({
            netuid: subnet.netuid,
            price: subnet.price,
        }));
    }, [subnetScreenerItems]);

    useEffect(() => {
        if (!coldkey || subnetPriceData.length === 0 || !api || !isSubtensorApiConnected) {
            return;
        }

        const fetchStakeInfo = async () => {
            setError(null);

            try {
                const stakeInfo = await getAggregatedStakeInfoForColdkey(api, coldkey);

                const priceMap = new Map<number, number>();
                const nameMap = new Map<number, string>();
                subnetPriceData.forEach(subnet => {
                    priceMap.set(subnet.netuid, subnet.price);
                });
                subnetScreenerItems.forEach(subnet => {
                    nameMap.set(subnet.netuid, subnet.subnet_name);
                });
                priceMap.set(0, 1);
                nameMap.set(0, 'Root');

                const processedData: AllocationDataPoint[] = stakeInfo
                    .map(({ netuid, stake }) => {
                        const alphaPrice = priceMap.get(netuid) || 0;
                        const taoStake = stake * alphaPrice;
                        const usdStake = taoStake * (taoMetrics?.price || 0);
                        const subnetName = nameMap.get(netuid) || `SN${netuid}`;

                        return {
                            name: subnetName,
                            netuid,
                            tao_staked: taoStake,
                            usd_staked: usdStake,
                        };
                    })
                    .filter(item => item.tao_staked > 1e-9);

                if (coldkeyBalance > 0) {
                    processedData.push({
                        name: 'Balance',
                        netuid: null,
                        tao_staked: coldkeyBalance,
                        usd_staked: coldkeyBalance * (taoMetrics?.price || 0),
                    });
                }

                processedData.sort((a, b) => b.tao_staked - a.tao_staked);

                setAllocationData(processedData);
            } catch (err) {
                console.error('Failed to fetch stake info:', err);
                setError(err instanceof Error ? err : new Error('Failed to fetch stake info'));
            } finally {
                setLoading(false);
            }
        };

        fetchStakeInfo();
    }, [coldkey, subnetPriceData, taoMetrics, coldkeyBalance, api, isSubtensorApiConnected]);

    const groupedAllocationData = useMemo(() => {
        if (allocationData === null) {
            return null;
        }

        if (allocationData.length <= MAX_SLICES) {
            return allocationData;
        }

        const topSlices = allocationData.slice(0, MAX_SLICES - 1);
        const remainingSlices = allocationData.slice(MAX_SLICES - 1);

        const othersTaoStaked = remainingSlices.reduce((sum, item) => sum + item.tao_staked, 0);
        const othersUsdStaked = remainingSlices.reduce((sum, item) => sum + item.usd_staked, 0);

        if (othersTaoStaked > 1e-9) {
            return [
                ...topSlices,
                {
                    name: 'Others',
                    netuid: null,
                    tao_staked: othersTaoStaked,
                    usd_staked: othersUsdStaked,
                },
            ];
        }

        return topSlices;
    }, [allocationData]);

    const totalTaoValue = allocationData?.reduce((sum, item) => sum + item.tao_staked, 0) || 0;
    const totalUsdValue = allocationData?.reduce((sum, item) => sum + item.usd_staked, 0) || 0;

    const formatValueWithDynamicPrecision = (value: number, isUSD: boolean) => {
        const prefix = isUSD ? '$' : '';
        const suffix = isUSD ? '' : ' τ';

        if (isUSD) {
            const decimals = value < 1000 ? 2 : 0;
            return {
                text: `${prefix}${value.toLocaleString('en-US', { maximumFractionDigits: decimals })}${suffix}`,
                fontSize: value < 1000 ? '15px' : '16px',
            };
        } else {
            const fontSize = value < 1 ? '14px' : value < 10 ? '16px' : '15px';
            const decimals =
                value < 1
                    ? 5
                    : value < 10
                      ? 4
                      : value < 100
                        ? 3
                        : value < 1000
                          ? 2
                          : value < 10000
                            ? 1
                            : 0;
            return {
                text: `${prefix}${value.toLocaleString('en-US', { maximumFractionDigits: decimals })}${suffix}`,
                fontSize,
            };
        }
    };

    const totalValue = displayInUSD ? totalUsdValue : totalTaoValue;
    const formattedValue = formatValueWithDynamicPrecision(totalValue, displayInUSD);

    const isLoading = loading && error === null;

    const largestSliceName =
        !isLoading && groupedAllocationData && groupedAllocationData.length > 0
            ? groupedAllocationData[0].name
            : undefined;

    const centerLabel =
        !isLoading && groupedAllocationData && groupedAllocationData.length > 0
            ? hideValues
                ? HIDDEN_VALUE
                : formattedValue.text
            : '?';

    return (
        <div className="flex h-full flex-col p-4">
            <div className="mb-3 flex items-center justify-between">
                <h3 className="flex items-center text-sm font-semibold text-zinc-200">
                    <FiPieChart className="mr-2 text-cyan-400" size={16} />
                    Allocation
                </h3>

                {/* Currency toggle */}
                <div className="flex h-8 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800/50">
                    <button
                        type="button"
                        onClick={() => setDisplayInUSD(true)}
                        className={cn(
                            'h-full px-3 py-1 text-xs font-medium transition-all',
                            displayInUSD
                                ? 'border-r border-cyan-500/30 bg-cyan-500/20 text-cyan-300'
                                : 'text-zinc-400 hover:bg-zinc-700/50 hover:text-zinc-200'
                        )}
                    >
                        $
                    </button>
                    <button
                        type="button"
                        onClick={() => setDisplayInUSD(false)}
                        className={cn(
                            'h-full px-3 py-1 text-xs font-medium transition-all',
                            !displayInUSD
                                ? 'bg-cyan-500/20 text-cyan-300'
                                : 'text-zinc-400 hover:bg-zinc-700/50 hover:text-zinc-200'
                        )}
                    >
                        TAO
                    </button>
                </div>
            </div>

            <div className="relative flex flex-1 items-center justify-center">
                {isLoading && (
                    <div className="absolute inset-0 z-10 flex items-center justify-center bg-zinc-900/70 backdrop-blur-[2px]">
                        <LoadingSpinner message="Loading..." size="md" />
                    </div>
                )}

                {!isLoading && error && (
                    <div className="flex flex-1 items-center justify-center text-sm text-zinc-500">
                        Error loading allocation
                    </div>
                )}

                {!isLoading &&
                    !error &&
                    (!groupedAllocationData || groupedAllocationData.length === 0) && (
                        <div className="flex flex-1 items-center justify-center text-sm text-zinc-500">
                            No allocation data
                        </div>
                    )}

                {!isLoading &&
                    !error &&
                    groupedAllocationData &&
                    groupedAllocationData.length > 0 && (
                        <div className="flex h-full w-full items-center gap-2">
                            {/* Chart */}
                            <div className="h-full flex-1">
                                <ResponsiveContainer
                                    width="100%"
                                    height="100%"
                                    key={`pie-chart-${coldkey || 'none'}`}
                                >
                                    <PieChart key={displayInUSD ? 'usd' : 'tao'}>
                                        <Tooltip
                                            content={tooltipProps => (
                                                <CustomTooltip
                                                    {...tooltipProps}
                                                    allocationData={groupedAllocationData}
                                                    showInUSD={displayInUSD}
                                                    hideValues={hideValues}
                                                />
                                            )}
                                        />
                                        <Pie
                                            data={groupedAllocationData}
                                            cx="50%"
                                            cy="50%"
                                            innerRadius={65}
                                            outerRadius={90}
                                            fill="#8884d8"
                                            paddingAngle={groupedAllocationData.length > 1 ? 3 : 0}
                                            dataKey={displayInUSD ? 'usd_staked' : 'tao_staked'}
                                            labelLine={false}
                                            label={props =>
                                                renderLargestSliceLabel(
                                                    props,
                                                    largestSliceName,
                                                    displayInUSD,
                                                    hideValues
                                                )
                                            }
                                            animationDuration={400}
                                            isAnimationActive={true}
                                            stroke="rgba(0,0,0,0.3)"
                                            strokeWidth={1}
                                        >
                                            {groupedAllocationData.map((entry, index) => (
                                                <Cell
                                                    key={`cell-${entry.name}-${index}`}
                                                    fill={
                                                        entry.name === 'Others'
                                                            ? COLORS[COLORS.length - 1]
                                                            : COLORS[index % COLORS.length]
                                                    }
                                                    style={{
                                                        filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.3))',
                                                    }}
                                                />
                                            ))}
                                            <Label
                                                value={centerLabel}
                                                position="center"
                                                fill="white"
                                                style={{
                                                    fontSize: formattedValue.fontSize,
                                                    fontWeight: 'bold',
                                                    textShadow: '0 2px 4px rgba(0,0,0,0.5)',
                                                }}
                                            />
                                        </Pie>
                                    </PieChart>
                                </ResponsiveContainer>
                            </div>

                            {/* Legend - Right side */}
                            <div className="flex shrink-0 flex-col justify-center gap-1">
                                {groupedAllocationData.slice(0, 8).map((entry, index) => (
                                    <div
                                        key={entry.name}
                                        className="flex items-center gap-1 text-xs"
                                    >
                                        <div
                                            className="h-2 w-2 shrink-0 rounded-full"
                                            style={{
                                                backgroundColor: COLORS[index % COLORS.length],
                                            }}
                                        />
                                        {entry.netuid !== null && (
                                            <SubnetLogo
                                                netuid={entry.netuid}
                                                size="sm"
                                                className="shrink-0"
                                            />
                                        )}
                                        <span className="truncate text-zinc-400">{entry.name}</span>
                                    </div>
                                ))}
                                {groupedAllocationData.length > 8 && (
                                    <div className="pt-0.5 text-xs text-zinc-500">
                                        +{groupedAllocationData.length - 8} more
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
            </div>
        </div>
    );
}
