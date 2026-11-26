'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { useSubtensorApi, useMediaQuery } from '@/hooks';
import {
    getAllTaoStaked,
    getSubnetLiquidityPositions,
    getSubnetHyperparamsV2,
    getTotalIssuance,
} from '@/lib/subtensor-utils';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { PieChart, Pie, Cell, ResponsiveContainer, Label } from 'recharts';
import { numberWithCommas } from '@/components/charts/chart-utils';
import { FiCheckCircle, FiLoader } from 'react-icons/fi';

import { cn } from '@/lib/utils';
import { ClickableInfoTooltip } from '../ui/clickable-info-tooltip';
import { HalvingCountdown } from './HalvingCountdown';
import { ScrambleText } from '@/components/ui/scramble-text';

const MAX_SUPPLY = 21_000_000; // 21M TAO max supply
const BLOCK_TIME_SECONDS = 12; // 12 seconds per block
const REFRESH_INTERVAL = BLOCK_TIME_SECONDS * 1000;

// Colors for the pie chart - matching app theme
const COLORS = ['#8b5cf6', '#3b82f6', '#10b981', '#f59e0b', '#374151'];

export function TokenomicsOverview() {
    const { api } = useSubtensorApi();
    const isMobile = useMediaQuery('(max-width: 768px)');
    const [totalIssuance, setTotalIssuance] = useState<number | null>(null);
    const [totalSnStake, setTotalSnStake] = useState<number | null>(null);
    const [rootTaoStaked, setRootTaoStaked] = useState<number | null>(null);
    const [blockReward, setBlockReward] = useState<number | null>(0.5);
    const [subnetLiquidityData, setSubnetLiquidityData] = useState<number | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isLoadingLiquidity, setIsLoadingLiquidity] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [loadingStatus, setLoadingStatus] = useState({
        blockReward: false,
        totalIssuance: false,
        staked: false,
        liquidity: 0, // Track progress as count of subnets completed
    });

    // Track previous total issuance to trigger scramble animation
    const previousTotalIssuanceRef = useRef<number | null>(null);
    const [shouldAnimateIssuance, setShouldAnimateIssuance] = useState(false);
    const refreshIntervalRef = useRef<NodeJS.Timeout | null>(null);

    // Track if this is the initial render for pie chart animation
    const hasAnimatedPieRef = useRef(false);

    // Phase 1: Load fast data (blockReward, balance, staked)
    useEffect(() => {
        async function fetchCoreTokenomicsData() {
            if (!api || !api.isConnected) {
                return;
            }

            try {
                setIsLoading(true);
                setError(null);
                setLoadingStatus({
                    blockReward: false,
                    totalIssuance: false,
                    staked: false,
                    liquidity: 0,
                });

                setBlockReward(0.5);
                setLoadingStatus(prev => ({ ...prev, blockReward: true }));

                const totalIssuancePromise = getTotalIssuance(api).then(result => {
                    setTotalIssuance(result);
                    setLoadingStatus(prev => ({ ...prev, totalIssuance: true }));
                    return result;
                });

                const stakedPromise = getAllTaoStaked(api).then(([root, subnets]) => {
                    setRootTaoStaked(root);
                    setTotalSnStake(subnets);
                    setLoadingStatus(prev => ({ ...prev, staked: true }));
                    return [root, subnets];
                });

                await Promise.all([totalIssuancePromise, stakedPromise]);
            } catch (err) {
                console.error('Error fetching core tokenomics data:', err);
                setError(err instanceof Error ? err.message : 'Failed to fetch data');
            } finally {
                setIsLoading(false);
            }
        }

        fetchCoreTokenomicsData();
    }, [api, api?.isConnected]);

    // Phase 2: Lazy-load liquidity data in background (runs in parallel with Phase 1)
    useEffect(() => {
        async function fetchLiquidityData() {
            if (!api || !api.isConnected) {
                return;
            }

            try {
                setIsLoadingLiquidity(true);
                setLoadingStatus(prev => ({ ...prev, liquidity: 0 }));

                let completedCount = 0;
                const BATCH_SIZE = 20;
                const netuids = Array.from({ length: 128 }, (_, i) => i + 1);
                const results: number[] = [];

                const fetchSubnetLiquidity = async (netuid: number): Promise<number> => {
                    try {
                        const hyperparams = await getSubnetHyperparamsV2(api, netuid);
                        if (!hyperparams.userLiquidityEnabled) return 0;
                        const positions = await getSubnetLiquidityPositions(api, netuid);
                        return positions
                            .filter(
                                position =>
                                    position.coldkey !==
                                    '5EYCAe5jXJkWTv6niXygVnxL26GtURKkJCHJbswdhGzDESxH'
                            )
                            .reduce(
                                (acc, position) => acc + position.taoAmount + position.feesTao,
                                0
                            );
                    } catch (error) {
                        console.error(`Failed to fetch liquidity for subnet ${netuid}:`, error);
                        return 0;
                    } finally {
                        completedCount++;
                        setLoadingStatus(prev => ({ ...prev, liquidity: completedCount }));
                    }
                };

                for (let i = 0; i < netuids.length; i += BATCH_SIZE) {
                    const batch = netuids.slice(i, i + BATCH_SIZE);
                    const batchResults = await Promise.all(batch.map(fetchSubnetLiquidity));
                    results.push(...batchResults);
                }

                const totalUserLiquidity = results.reduce((sum, val) => sum + val, 0);
                setSubnetLiquidityData(totalUserLiquidity);
            } catch (err) {
                console.error('Error fetching liquidity data:', err);
                // Don't set error state, just log - liquidity is optional
            } finally {
                setIsLoadingLiquidity(false);
            }
        }

        fetchLiquidityData();
    }, [api, api?.isConnected]);

    // Background refresh effect - runs every REFRESH_INTERVAL
    useEffect(() => {
        if (!api || !api.isConnected || isLoading) {
            return;
        }

        async function backgroundRefresh() {
            if (!api || !api.isConnected) {
                return;
            }

            try {
                // Quietly fetch updated total issuance, staking, and block reward data
                const [newTotalIssuance, [newRoot, newSubnets]] = await Promise.all([
                    getTotalIssuance(api),
                    getAllTaoStaked(api),
                ]);

                // Check if total issuance has changed
                if (
                    previousTotalIssuanceRef.current !== null &&
                    Math.abs(newTotalIssuance - previousTotalIssuanceRef.current) > 0.01
                ) {
                    // Trigger scramble animation
                    setShouldAnimateIssuance(true);
                    setTimeout(() => setShouldAnimateIssuance(false), 1000);
                }

                // Update previous value
                previousTotalIssuanceRef.current = newTotalIssuance;

                // Update state
                setTotalIssuance(newTotalIssuance);
                setRootTaoStaked(newRoot);
                setTotalSnStake(newSubnets);
            } catch (err) {
                console.error('Background refresh error:', err);
                // Silently fail - don't update error state
            }
        }

        // Set up interval
        refreshIntervalRef.current = setInterval(backgroundRefresh, REFRESH_INTERVAL);

        // Cleanup
        return () => {
            if (refreshIntervalRef.current) {
                clearInterval(refreshIntervalRef.current);
            }
        };
    }, [api, api?.isConnected, isLoading]);

    // Initialize previous value reference after initial load
    useEffect(() => {
        if (!isLoading && totalIssuance !== null && previousTotalIssuanceRef.current === null) {
            previousTotalIssuanceRef.current = totalIssuance;
        }
    }, [isLoading, totalIssuance]);

    // Calculate free/unstaked TAO: totalIssuance - staked - liquidity
    const totalBalanceIssuance = useMemo(() => {
        if (totalIssuance === null || totalSnStake === null || rootTaoStaked === null) {
            return null;
        }
        const liquidity = subnetLiquidityData ?? 0;
        return totalIssuance - totalSnStake - rootTaoStaked - liquidity;
    }, [totalIssuance, totalSnStake, rootTaoStaked, subnetLiquidityData]);

    const formatCompact = (num: number): string => {
        if (num >= 1_000_000) {
            return `${(num / 1_000_000).toFixed(2)}M`;
        }
        return new Intl.NumberFormat('en-US', {
            maximumFractionDigits: 0,
        }).format(num);
    };

    // Calculate pie chart data
    const pieData = useMemo(() => {
        if (
            totalIssuance === null ||
            totalBalanceIssuance === null ||
            totalSnStake === null ||
            rootTaoStaked === null
        ) {
            return [];
        }

        // Use 0 for liquidity if still loading, so UI can render immediately
        const liquidity = subnetLiquidityData ?? 0;
        const notYetIssued = MAX_SUPPLY - totalIssuance;

        return [
            {
                name: 'Free',
                value: totalBalanceIssuance,
                percentage: ((totalBalanceIssuance / MAX_SUPPLY) * 100).toFixed(2),
            },
            {
                name: 'Staked (Subnets)',
                value: totalSnStake,
                percentage: ((totalSnStake / MAX_SUPPLY) * 100).toFixed(2),
            },
            {
                name: 'Staked (Root)',
                value: rootTaoStaked,
                percentage: ((rootTaoStaked / MAX_SUPPLY) * 100).toFixed(2),
            },
            {
                name: 'User Liquidity',
                value: liquidity,
                percentage: ((liquidity / MAX_SUPPLY) * 100).toFixed(2),
            },
            {
                name: 'Not Yet Issued',
                value: notYetIssued,
                percentage: ((notYetIssued / MAX_SUPPLY) * 100).toFixed(2),
            },
        ];
    }, [totalIssuance, totalSnStake, rootTaoStaked, subnetLiquidityData]);

    // Calculate halving information
    const halvingInfo = useMemo(() => {
        if (totalIssuance === null) {
            return null;
        }

        // Calculate the current era number based on block reward halving (starts at 21M, halves each time)
        // blockReward = initialReward / Math.pow(2, era), so era = log2(initialReward / blockReward)
        let era = 0;
        if (blockReward && blockReward > 0) {
            era = Math.log2(1.0 / blockReward);
        }
        // Halving thresholds are cumulative: 10.5M, 15.75M, 18.375M, etc.
        // Formula: MAX_SUPPLY * (1 - 1/(2^(era+1))) = MAX_SUPPLY - MAX_SUPPLY/(2^(era+1))
        const nextHalvingSupply = MAX_SUPPLY - MAX_SUPPLY / Math.pow(2, era + 1);
        let taoNeeded = nextHalvingSupply - totalIssuance;

        if (taoNeeded <= 0) {
            return {
                nextHalvingSupply,
                taoNeeded: 0,
                daysUntilHalving: 0,
                estimatedDate: new Date(),
            };
        }

        // Calculate time until halving - accurate to the second
        if (!blockReward || blockReward <= 0) return null;
        const blocksNeeded = taoNeeded / blockReward;
        const secondsNeeded = blocksNeeded * BLOCK_TIME_SECONDS;
        const millisecondsNeeded = secondsNeeded * 1000;
        const daysNeeded = secondsNeeded / (60 * 60 * 24);

        // Create date with millisecond precision
        const estimatedDate = new Date(Date.now() + millisecondsNeeded);

        return {
            nextHalvingSupply,
            taoNeeded,
            daysUntilHalving: Math.round(daysNeeded),
            estimatedDate,
        };
    }, [totalIssuance, blockReward]);

    // Custom label renderer for pie slices - positioned at center except "Not Yet Issued" at end
    const renderCustomLabel = ({
        cx,
        cy,
        startAngle,
        endAngle,
        outerRadius,
        name,
        value,
        percentage,
        index,
    }: any) => {
        const RADIAN = Math.PI / 180;
        const radius = outerRadius + 30;

        // Use center angle for most slices, end angle for "Not Yet Issued"
        const angle = name === 'Not Yet Issued' ? endAngle : (startAngle + endAngle) / 2;

        const x = cx + radius * Math.cos(-angle * RADIAN);
        const y = cy + radius * Math.sin(-angle * RADIAN);
        const isRightSide = x > cx;
        const squareSize = 8;
        const squareOffset = 10;

        return (
            <g>
                {/* Colored square indicator */}
                <rect
                    x={isRightSide ? x - squareOffset : x + squareOffset - squareSize}
                    y={y - 10}
                    width={squareSize}
                    height={squareSize}
                    fill={COLORS[index]}
                />
                <text
                    x={x}
                    y={y - 6}
                    fill="var(--foreground)"
                    textAnchor={isRightSide ? 'start' : 'end'}
                    dominantBaseline="central"
                    style={{ fontSize: '11px', fontWeight: 600 }}
                >
                    {name}
                </text>

                {name === 'User Liquidity' && isLoadingLiquidity ? (
                    <g>
                        <foreignObject x={isRightSide ? x : x - 14} y={y} width={14} height={14}>
                            <FiLoader className="text-foreground h-3.5 w-3.5 animate-spin" />
                        </foreignObject>
                        <text
                            x={isRightSide ? x + 18 : x - 18}
                            y={y + 7}
                            fill="var(--foreground)"
                            textAnchor={isRightSide ? 'start' : 'end'}
                            dominantBaseline="central"
                            style={{ fontSize: '11px', fontWeight: 600 }}
                        >
                            {loadingStatus.liquidity}/128
                        </text>
                    </g>
                ) : (
                    <text
                        x={x}
                        y={y + 6}
                        fill="var(--foreground)"
                        textAnchor={isRightSide ? 'start' : 'end'}
                        dominantBaseline="central"
                        style={{ fontSize: '12px', fontWeight: 700 }}
                    >
                        {formatCompact(value)}{' '}
                        <tspan fill="var(--muted-foreground)" style={{ fontSize: '10px' }}>
                            {percentage}%
                        </tspan>
                    </text>
                )}
            </g>
        );
    };

    return (
        <div className="space-y-4">
            {/* Header */}
            <div className="flex items-center gap-2 px-2">
                <h2 className="hidden text-2xl leading-none font-bold md:block">Tokenomics</h2>
                <h3 className="text-xl leading-none font-bold md:hidden">Tokenomics</h3>
                <ClickableInfoTooltip
                    content={
                        <div className="w-[300px] space-y-3">
                            <p className="text-sm leading-relaxed">
                                The sum of all TAO currently issued and circulating on the network.
                            </p>
                            <div className="space-y-2">
                                <div className="bg-muted rounded-md p-3">
                                    <p className="text-foreground mb-1.5 font-semibold">
                                        User Liquidity
                                    </p>
                                    <p className="text-muted-foreground text-xs leading-relaxed">
                                        Includes TAO supplied to liquidity pools plus any unclaimed
                                        fee rewards earned from providing liquidity.
                                    </p>
                                </div>
                            </div>
                        </div>
                    }
                />
            </div>

            {error && (
                <div className="border-destructive bg-destructive/10 text-destructive rounded-md border p-3 text-sm">
                    Error: {error}
                </div>
            )}

            {/* Countdown - show as long as there's TAO remaining until halving */}
            {!isLoading && halvingInfo && halvingInfo.taoNeeded > 0 && (
                <HalvingCountdown estimatedDate={halvingInfo.estimatedDate} isMobile={isMobile} />
            )}

            {/* Tokenomics Card */}
            <div className="bg-card border-border rounded-lg border p-4">
                {isLoading ? (
                    <div className="flex min-h-[350px] items-center justify-center py-8">
                        <div className="w-full max-w-md space-y-4">
                            <div className="flex items-center justify-center">
                                <LoadingSpinner message="Loading tokenomics data..." size="md" />
                            </div>
                            <div className="space-y-1">
                                <div className="flex items-center justify-between text-xs">
                                    <span className="text-muted-foreground">
                                        {(loadingStatus.blockReward ? 1 : 0) +
                                            (loadingStatus.totalIssuance ? 1 : 0) +
                                            (loadingStatus.staked ? 1 : 0)}
                                        /3
                                    </span>
                                </div>
                                <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                                    <div
                                        className="bg-primary h-full transition-all duration-500 ease-out"
                                        style={{
                                            width: `${(((loadingStatus.blockReward ? 1 : 0) + (loadingStatus.totalIssuance ? 1 : 0) + (loadingStatus.staked ? 1 : 0)) / 3) * 100}%`,
                                        }}
                                    />
                                </div>
                            </div>
                            <div className="space-y-1.5">
                                {[
                                    { key: 'blockReward', label: 'Block Reward' },
                                    { key: 'totalIssuance', label: 'Total Issuance' },
                                    { key: 'staked', label: 'Staked TAO' },
                                ].map(({ key, label }) => {
                                    const value = loadingStatus[key as keyof typeof loadingStatus];
                                    const isComplete = Boolean(value);
                                    return (
                                        <div
                                            key={key}
                                            className={`flex items-center gap-2.5 rounded-md px-3 py-2 transition-all ${isComplete ? 'bg-green-500/10' : 'bg-muted/50'}`}
                                        >
                                            {isComplete ? (
                                                <FiCheckCircle className="h-6 w-6 flex-shrink-0 text-green-500" />
                                            ) : (
                                                <div className="flex h-6 w-6 flex-shrink-0 items-center justify-center">
                                                    <div className="bg-muted-foreground h-1.5 w-1.5 animate-pulse rounded-full" />
                                                </div>
                                            )}
                                            <span
                                                className={`text-sm transition-colors ${isComplete ? 'text-foreground' : 'text-muted-foreground'}`}
                                            >
                                                Fetching {label}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="space-y-4">
                        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                            {/* Pie Chart Section */}
                            <div className="flex flex-col items-center justify-center gap-4">
                                <ResponsiveContainer width="100%" height={isMobile ? 200 : 300}>
                                    <PieChart>
                                        <Pie
                                            data={pieData}
                                            cx="50%"
                                            cy="50%"
                                            innerRadius={isMobile ? 50 : 70}
                                            outerRadius={isMobile ? 80 : 110}
                                            fill="#8884d8"
                                            dataKey="value"
                                            label={isMobile ? false : renderCustomLabel}
                                            labelLine={false}
                                            paddingAngle={2}
                                            isAnimationActive={!hasAnimatedPieRef.current}
                                            onAnimationEnd={() => {
                                                hasAnimatedPieRef.current = true;
                                            }}
                                        >
                                            {pieData.map((entry, index) => (
                                                <Cell key={`cell-${index}`} fill={COLORS[index]} />
                                            ))}
                                            <Label
                                                value="21M TAO"
                                                position="center"
                                                fill="var(--foreground)"
                                                style={{
                                                    fontSize: isMobile ? '14px' : '16px',
                                                    fontWeight: 'bold',
                                                }}
                                            />
                                        </Pie>
                                    </PieChart>
                                </ResponsiveContainer>

                                {/* Legend for mobile */}
                                {isMobile && (
                                    <div className="grid w-full grid-cols-2 gap-x-2 gap-y-1 px-4">
                                        {pieData.map((entry, index) => (
                                            <div key={index} className="flex items-center gap-1.5">
                                                <div
                                                    className="h-2.5 w-2.5 flex-shrink-0 rounded-sm"
                                                    style={{ backgroundColor: COLORS[index] }}
                                                />
                                                <div className="min-w-0 flex-1">
                                                    <p className="text-[10px] leading-[1.2] font-medium">
                                                        {entry.name}
                                                    </p>
                                                    <p className="text-muted-foreground text-[10px] leading-[1.2]">
                                                        {formatCompact(entry.value)} (
                                                        {entry.percentage}
                                                        %)
                                                    </p>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>

                            {/* Metrics Table */}
                            <div className="flex flex-col justify-center">
                                <div className={cn('space-y-1', isMobile && 'space-y-0.5')}>
                                    <div
                                        className={cn(
                                            'flex items-center justify-between py-1',
                                            isMobile && 'py-0.5'
                                        )}
                                    >
                                        <p
                                            className={cn(
                                                'text-muted-foreground text-xs',
                                                isMobile && 'text-[10px]'
                                            )}
                                        >
                                            Total Issuance
                                        </p>
                                        <p
                                            className={cn(
                                                'text-sm font-semibold',
                                                isMobile && 'text-xs'
                                            )}
                                        >
                                            {totalIssuance !== null ? (
                                                shouldAnimateIssuance ? (
                                                    <ScrambleText
                                                        text={numberWithCommas(totalIssuance, 2)}
                                                        mode="once"
                                                        duration={0.6}
                                                        speed={0.8}
                                                        revealDelay={0.1}
                                                        className={cn(
                                                            'font-semibold',
                                                            isMobile ? 'text-xs' : 'text-sm'
                                                        )}
                                                    />
                                                ) : (
                                                    numberWithCommas(totalIssuance, 2)
                                                )
                                            ) : (
                                                '0'
                                            )}{' '}
                                            TAO
                                        </p>
                                    </div>
                                    <div
                                        className={cn(
                                            'flex items-center justify-between py-1',
                                            isMobile && 'py-0.5'
                                        )}
                                    >
                                        <p
                                            className={cn(
                                                'text-muted-foreground text-xs',
                                                isMobile && 'text-[10px]'
                                            )}
                                        >
                                            Max Supply
                                        </p>
                                        <p
                                            className={cn(
                                                'text-sm font-semibold',
                                                isMobile && 'text-xs'
                                            )}
                                        >
                                            21,000,000.00 TAO
                                        </p>
                                    </div>
                                    <div
                                        className={cn(
                                            'flex items-center justify-between py-1',
                                            isMobile && 'py-0.5'
                                        )}
                                    >
                                        <p
                                            className={cn(
                                                'text-muted-foreground text-xs',
                                                isMobile && 'text-[10px]'
                                            )}
                                        >
                                            Staking Ratio
                                        </p>
                                        <p
                                            className={cn(
                                                'text-sm font-semibold',
                                                isMobile && 'text-xs'
                                            )}
                                        >
                                            {totalIssuance !== null &&
                                            totalSnStake !== null &&
                                            rootTaoStaked !== null
                                                ? (
                                                      ((totalSnStake + rootTaoStaked) /
                                                          totalIssuance) *
                                                      100
                                                  ).toFixed(2)
                                                : '0'}
                                            %
                                        </p>
                                    </div>
                                    <div
                                        className={cn(
                                            'flex items-center justify-between py-1',
                                            isMobile && 'py-0.5'
                                        )}
                                    >
                                        <p
                                            className={cn(
                                                'text-muted-foreground text-xs',
                                                isMobile && 'text-[10px]'
                                            )}
                                        >
                                            Issuance Progress
                                        </p>
                                        <p
                                            className={cn(
                                                'text-sm font-semibold',
                                                isMobile && 'text-xs'
                                            )}
                                        >
                                            {totalIssuance !== null
                                                ? ((totalIssuance / MAX_SUPPLY) * 100).toFixed(2)
                                                : '0'}
                                            %
                                        </p>
                                    </div>
                                    <div
                                        className={cn(
                                            'flex items-center justify-between py-1',
                                            isMobile && 'py-0.5'
                                        )}
                                    >
                                        <p
                                            className={cn(
                                                'text-muted-foreground text-xs',
                                                isMobile && 'text-[10px]'
                                            )}
                                        >
                                            Block Emission
                                        </p>
                                        <p
                                            className={cn(
                                                'text-sm font-semibold',
                                                isMobile && 'text-xs'
                                            )}
                                        >
                                            {blockReward !== null ? blockReward.toFixed(2) : '0'}{' '}
                                            TAO
                                        </p>
                                    </div>
                                    {halvingInfo && (
                                        <>
                                            <div
                                                className={cn(
                                                    'flex items-center justify-between py-1',
                                                    isMobile && 'py-0.5'
                                                )}
                                            >
                                                <p
                                                    className={cn(
                                                        'text-muted-foreground text-xs',
                                                        isMobile && 'text-[10px]'
                                                    )}
                                                >
                                                    Next Halving At
                                                </p>
                                                <p
                                                    className={cn(
                                                        'text-sm font-semibold',
                                                        isMobile && 'text-xs'
                                                    )}
                                                >
                                                    {numberWithCommas(
                                                        halvingInfo.nextHalvingSupply,
                                                        2
                                                    )}{' '}
                                                    TAO
                                                </p>
                                            </div>
                                            <div
                                                className={cn(
                                                    'flex items-center justify-between py-1',
                                                    isMobile && 'py-0.5'
                                                )}
                                            >
                                                <p
                                                    className={cn(
                                                        'text-muted-foreground text-xs',
                                                        isMobile && 'text-[10px]'
                                                    )}
                                                >
                                                    Days Until Halving
                                                </p>
                                                <p
                                                    className={cn(
                                                        'text-sm font-semibold',
                                                        isMobile && 'text-xs'
                                                    )}
                                                >
                                                    {halvingInfo.daysUntilHalving <= 1 ? (
                                                        '<1 day'
                                                    ) : (
                                                        <>
                                                            ~
                                                            {halvingInfo.daysUntilHalving.toLocaleString()}{' '}
                                                            days
                                                        </>
                                                    )}
                                                </p>
                                            </div>
                                            <div
                                                className={cn(
                                                    'flex items-center justify-between py-1',
                                                    isMobile && 'py-0.5'
                                                )}
                                            >
                                                <p
                                                    className={cn(
                                                        'text-muted-foreground text-xs',
                                                        isMobile && 'text-[10px]'
                                                    )}
                                                >
                                                    Est. Halving
                                                </p>
                                                <p
                                                    className={cn(
                                                        'text-sm font-semibold',
                                                        isMobile && 'text-xs'
                                                    )}
                                                >
                                                    {halvingInfo.estimatedDate.toLocaleString(
                                                        'en-US',
                                                        {
                                                            month: 'short',
                                                            day: 'numeric',
                                                            year: 'numeric',
                                                            hour: '2-digit',
                                                            minute: '2-digit',
                                                            second: '2-digit',
                                                        }
                                                    )}
                                                </p>
                                            </div>
                                        </>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
