'use client';

import { useMemo, useState } from 'react';
import * as React from 'react';
import { FiCheck, FiCopy, FiLock, FiPlus, FiRepeat } from 'react-icons/fi';
import Link from 'next/link';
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
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { SubnetLogo } from '@/components/ui/subnet-logo';
import { TaoSymbol } from '@/components/ui/tao-symbol';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { DragScrollWrapper } from '@/components/explorer/ui';
import { useSubnetContext } from '@/context/subnet-context';
import { usePortfolioSelection } from '@/context/portfolio-context';
import { useWallet } from '@/context/wallet-context';
import { useGlobalSettings } from '@/hooks/useGlobalSettings';
import { useTaoMetricsQuery } from '@/hooks/useTaoMetricsQuery';
import { useColdkeyLocks, useLockRates } from '@/hooks/subtensor';
import { formatNumber } from '@/lib/data-utils';
import { cn } from '@/lib/utils';
import type { ColdkeyLockRow } from '@/lib/subtensor-locks';
import { getLockMaturityInfo } from '@/lib/lock-maturity';
import { LockAlphaDialog } from '../LockAlphaDialog';
import { LockModeDialog } from '../LockModeDialog';
import { TransactionSearchInput } from '../shared/TransactionSearchInput';
import { matchesSearchTerm } from '../shared/utils';

const BLOCK_SECONDS = 12;

function blocksToApproxDays(blocks: number): number {
    return Math.round((blocks * BLOCK_SECONDS) / 86_400);
}

function formatBlocksAgo(blocks: number): string {
    const seconds = blocks * BLOCK_SECONDS;
    if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m ago`;
    if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`;
    return `${Math.round(seconds / 86_400)}d ago`;
}

function ModeBadge({ mode }: { mode: ColdkeyLockRow['mode'] }) {
    return (
        <span
            className={cn(
                'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium',
                mode === 'perpetual'
                    ? 'border border-violet-500/30 bg-violet-500/10 text-violet-300'
                    : 'border border-amber-500/30 bg-amber-500/10 text-amber-300'
            )}
        >
            {mode === 'perpetual' ? 'Perpetual' : 'Decaying'}
        </span>
    );
}

