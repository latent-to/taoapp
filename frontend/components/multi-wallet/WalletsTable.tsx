'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Identicon from '@polkadot/react-identicon';
import { AddressDisplay } from '@/components/ui/address-display';
import { decimalFormatter } from '@/components/charts/chart-utils';
import { FiExternalLink, FiLoader } from 'react-icons/fi';
import { HistoricalStakeInfo } from '@/types';
import { LineChart, Line, ResponsiveContainer, YAxis } from 'recharts';

interface WalletData {
    address: string;
    value_tao: number;
    value_usd: number;
    trendData: { timestamp: string; value_tao: number; value_usd: number }[];
}

interface WalletsTableProps {
    results: Map<string, HistoricalStakeInfo[]>;
    displayInUSD?: boolean;
    referenceTimestamp?: string | null;
}

export function WalletsTable({
    results,
    displayInUSD = false,
    referenceTimestamp,
}: WalletsTableProps) {
    const router = useRouter();
    const [loadingAddress, setLoadingAddress] = useState<string | null>(null);

    // Compute wallet totals and trend data from results
    const wallets = useMemo<WalletData[]>(() => {
        if (results.size === 0) return [];

        return Array.from(results.entries()).map(([address, walletData]) => {
            if (walletData.length === 0) {
                return { address, value_tao: 0, value_usd: 0, trendData: [] };
            }

            // Aggregate completed hourly buckets for trend data
            const byTimestamp = new Map<string, { tao: number; usd: number }>();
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

            const trendData = Array.from(byTimestamp.entries())
                .map(([timestamp, values]) => ({
                    timestamp,
                    value_tao: values.tao,
                    value_usd: values.usd,
                }))
                .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

            // Use reference timestamp for consistent values with header totals
            // Fall back to wallet's latest if reference not available
            let totalTao = 0;
            let totalUsd = 0;

            if (referenceTimestamp && byTimestamp.has(referenceTimestamp)) {
                const refData = byTimestamp.get(referenceTimestamp)!;
                totalTao = refData.tao;
                totalUsd = refData.usd;
            } else {
                // Fallback: use latest from trendData
                const latest = trendData[trendData.length - 1];
                totalTao = latest?.value_tao || 0;
                totalUsd = latest?.value_usd || 0;
            }

            return { address, value_tao: totalTao, value_usd: totalUsd, trendData };
        });
    }, [results, referenceTimestamp]);

    const totalTao = wallets.reduce((sum, w) => sum + w.value_tao, 0);
    const totalUsd = wallets.reduce((sum, w) => sum + w.value_usd, 0);

    const sortedWallets = useMemo(() => {
        return [...wallets].sort((a, b) => b.value_tao - a.value_tao);
    }, [wallets]);

    return (
        <div className="bg-card border-border rounded-lg border">
            <div className="flex items-center justify-between border-b p-4">
                <div className="flex items-baseline gap-2">
                    <span className="text-lg font-semibold">Wallets</span>
                    <span className="text-muted-foreground text-sm">
                        {wallets.length} connected
                    </span>
                </div>
            </div>

            {/* Table Header */}
            <div className="text-muted-foreground grid grid-cols-5 gap-4 border-b px-4 py-2 text-xs font-medium">
                <div>Wallet</div>
                <div className="text-right">Value (TAO)</div>
                <div className="text-right">Value (USD)</div>
                <div className="text-right">Share</div>
                <div className="text-right">2W Trend</div>
            </div>

            {/* Table Rows */}
            <div className="divide-y">
                {sortedWallets.map(wallet => {
                    const pct = totalTao > 0 ? (wallet.value_tao / totalTao) * 100 : 0;

                    return (
                        <div
                            key={wallet.address}
                            className="hover:bg-muted/50 grid grid-cols-5 items-center gap-4 px-4 py-3 text-sm transition-colors"
                        >
                            <button
                                type="button"
                                onClick={() => {
                                    setLoadingAddress(wallet.address);
                                    router.push(`/portfolio/${wallet.address}`);
                                }}
                                className="flex items-center gap-2 text-left"
                            >
                                {loadingAddress === wallet.address ? (
                                    <FiLoader size={24} className="animate-spin" />
                                ) : (
                                    <Identicon value={wallet.address} size={24} />
                                )}
                                {/* Own wallets: keep the address visible beside any label */}
                                <AddressDisplay
                                    address={wallet.address}
                                    href={null}
                                    avatar={false}
                                    head={6}
                                    tail={4}
                                    tag="inline"
                                />
                                <FiExternalLink size={12} className="text-muted-foreground" />
                            </button>
                            <div className="text-right font-medium">
                                {decimalFormatter(wallet.value_tao, 2)} τ
                            </div>
                            <div className="text-right font-medium">
                                ${decimalFormatter(wallet.value_usd, 2)}
                            </div>
                            <div className="text-right">
                                <span className="bg-muted rounded px-2 py-0.5 text-xs">
                                    {decimalFormatter(pct, 1)}%
                                </span>
                            </div>
                            <div className="h-8 w-full">
                                {wallet.trendData.length > 1 && (
                                    <ResponsiveContainer width="100%" height="100%">
                                        <LineChart data={wallet.trendData}>
                                            <YAxis domain={['auto', 'auto']} hide />
                                            <Line
                                                type="monotone"
                                                dataKey={displayInUSD ? 'value_usd' : 'value_tao'}
                                                stroke="var(--chart-1)"
                                                strokeWidth={1.5}
                                                dot={false}
                                                isAnimationActive={false}
                                            />
                                        </LineChart>
                                    </ResponsiveContainer>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            {wallets.length === 0 && (
                <div className="text-muted-foreground py-8 text-center">No wallets connected</div>
            )}

            {/* Total Row */}
            {wallets.length > 0 && (
                <div className="bg-muted/30 grid grid-cols-5 items-center gap-4 border-t px-4 py-3 text-sm font-semibold">
                    <div>Total</div>
                    <div className="text-right">{decimalFormatter(totalTao, 2)} τ</div>
                    <div className="text-right">${decimalFormatter(totalUsd, 2)}</div>
                    <div className="text-right">
                        <span className="bg-muted rounded px-2 py-0.5 text-xs">100%</span>
                    </div>
                    <div />
                </div>
            )}
        </div>
    );
}
