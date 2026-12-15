'use client';

import { useState, useEffect, useMemo } from 'react';
import { useWallet } from '@/context/wallet-context';
import { fetchColdkeyHistoricalStake } from '@/lib/tao-api-service';
import { HistoricalStakeInfo } from '@/types';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import {
    FiArrowUp,
    FiArrowDown,
    FiCheck,
    FiLoader,
    FiRefreshCw,
    FiX,
    FiAlertTriangle,
} from 'react-icons/fi';
import { decimalFormatter } from '@/components/charts/chart-utils';
import { WalletsTable } from './WalletsTable';
import { AssetsTable } from './AssetsTable';
import { AddressDisplay } from '@/components/ui/address-display';
import { cn } from '@/lib/utils';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { parseUtc } from '@/lib/format-date';

interface AggregatedDataPoint {
    timestamp: string;
    value_tao: number;
    value_usd: number;
}

// Format date for tooltip
const formatDateTime = (timestamp: string | number) => {
    try {
        if (typeof timestamp !== 'string') return '';
        const date = parseUtc(timestamp);
        if (isNaN(date.getTime())) return '';
        return (
            date.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' }) +
            ' ' +
            date.toLocaleTimeString(undefined, {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
            })
        );
    } catch {
        return '';
    }
};

export function MultiWalletsOverview() {
    const { accounts } = useWallet();
    const [loading, setLoading] = useState(false);
    const [loadingProgress, setLoadingProgress] = useState({ current: 0, total: 0 });
    const [results, setResults] = useState<Map<string, HistoricalStakeInfo[]>>(new Map());
    const [errors, setErrors] = useState<Map<string, Error>>(new Map());
    const { showInUSD: displayInUSD, setShowInUSD: setDisplayInUSD } = useGlobalSettings();
    const [showMigrationNotice, setShowMigrationNotice] = useState(false);
    const [isDisplayMounted, setIsDisplayMounted] = useState(false);
    const [refreshTrigger, setRefreshTrigger] = useState(0);
    const [isMobile, setIsMobile] = useState(false);

    // Load preferences from localStorage after mount (avoids hydration mismatch)
    useEffect(() => {
        const noticeDismissed = localStorage.getItem('multi-wallet-migration-notice-dismissed');
        setShowMigrationNotice(noticeDismissed !== 'true');
        setIsDisplayMounted(true);
    }, []);

    const dismissMigrationNotice = () => {
        setShowMigrationNotice(false);
        localStorage.setItem('multi-wallet-migration-notice-dismissed', 'true');
    };

    // Memoize unique addresses to avoid effect re-running on accounts reference change
    const uniqueAddresses = useMemo(
        () => Array.from(new Set(accounts.map(account => account.address))),
        [accounts]
    );

    // Mobile detection
    useEffect(() => {
        const checkIsMobile = () => {
            setIsMobile(window.innerWidth < 768);
        };

        checkIsMobile();
        window.addEventListener('resize', checkIsMobile);
        return () => window.removeEventListener('resize', checkIsMobile);
    }, []);

    useEffect(() => {
        let cancelled = false;

        const fetchAllHistoricalStakes = async () => {
            if (uniqueAddresses.length === 0) {
                setLoading(false);
                setResults(new Map());
                setErrors(new Map());
                return;
            }

            setLoading(true);
            setResults(new Map());
            setErrors(new Map());
            setLoadingProgress({ current: 0, total: uniqueAddresses.length });

            const end = new Date();
            const start = new Date();
            start.setDate(start.getDate() - 14);

            const startISO = start.toISOString();
            const endISO = end.toISOString();

            const newResults = new Map<string, HistoricalStakeInfo[]>();
            const newErrors = new Map<string, Error>();

            let loaded = 0;
            for (const address of uniqueAddresses) {
                if (cancelled) break;

                try {
                    const data = await fetchColdkeyHistoricalStake({
                        coldkey: address,
                        start: startISO,
                        end: endISO,
                    });

                    if (cancelled) break;

                    loaded++;
                    newResults.set(address, data);
                    setLoadingProgress({ current: loaded, total: uniqueAddresses.length });
                    setResults(new Map(newResults));
                } catch (error) {
                    if (cancelled) break;

                    loaded++;
                    newErrors.set(
                        address,
                        error instanceof Error ? error : new Error('Failed to fetch data')
                    );
                    setLoadingProgress({ current: loaded, total: uniqueAddresses.length });
                    setErrors(new Map(newErrors));
                }
            }

            if (!cancelled) {
                setLoading(false);
            }
        };

        fetchAllHistoricalStakes();

        return () => {
            cancelled = true;
        };
    }, [uniqueAddresses, refreshTrigger]);

    // Aggregate all wallet data by timestamp
    const aggregatedChartData = useMemo<AggregatedDataPoint[]>(() => {
        if (results.size === 0) return [];

        const byTimestamp = new Map<string, { tao: number; usd: number }>();

        results.forEach(walletData => {
            walletData.forEach(item => {
                if (!item.completed) {
                    return;
                }
                const existing = byTimestamp.get(item.timestamp) || { tao: 0, usd: 0 };
                byTimestamp.set(item.timestamp, {
                    tao: existing.tao + item.value_tao,
                    usd: existing.usd + item.value_usd,
                });
            });
        });

        return Array.from(byTimestamp.entries())
            .map(([timestamp, values]) => ({
                timestamp,
                value_tao: values.tao,
                value_usd: values.usd,
            }))
            .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    }, [results]);

    // Get reference timestamp (the latest from aggregated data, used for consistency)
    const referenceTimestamp = useMemo(() => {
        if (aggregatedChartData.length === 0) return null;
        return aggregatedChartData[aggregatedChartData.length - 1].timestamp;
    }, [aggregatedChartData]);

    // Get current total values (latest data point)
    const currentTotals = useMemo(() => {
        if (aggregatedChartData.length === 0) {
            return { tao: 0, usd: 0 };
        }
        const latest = aggregatedChartData[aggregatedChartData.length - 1];
        return { tao: latest.value_tao, usd: latest.value_usd };
    }, [aggregatedChartData]);

    // Calculate 24h change (find data point closest to 24h ago by timestamp)
    const change24h = useMemo(() => {
        if (aggregatedChartData.length < 2) {
            return { tao: 0, usd: 0, pct: 0 };
        }

        const current = aggregatedChartData[aggregatedChartData.length - 1];
        const currentTime = new Date(current.timestamp).getTime();
        const target24hAgo = currentTime - 24 * 60 * 60 * 1000;

        // Find the data point closest to 24h ago
        let closestIndex = 0;
        let closestDiff = Infinity;
        for (let i = 0; i < aggregatedChartData.length - 1; i++) {
            const timestamp = new Date(aggregatedChartData[i].timestamp).getTime();
            const diff = Math.abs(timestamp - target24hAgo);
            if (diff < closestDiff) {
                closestDiff = diff;
                closestIndex = i;
            }
        }

        const past = aggregatedChartData[closestIndex];
        const diff = current.value_usd - past.value_usd;
        const pct = past.value_usd !== 0 ? (diff / past.value_usd) * 100 : 0;
        return { tao: current.value_tao - past.value_tao, usd: diff, pct };
    }, [aggregatedChartData]);

    const hasData = results.size > 0 && aggregatedChartData.length > 0;

    // Show mobile not supported message
    if (isMobile) {
        return (
            <div className="flex min-h-[60vh] w-full items-center justify-center px-2">
                <div className="text-center">
                    <h2 className="mb-2 text-2xl font-bold">
                        Multi-Wallets Viewer is not supported on mobile
                    </h2>
                    <p className="text-muted-foreground">Native mobile app coming soon</p>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                    <div>
                        <h2 className="hidden text-2xl font-bold md:block">Multi-Wallets</h2>
                        <h3 className="text-xl font-bold md:hidden">Multi-Wallets</h3>
                    </div>
                    {uniqueAddresses.length > 0 && (
                        <span className="text-muted-foreground text-sm font-medium">
                            {results.size}/{uniqueAddresses.length} wallets
                        </span>
                    )}
                    <button
                        type="button"
                        onClick={() => setRefreshTrigger(prev => prev + 1)}
                        disabled={loading}
                        className={cn(
                            'text-muted-foreground hover:text-foreground hover:bg-muted rounded-md p-1.5 transition-colors',
                            loading && 'cursor-not-allowed opacity-50'
                        )}
                        title="Refresh data"
                    >
                        <FiRefreshCw size={16} className={loading ? 'animate-spin' : ''} />
                    </button>
                </div>
                {/* Currency toggle */}
                {!loading && isDisplayMounted && (
                    <div className="flex h-8 overflow-hidden rounded-md border shadow-sm">
                        <button
                            type="button"
                            onClick={() => setDisplayInUSD(true)}
                            className={cn(
                                'h-full px-3 py-1 text-xs font-medium transition-colors',
                                displayInUSD
                                    ? 'bg-primary text-primary-foreground'
                                    : 'bg-background hover:bg-muted'
                            )}
                        >
                            $
                        </button>
                        <button
                            type="button"
                            onClick={() => setDisplayInUSD(false)}
                            className={cn(
                                'h-full px-3 py-1 text-xs font-medium transition-colors',
                                !displayInUSD
                                    ? 'bg-primary text-primary-foreground'
                                    : 'bg-background hover:bg-muted'
                            )}
                        >
                            TAO
                        </button>
                    </div>
                )}
            </div>

            {/* Migration Notice Banner */}
            {isDisplayMounted && showMigrationNotice && (
                <div className="flex items-center justify-center gap-2 rounded-full border border-blue-500/30 bg-blue-500/10 px-4 py-2 text-sm text-blue-400">
                    <FiAlertTriangle size={16} />
                    <span>
                        This page will move to <span className="font-medium">/portfolio</span> soon.
                        Current /portfolio will become <span className="font-medium">/wallet</span>.
                    </span>
                    <button
                        type="button"
                        onClick={dismissMigrationNotice}
                        className="ml-2 rounded-full p-0.5 hover:bg-blue-500/20"
                        aria-label="Dismiss"
                    >
                        <FiX size={14} />
                    </button>
                </div>
            )}

            {loading && (
                <div className="flex flex-col items-center gap-4 py-8">
                    <LoadingSpinner message="Loading wallets..." size="md" />
                    <div className="flex flex-col gap-1.5">
                        {uniqueAddresses.map((address, index) => {
                            const isLoaded = index < loadingProgress.current;
                            const isLoading = index === loadingProgress.current;
                            const hasError = errors.has(address);

                            return (
                                <div
                                    key={address}
                                    className={`flex items-center gap-2 font-mono text-xs transition-opacity ${
                                        hasError
                                            ? 'text-red-500'
                                            : isLoaded
                                              ? 'text-green-500'
                                              : isLoading
                                                ? 'text-foreground'
                                                : 'text-muted-foreground/50'
                                    }`}
                                >
                                    {hasError ? (
                                        <FiX size={12} />
                                    ) : isLoaded ? (
                                        <FiCheck size={12} />
                                    ) : isLoading ? (
                                        <FiLoader size={12} className="animate-spin" />
                                    ) : (
                                        <span className="w-3" />
                                    )}
                                    <AddressDisplay
                                        address={address}
                                        href={null}
                                        head={8}
                                        tail={4}
                                        tag="inline"
                                        className="gap-2"
                                    />
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {!loading && errors.size > 0 && (
                <div className="bg-card border-border overflow-hidden rounded-lg border">
                    <div className="flex items-center gap-2 border-b border-red-500/20 bg-red-500/10 px-4 py-3">
                        <FiX className="text-red-500" size={16} />
                        <span className="font-medium text-red-500">
                            Failed to load {errors.size} {errors.size === 1 ? 'wallet' : 'wallets'}
                        </span>
                    </div>
                    <div className="divide-y">
                        {Array.from(errors.entries()).map(([address, error]) => (
                            <div key={address} className="flex items-center gap-3 px-4 py-2.5">
                                <AddressDisplay
                                    address={address}
                                    href={null}
                                    avatar={20}
                                    head={8}
                                    tail={4}
                                    tag="inline"
                                    textClassName="text-sm"
                                />
                                <span className="text-muted-foreground text-sm">
                                    {error.message}
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {!loading && accounts.length === 0 && (
                <div className="text-muted-foreground py-16 text-center text-xl">
                    Connect a wallet to view multi-wallet overview
                </div>
            )}

            {!loading && accounts.length > 0 && !hasData && errors.size === 0 && (
                <div className="text-muted-foreground py-16 text-center text-xl">
                    No positions found for connected wallets
                </div>
            )}

            {!loading && hasData && (
                <>
                    {/* Total Worth + Chart Section */}
                    <div className="bg-card border-border rounded-lg border p-4 md:p-6">
                        <div className="flex flex-col gap-4 md:flex-row md:items-center">
                            {/* Total Worth */}
                            <div className="flex-shrink-0 md:w-[320px]">
                                <div className="text-muted-foreground text-sm">Total Worth</div>
                                {displayInUSD ? (
                                    <>
                                        <div className="text-4xl font-bold md:text-5xl">
                                            ${decimalFormatter(currentTotals.usd, 2)}
                                        </div>
                                        <div className="text-muted-foreground mt-1 text-xl">
                                            {decimalFormatter(currentTotals.tao, 2)} τ
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        <div className="text-4xl font-bold md:text-5xl">
                                            {decimalFormatter(currentTotals.tao, 2)} τ
                                        </div>
                                        <div className="text-muted-foreground mt-1 text-xl">
                                            ${decimalFormatter(currentTotals.usd, 2)}
                                        </div>
                                    </>
                                )}
                                <div className="mt-2 flex items-center gap-1.5">
                                    <span
                                        className={
                                            change24h.usd >= 0 ? 'text-green-500' : 'text-red-500'
                                        }
                                    >
                                        {change24h.usd >= 0 ? '+' : '-'}$
                                        {decimalFormatter(Math.abs(change24h.usd), 2)}
                                    </span>
                                    <span
                                        className={`flex items-center gap-0.5 rounded px-1.5 py-0.5 text-xs ${
                                            change24h.pct >= 0
                                                ? 'bg-green-500/20 text-green-500'
                                                : 'bg-red-500/20 text-red-500'
                                        }`}
                                    >
                                        {change24h.pct >= 0 ? (
                                            <FiArrowUp size={12} />
                                        ) : (
                                            <FiArrowDown size={12} />
                                        )}
                                        {decimalFormatter(Math.abs(change24h.pct), 2)}%
                                    </span>
                                    <span className="text-muted-foreground text-xs">24H</span>
                                </div>
                            </div>

                            {/* Chart - Sparkline style */}
                            <div className="h-[80px] min-w-0 flex-1 md:h-[100px]">
                                <ResponsiveContainer width="100%" height="100%">
                                    <LineChart
                                        data={aggregatedChartData}
                                        margin={{ top: 0, right: 0, left: 0, bottom: 0 }}
                                    >
                                        <XAxis dataKey="timestamp" hide />
                                        <YAxis domain={['auto', 'auto']} hide />
                                        <Tooltip
                                            content={({ active, payload, label }) => {
                                                if (!active || !payload || !payload.length)
                                                    return null;
                                                const value = payload[0].value as number;
                                                const startValue = displayInUSD
                                                    ? aggregatedChartData[0]?.value_usd
                                                    : aggregatedChartData[0]?.value_tao;
                                                const pctDiff =
                                                    startValue && startValue > 0
                                                        ? ((value - startValue) / startValue) * 100
                                                        : 0;
                                                const isPositive = pctDiff >= 0;

                                                return (
                                                    <div className="border-border rounded-lg border bg-black p-4 shadow-lg">
                                                        <div className="text-muted-foreground text-sm">
                                                            {formatDateTime(label)}
                                                        </div>
                                                        <div className="mt-1 text-xl font-bold">
                                                            {displayInUSD
                                                                ? `$${decimalFormatter(value, 2)}`
                                                                : `${decimalFormatter(value, 2)} τ`}
                                                        </div>
                                                        <div
                                                            className={`mt-1 text-sm font-medium ${
                                                                isPositive
                                                                    ? 'text-green-500'
                                                                    : 'text-red-500'
                                                            }`}
                                                        >
                                                            {isPositive ? '+' : ''}
                                                            {decimalFormatter(pctDiff, 2)}% 2W
                                                        </div>
                                                    </div>
                                                );
                                            }}
                                        />
                                        <Line
                                            type="monotone"
                                            dataKey={displayInUSD ? 'value_usd' : 'value_tao'}
                                            name="Total"
                                            stroke="var(--chart-1)"
                                            strokeWidth={2}
                                            dot={false}
                                            isAnimationActive={true}
                                        />
                                    </LineChart>
                                </ResponsiveContainer>
                            </div>
                        </div>
                    </div>

                    {/* Assets Table */}
                    <AssetsTable
                        results={results}
                        displayInUSD={displayInUSD}
                        referenceTimestamp={referenceTimestamp}
                    />

                    {/* Wallets Table */}
                    <WalletsTable
                        results={results}
                        displayInUSD={displayInUSD}
                        referenceTimestamp={referenceTimestamp}
                    />
                </>
            )}
        </div>
    );
}