export function LocksTab() {
    const { coldkey } = usePortfolioSelection();
    const { selectedAccount } = useWallet();
    const { subnetScreenerItems } = useSubnetContext();
    const { showInUSD } = useGlobalSettings();
    const { data: taoMetrics } = useTaoMetricsQuery();

    const locksQuery = useColdkeyLocks(coldkey || undefined);
    const { data: rates } = useLockRates();

    const [copiedHotkey, setCopiedHotkey] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [lockDialog, setLockDialog] = useState<{
        open: boolean;
        prefill?: { netuid: number; hotkey: string };
    }>({ open: false });
    const [modeDialogLock, setModeDialogLock] = useState<ColdkeyLockRow | null>(null);

    const isOwnView = !!selectedAccount && selectedAccount.address === coldkey;
    const locks = locksQuery.data ?? [];
    const filteredLocks = useMemo(() => {
        if (!search.trim()) return locksQuery.data ?? [];
        return (locksQuery.data ?? []).filter(lock => {
            const subnetName =
                subnetScreenerItems.find(s => s.netuid === lock.netuid)?.subnet_name ||
                `Subnet ${lock.netuid}`;
            return matchesSearchTerm(search, [lock.netuid, subnetName, lock.hotkey, lock.mode]);
        });
    }, [locksQuery.data, search, subnetScreenerItems]);
    // No data and no error covers both an in-flight fetch AND a query still
    // disabled while the chain API connects — `isLoading` is false in the
    // disabled state, which must not render as "no locks found".
    const isAwaitingData = locksQuery.data === undefined && !locksQuery.isError;

    const handleCopyHotkey = (hotkey: string) => {
        navigator.clipboard.writeText(hotkey);
        setCopiedHotkey(hotkey);
        setTimeout(() => setCopiedHotkey(null), 2000);
    };

    const getSubnetName = (netuid: number) => {
        const subnet = subnetScreenerItems.find(s => s.netuid === netuid);
        return subnet?.subnet_name || `Subnet ${netuid}`;
    };

    const lockedValue = (lock: ColdkeyLockRow) => {
        const price = subnetScreenerItems.find(s => s.netuid === lock.netuid)?.price || 0;
        const taoValue = lock.lockedMass * price;
        return showInUSD ? (
            `$${formatNumber(taoValue * (taoMetrics?.price || 0), 2)}`
        ) : (
            <>
                {formatNumber(taoValue, 2)} <TaoSymbol />
            </>
        );
    };

    const maturityDays = rates ? blocksToApproxDays(rates.maturityRate) : null;

    const header = (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h4 className="flex items-center text-sm font-semibold text-zinc-200">
                <FiLock className="mr-2 text-emerald-400" size={14} />
                Conviction Locks
            </h4>
            <div className="flex flex-wrap items-center gap-2">
                {locks.length > 0 && (
                    <TransactionSearchInput
                        value={search}
                        onChange={setSearch}
                        placeholder="Search subnet or hotkey"
                        debounceMs={0}
                        className="sm:w-72"
                    />
                )}
                {isOwnView && (
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-8 border-zinc-700 bg-zinc-800/50 px-3 hover:bg-zinc-700"
                        onClick={() => setLockDialog({ open: true })}
                    >
                        <FiPlus className="mr-2 h-4 w-4" />
                        Lock Alpha
                    </Button>
                )}
            </div>
        </div>
    );

    // One return path so the dialogs stay mounted in loading/error states —
    // the header's Lock Alpha button must always open a live dialog.
    let body: React.ReactNode;
    if (isAwaitingData) {
        body = (
            <div className="py-8">
                <LoadingSpinner message="Loading locks..." size="md" />
            </div>
        );
    } else if (locksQuery.isError && locksQuery.data === undefined) {
        // Fatal only when there is nothing cached to show — a failed 60s
        // background refetch keeps the cached table on screen instead.
        body = (
            <div className="flex flex-col items-center gap-3 py-8">
                <span className="text-rose-400">
                    Error loading locks: {(locksQuery.error as Error).message}
                </span>
                <Button variant="outline" size="sm" onClick={() => locksQuery.refetch()}>
                    Retry
                </Button>
            </div>
        );
    } else {
        body =
            locks.length === 0 ? (
                <div className="flex flex-col items-center gap-3 py-10 text-center">
                    <span className="text-sm text-zinc-400">No conviction locks found.</span>
                    <p className="max-w-md text-xs text-zinc-500">
                        Locking alpha to a hotkey builds conviction, a public on-chain signal of
                        long-term commitment. Locked alpha keeps earning rewards but cannot be
                        unstaked below the locked amount
                        {maturityDays
                            ? `; conviction reaches ~63% of the locked amount after ~${maturityDays} days`
                            : ''}
                        .
                    </p>
                    {isOwnView && (
                        <Button
                            size="sm"
                            className="mt-1"
                            onClick={() => setLockDialog({ open: true })}
                        >
                            <FiPlus className="mr-2 h-4 w-4" />
                            Lock Alpha
                        </Button>
                    )}
                </div>
            ) : filteredLocks.length === 0 ? (
                <div className="flex items-center justify-center py-10 text-sm text-zinc-400">
                    No locks found matching that search.
                </div>
            ) : (
                <DragScrollWrapper dragFromInteractive="thead">
                    {/* w-full + table-auto override the wrapper's w-max/table-fixed so the
                        table fills the card and columns size to content; min-w keeps it
                        scrollable inside DragScrollWrapper on narrow screens. */}
                    <Table noScrollWrapper className="w-full min-w-[820px] table-auto">
                        <TableHeader>
                            <TableRow>
                                <TableHead className="pl-2 text-left">Subnet</TableHead>
                                <TableHead className="text-left">Conviction Hotkey</TableHead>
                                <TableHead className="pr-2 text-right">Locked</TableHead>
                                <TableHead className="pr-2 text-right">Conviction</TableHead>
                                <TableHead className="text-left">Mode</TableHead>
                                <TableHead className="pr-2 text-right">Last Update</TableHead>
                                {isOwnView && (
                                    <TableHead className="pr-2 text-right">Actions</TableHead>
                                )}
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {filteredLocks.map(lock => {
                                const convictionPct =
                                    lock.lockedMass > 0
                                        ? Math.min((lock.conviction / lock.lockedMass) * 100, 100)
                                        : 0;
                                const maturityInfo = getLockMaturityInfo(
                                    lock,
                                    lock.mode,
                                    rates,
                                    lock.isOwnerHotkey
                                );
                                return (
                                    <TableRow key={`${lock.netuid}-${lock.hotkey}`}>
                                        <TableCell className="p-2 pl-3 whitespace-nowrap">
                                            <div className="flex items-center">
                                                <div className="mr-2 flex h-7 w-7 items-center justify-center">
                                                    <SubnetLogo netuid={lock.netuid} size="md" />
                                                </div>
                                                <Link
                                                    href={`/subnets/${lock.netuid}`}
                                                    className="truncate font-medium text-zinc-200 transition-colors hover:text-white hover:underline"
                                                >
                                                    {`${lock.netuid} ${getSubnetName(lock.netuid)}`}
                                                </Link>
                                            </div>
                                        </TableCell>
                                        <TableCell className="whitespace-nowrap">
                                            <div className="flex items-center gap-2">
                                                <AddressDisplay
                                                    address={lock.hotkey}
                                                    href={null}
                                                    head={6}
                                                    tail={4}
                                                    textClassName="text-xs"
                                                />
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    className="h-4 w-4 p-0"
                                                    onClick={() => handleCopyHotkey(lock.hotkey)}
                                                    title={
                                                        copiedHotkey === lock.hotkey
                                                            ? 'Copied!'
                                                            : 'Copy full hotkey'
                                                    }
                                                >
                                                    {copiedHotkey === lock.hotkey ? (
                                                        <FiCheck className="h-3 w-3 text-green-500" />
                                                    ) : (
                                                        <FiCopy className="h-3 w-3" />
                                                    )}
                                                </Button>
                                            </div>
                                        </TableCell>
                                        <TableCell className="pr-2 text-right whitespace-nowrap">
                                            {formatNumber(lock.lockedMass, 2)} α
                                            <div className="text-xs text-gray-500">
                                                {lockedValue(lock)}
                                            </div>
                                        </TableCell>
                                        <TableCell className="pr-2 text-right whitespace-nowrap">
                                            <TooltipProvider delayDuration={0}>
                                                <Tooltip>
                                                    <TooltipTrigger asChild>
                                                        <div>
                                                            {formatNumber(lock.conviction, 2)} α
                                                            <div className="mt-1 ml-auto h-1 w-20 overflow-hidden rounded-full bg-zinc-700/60">
                                                                <div
                                                                    className="h-full rounded-full bg-emerald-400/80"
                                                                    style={{
                                                                        width: `${convictionPct}%`,
                                                                    }}
                                                                />
                                                            </div>
                                                            {maturityInfo && (
                                                                <div className="mt-0.5 text-[10px] text-zinc-500">
                                                                    {maturityInfo.label}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </TooltipTrigger>
                                                    <TooltipContent className="max-w-[280px]">
                                                        Conviction matured toward the locked amount
                                                        ({convictionPct.toFixed(1)}% of current
                                                        locked mass).
                                                        {maturityInfo && (
                                                            <> {maturityInfo.tooltip}</>
                                                        )}
                                                    </TooltipContent>
                                                </Tooltip>
                                            </TooltipProvider>
                                        </TableCell>
                                        <TableCell className="whitespace-nowrap">
                                            <ModeBadge mode={lock.mode} />
                                        </TableCell>
                                        <TableCell className="pr-2 text-right whitespace-nowrap">
                                            <span
                                                className="text-xs text-zinc-400"
                                                title={`${lock.blocksSinceUpdate.toLocaleString()} blocks ago`}
                                            >
                                                {formatBlocksAgo(lock.blocksSinceUpdate)}
                                            </span>
                                        </TableCell>
                                        {isOwnView && (
                                            <TableCell className="pr-2 text-right whitespace-nowrap">
                                                <div className="flex items-center justify-end gap-1">
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-7 px-2 text-xs"
                                                        onClick={() =>
                                                            setLockDialog({
                                                                open: true,
                                                                prefill: {
                                                                    netuid: lock.netuid,
                                                                    hotkey: lock.hotkey,
                                                                },
                                                            })
                                                        }
                                                    >
                                                        <FiPlus className="mr-1 h-3 w-3" />
                                                        Top up
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        className="h-7 px-2 text-xs"
                                                        onClick={() => setModeDialogLock(lock)}
                                                    >
                                                        <FiRepeat className="mr-1 h-3 w-3" />
                                                        {lock.mode === 'perpetual'
                                                            ? 'Set decaying'
                                                            : 'Set perpetual'}
                                                    </Button>
                                                </div>
                                            </TableCell>
                                        )}
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                </DragScrollWrapper>
            );
    }

    return (
        <div className="space-y-3 pt-3" key={`locks-${coldkey}`}>
            {header}
            {locksQuery.isError && locksQuery.data !== undefined && (
                <div className="flex items-center gap-2 text-xs text-amber-400/90">
                    <span>Last refresh failed — showing previously loaded locks.</span>
                    <button
                        type="button"
                        className="text-primary hover:underline"
                        onClick={() => locksQuery.refetch()}
                    >
                        Retry
                    </button>
                </div>
            )}
            {body}

            <LockAlphaDialog
                isOpen={lockDialog.open}
                onClose={() => setLockDialog({ open: false })}
                prefill={lockDialog.prefill}
            />
            {modeDialogLock && (
                <LockModeDialog
                    isOpen={!!modeDialogLock}
                    onClose={() => setModeDialogLock(null)}
                    lock={modeDialogLock}
                    coldkey={coldkey || ''}
                />
            )}
        </div>
    );
}
