'use client';

import { useMemo, useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { decimalFormatter } from '@/components/charts/chart-utils';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { Ticker } from '@/components/ui/tao-symbol';
import { HistoricalStakeInfo, SubnetScreenerItem } from '@/types';
import {
    FiExternalLink,
    FiLoader,
    FiArrowUp,
    FiArrowDown,
    FiChevronDown,
    FiChevronRight,
} from 'react-icons/fi';
import { useWallet } from '@/context/wallet-context';
import { fetchSubnetScreener } from '@/lib/tao-api-service';
import Identicon from '@polkadot/react-identicon';
import { AddressDisplay } from '@/components/ui/address-display';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';

interface SubnetPosition {
    netuid: number;
    amount: number;
    price: number;
    total_tao: number;
    total_usd: number;
    wallets: { address: string; name: string; amount: number }[];
}

interface AssetsTableProps {
    results: Map<string, HistoricalStakeInfo[]>;
    displayInUSD?: boolean;
    referenceTimestamp?: string | null;
}

const getSubnetDisplayName = (subnet: SubnetScreenerItem | undefined, netuid: number) =>
    netuid === 0 ? 'Root' : subnet?.subnet_name?.trim() ? subnet.subnet_name : `SN${netuid}`;

export function AssetsTable({
    results,
    displayInUSD = false,
    referenceTimestamp,
}: AssetsTableProps) {
    const router = useRouter();
    const [loadingNetuid, setLoadingNetuid] = useState<number | null>(null);
    const [expandedNetuid, setExpandedNetuid] = useState<number | null>(null);
    const [subnetData, setSubnetData] = useState<SubnetScreenerItem[]>([]);
    const { data: taoMetrics } = useTaoMetricsQuery();
    const { accounts } = useWallet();

    // Fetch subnet screener data
    useEffect(() => {
        fetchSubnetScreener().then(setSubnetData).catch(console.error);
    }, []);

    // Create a map of address to wallet name
    const walletNames = useMemo(() => {
        const map = new Map<string, string>();
        accounts.forEach(account => {
            map.set(
                account.address,
                account.name || `${account.address.slice(0, 6)}...${account.address.slice(-4)}`
            );
        });
        return map;
    }, [accounts]);

    // Create a map for quick subnet lookup
    const subnetMap = useMemo(() => {
        const map = new Map<number, SubnetScreenerItem>();
        subnetData.forEach(subnet => map.set(subnet.netuid, subnet));
        return map;
    }, [subnetData]);

    // Aggregate positions by subnet
    const subnetPositions = useMemo<SubnetPosition[]>(() => {
        if (results.size === 0) return [];

        const bySubnet = new Map<
            number,
            { stake: number; tao: number; usd: number; wallets: Map<string, number> }
        >();

        results.forEach((walletData, address) => {
            if (walletData.length === 0) return;

            // Use reference timestamp for consistency with header totals
            // Fall back to wallet's own timestamp logic if reference not available
            let targetTimestamp: string | undefined;

            if (referenceTimestamp) {
                // Check if this wallet has data at the reference timestamp
                const hasRefTimestamp = walletData.some(d => d.timestamp === referenceTimestamp);
                if (hasRefTimestamp) {
                    targetTimestamp = referenceTimestamp;
                }
            }

            // Fallback: use wallet's latest completed hourly bucket
            if (!targetTimestamp) {
                const timestamps = Array.from(
                    new Set(walletData.filter(d => d.completed).map(d => d.timestamp))
                ).sort();
                targetTimestamp = timestamps[timestamps.length - 1];
            }

            if (!targetTimestamp) return;

            walletData
                .filter(item => item.timestamp === targetTimestamp && item.netuid >= 0)
                .forEach(item => {
                    const existing = bySubnet.get(item.netuid) || {
                        stake: 0,
                        tao: 0,
                        usd: 0,
                        wallets: new Map(),
                    };
                    const currentWalletStake = existing.wallets.get(address) || 0;
                    existing.wallets.set(address, currentWalletStake + item.stake);
                    bySubnet.set(item.netuid, {
                        stake: existing.stake + item.stake,
                        tao: existing.tao + item.value_tao,
                        usd: existing.usd + item.value_usd,
                        wallets: existing.wallets,
                    });
                });
        });

        return Array.from(bySubnet.entries())
            .map(([netuid, values]) => ({
                netuid,
                amount: values.stake,
                price: values.stake > 0 ? values.tao / values.stake : 0,
                total_tao: values.tao,
                total_usd: values.usd,
                wallets: Array.from(values.wallets.entries())
                    .map(([address, amount]) => ({
                        address,
                        name:
                            walletNames.get(address) ||
                            `${address.slice(0, 6)}...${address.slice(-4)}`,
                        amount,
                    }))
                    .sort((a, b) => b.amount - a.amount),
            }))
            .sort((a, b) => b.total_usd - a.total_usd);
    }, [results, referenceTimestamp, walletNames]);

    const totalTao = subnetPositions.reduce((sum, p) => sum + p.total_tao, 0);
    const totalUsd = subnetPositions.reduce((sum, p) => sum + p.total_usd, 0);

    return (
        <div className="bg-card border-border rounded-lg border">
            <div className="flex items-center justify-between border-b p-4">
                <div className="flex items-baseline gap-2">
                    <span className="text-lg font-semibold">Assets</span>
                    <span className="text-muted-foreground text-sm">
                        ${decimalFormatter(totalUsd, 2)}
                    </span>
                </div>
            </div>

            {/* Table Header */}
            <div className="text-muted-foreground grid grid-cols-6 gap-4 border-b px-4 py-2 text-xs font-medium">
                <div className="col-span-2">Subnet</div>
                <div className="text-right">Amount</div>
                <div className="text-right">Price</div>
                <div className="text-right">Value</div>
                <div className="text-right">Share</div>
            </div>

            {/* Table Rows */}
            <div className="divide-y">
                {subnetPositions.map(position => {
                    const pct = totalTao > 0 ? (position.total_tao / totalTao) * 100 : 0;
                    const subnet = subnetMap.get(position.netuid);
                    const subnetName = getSubnetDisplayName(subnet, position.netuid);
                    const change24h = subnet?.price_1d_pct_change ?? 0;
                    const isExpanded = expandedNetuid === position.netuid;

                    return (
                        <div key={position.netuid}>
                            <div
                                className="hover:bg-muted/50 grid cursor-pointer grid-cols-6 items-center gap-4 px-4 py-3 text-sm"
                                onClick={() =>
                                    setExpandedNetuid(isExpanded ? null : position.netuid)
                                }
                            >
                                <div className="col-span-2 flex items-center gap-2">
                                    {isExpanded ? (
                                        <FiChevronDown
                                            size={14}
                                            className="text-muted-foreground flex-shrink-0"
                                        />
                                    ) : (
                                        <FiChevronRight
                                            size={14}
                                            className="text-muted-foreground flex-shrink-0"
                                        />
                                    )}
                                    <button
                                        type="button"
                                        onClick={e => {
                                            e.stopPropagation();
                                            setLoadingNetuid(position.netuid);
                                            router.push(`/subnet/${position.netuid}`);
                                        }}
                                        className="hover:text-primary flex items-center text-left transition-colors"
                                    >
                                        {loadingNetuid === position.netuid ? (
                                            <FiLoader size={20} className="animate-spin" />
                                        ) : (
                                            <SubnetLogo netuid={position.netuid} size="sm" />
                                        )}
                                    </button>
                                    <div className="flex min-w-0 flex-col">
                                        <span className="truncate font-medium">{subnetName}</span>
                                        <span className="text-muted-foreground text-xs">
                                            SN{position.netuid}
                                        </span>
                                    </div>
                                    <FiExternalLink
                                        size={12}
                                        className="text-muted-foreground hover:text-primary flex-shrink-0 cursor-pointer"
                                        onClick={e => {
                                            e.stopPropagation();
                                            setLoadingNetuid(position.netuid);
                                            router.push(`/subnet/${position.netuid}`);
                                        }}
                                    />
                                </div>
                                <div className="text-right">
                                    {decimalFormatter(position.amount, 4)}
                                </div>
                                <div className="text-right">
                                    <div>
                                        {displayInUSD
                                            ? `$${decimalFormatter(position.price * (taoMetrics?.price || 0), 2)}`
                                            : `${decimalFormatter(position.price, 4)} τ`}
                                    </div>
                                    <span
                                        className={`inline-flex items-center justify-end gap-0.5 text-xs ${
                                            change24h >= 0 ? 'text-green-500' : 'text-red-500'
                                        }`}
                                    >
                                        {change24h >= 0 ? (
                                            <FiArrowUp size={10} />
                                        ) : (
                                            <FiArrowDown size={10} />
                                        )}
                                        {decimalFormatter(Math.abs(change24h), 2)}%
                                        {displayInUSD && (
                                            <span className="text-muted-foreground ml-1">
                                                (in τ)
                                            </span>
                                        )}
                                    </span>
                                </div>
                                <div className="text-right font-medium">
                                    {displayInUSD
                                        ? `$${decimalFormatter(position.total_usd, 2)}`
                                        : `${decimalFormatter(position.total_tao, 2)} τ`}
                                </div>
                                <div className="text-right">
                                    <span className="bg-muted rounded px-2 py-0.5 text-xs">
                                        {decimalFormatter(pct, 1)}%
                                    </span>
                                </div>
                            </div>

                            {/* Expanded wallet details */}
                            {isExpanded && position.wallets.length > 0 && (
                                <div className="bg-muted/30 border-t px-4 py-3">
                                    <div className="text-muted-foreground mb-2 text-xs font-medium">
                                        Held by {position.wallets.length} wallet
                                        {position.wallets.length > 1 ? 's' : ''}
                                    </div>
                                    <div className="space-y-2">
                                        {position.wallets.map(wallet => (
                                            <button
                                                type="button"
                                                key={wallet.address}
                                                onClick={e => {
                                                    e.stopPropagation();
                                                    router.push(`/portfolio/${wallet.address}`);
                                                }}
                                                className="hover:bg-muted/50 group flex w-full cursor-pointer items-center justify-between rounded px-2 py-1 text-sm transition-colors"
                                            >
                                                <div className="flex items-center gap-2">
                                                    <Identicon value={wallet.address} size={20} />
                                                    <span className="font-medium">
                                                        {wallet.name}
                                                    </span>
                                                    <AddressDisplay
                                                        address={wallet.address}
                                                        href={null}
                                                        avatar={false}
                                                        head={6}
                                                        tail={4}
                                                        tag="inline"
                                                        textClassName="text-muted-foreground text-xs"
                                                    />
                                                    <FiExternalLink
                                                        size={12}
                                                        className="text-muted-foreground group-hover:text-primary transition-colors"
                                                    />
                                                </div>
                                                <span className="text-muted-foreground">
                                                    {decimalFormatter(wallet.amount, 4)}{' '}
                                                    <Ticker
                                                        symbol={
                                                            position.netuid === 0
                                                                ? 'T'
                                                                : subnet?.symbol || 'α'
                                                        }
                                                    />
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>

            {subnetPositions.length === 0 && (
                <div className="text-muted-foreground py-8 text-center">No positions found</div>
            )}
        </div>
    );
}
