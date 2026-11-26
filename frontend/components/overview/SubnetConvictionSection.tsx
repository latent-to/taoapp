'use client';

import { useState, type ReactNode } from 'react';
import { FiAward, FiCheck, FiCopy, FiLock } from 'react-icons/fi';
import { AddressDisplay } from '@/components/ui/address-display';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { useLockRates, useSubnetConviction } from '@/hooks/subtensor';
import { formatNumber } from '@/lib/data-utils';
import { getLockMaturityInfo } from '@/lib/lock-maturity';
import { cn } from '@/lib/utils';
import { TaoSymbol } from '@/components/ui/tao-symbol';
import type { SubnetScreenerItem } from '@/types';

const BLOCK_SECONDS = 12;

interface SubnetConvictionSectionProps {
    subnetInfo?: SubnetScreenerItem;
}

export function SubnetConvictionSection({ subnetInfo }: SubnetConvictionSectionProps) {
    const netuid = subnetInfo?.netuid;
    const { data: summary, isLoading } = useSubnetConviction(netuid);
    const { data: rates } = useLockRates();
    const { showInUSD } = useGlobalSettings();
    const { data: taoMetrics } = useTaoMetricsQuery();
    const [copiedHotkey, setCopiedHotkey] = useState<string | null>(null);

    // No chrome while loading or on subnets without locks.
    if (isLoading || !summary || summary.totalLocked <= 0) {
        return null;
    }

    const alphaPrice = subnetInfo?.price || 0;
    const formatAlphaValue = (alpha: number) => {
        const taoValue = alpha * alphaPrice;
        return showInUSD ? (
            `$${formatNumber(taoValue * (taoMetrics?.price || 0), 2)}`
        ) : (
            <>
                {formatNumber(taoValue, 2)} <TaoSymbol />
            </>
        );
    };

    const handleCopyHotkey = (hotkey: string) => {
        navigator.clipboard.writeText(hotkey);
        setCopiedHotkey(hotkey);
        setTimeout(() => setCopiedHotkey(null), 2000);
    };

    const ownerLocked =
        (summary.ownerPerpetual?.lockedMass ?? 0) + (summary.ownerDecaying?.lockedMass ?? 0);
    const nonOwnerLocked = summary.nonOwnerPerpetualTotal + summary.nonOwnerDecayingTotal;
    const maturityDays = rates ? Math.round((rates.maturityRate * BLOCK_SECONDS) / 86_400) : null;
    // Rounded from raw blocks so 3τ shows ~130, not 3 × 43 = 129.
    const maturity3Days = rates
        ? Math.round((rates.maturityRate * 3 * BLOCK_SECONDS) / 86_400)
        : null;
    const unlockDays = rates ? Math.round((rates.unlockRate * BLOCK_SECONDS) / 86_400) : null;

    const statTile = (label: string, alpha: number, sub: ReactNode) => (
        <div className="rounded-lg border border-zinc-700/50 bg-zinc-800/30 p-3">
            <div className="text-xs text-zinc-400">{label}</div>
            <div className="mt-1 text-lg font-semibold text-zinc-100">
                {formatNumber(alpha, 2)} α
            </div>
            <div className="text-xs text-zinc-500">{sub}</div>
        </div>
    );

    return (
        <div className="mt-6 space-y-3">
            <h3 className="flex items-center text-sm font-semibold text-zinc-200">
                <FiLock className="mr-2 text-emerald-400" size={16} />
                Conviction
            </h3>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {statTile(
                    'Total locked',
                    summary.totalLocked,
                    formatAlphaValue(summary.totalLocked)
                )}
                {statTile(
                    'Owner locked',
                    ownerLocked,
                    `${formatNumber(summary.ownerPerpetual?.lockedMass ?? 0, 2)} α perpetual · ${formatNumber(summary.ownerDecaying?.lockedMass ?? 0, 2)} α decaying`
                )}
                {statTile(
                    'Non-owner locked',
                    nonOwnerLocked,
                    `${formatNumber(summary.nonOwnerPerpetualTotal, 2)} α perpetual · ${formatNumber(summary.nonOwnerDecayingTotal, 2)} α decaying`
                )}
            </div>

            {summary.topHotkeys.length > 0 && (
                <Table className="min-w-[560px]">
                    <TableHeader>
                        <TableRow>
                            <TableHead className="pl-2 text-left">Hotkey</TableHead>
                            <TableHead className="pr-2 text-right">Conviction</TableHead>
                            <TableHead className="pr-2 text-right">Locked</TableHead>
                            <TableHead className="text-left">Mode</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {summary.topHotkeys.map(row => {
                            const isKing = row.hotkey === summary.mostConvictedHotkey;
                            const maturityInfo = getLockMaturityInfo(
                                row,
                                row.mode,
                                rates,
                                row.isOwner
                            );
                            return (
                                <TableRow key={row.hotkey}>
                                    <TableCell className="whitespace-nowrap">
                                        <div className="flex items-center gap-2">
                                            <AddressDisplay
                                                address={row.hotkey}
                                                variant="hotkey"
                                                href={null}
                                                textClassName="text-xs"
                                            />
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="h-4 w-4 p-0"
                                                onClick={() => handleCopyHotkey(row.hotkey)}
                                                title={
                                                    copiedHotkey === row.hotkey
                                                        ? 'Copied!'
                                                        : 'Copy full hotkey'
                                                }
                                            >
                                                {copiedHotkey === row.hotkey ? (
                                                    <FiCheck className="h-3 w-3 text-green-500" />
                                                ) : (
                                                    <FiCopy className="h-3 w-3" />
                                                )}
                                            </Button>
                                            {row.isOwner && (
                                                <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                                    Owner
                                                </span>
                                            )}
                                            {isKing && (
                                                <span
                                                    className="flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
                                                    title="Highest aggregate conviction on this subnet"
                                                >
                                                    <FiAward className="h-3 w-3" />
                                                    Most convicted
                                                </span>
                                            )}
                                        </div>
                                    </TableCell>
                                    <TableCell className="pr-2 text-right whitespace-nowrap">
                                        {formatNumber(row.conviction, 2)} α
                                        {maturityInfo && (
                                            <div
                                                className="text-[10px] text-zinc-500"
                                                title={maturityInfo.tooltip}
                                            >
                                                {maturityInfo.label}
                                            </div>
                                        )}
                                    </TableCell>
                                    <TableCell className="pr-2 text-right whitespace-nowrap">
                                        {formatNumber(row.lockedMass, 2)} α
                                        <div className="text-xs text-gray-500">
                                            {formatAlphaValue(row.lockedMass)}
                                        </div>
                                    </TableCell>
                                    <TableCell className="whitespace-nowrap">
                                        <span
                                            className={cn(
                                                'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium',
                                                row.mode === 'perpetual'
                                                    ? 'border border-violet-500/30 bg-violet-500/10 text-violet-300'
                                                    : 'border border-amber-500/30 bg-amber-500/10 text-amber-300'
                                            )}
                                        >
                                            {row.mode === 'perpetual' ? 'Perpetual' : 'Decaying'}
                                        </span>
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            )}

            {maturityDays != null && unlockDays != null && (
                <p className="text-xs text-zinc-500">
                    Conviction reaches ~63% of the locked amount after ~{maturityDays} days (~95%
                    after ~{maturity3Days} days); decaying locks unwind with a ~{unlockDays}-day
                    time constant (governance-settable). Locks to the subnet owner's hotkey mature
                    instantly.
                </p>
            )}
        </div>
    );
}
